// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtemp,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {stringify} from 'yaml';
import {ElicitRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {Client} from './mcp-client.mjs';

const posix={skip:!['linux','darwin'].includes(process.platform),timeout:30000};
const tool='journey_http_ai_debug',schemaVersion='1.0.0',path='debug.yaml',model='local-reader';
const check=ai=>({mode:'runtime',ai});
const first='Is the order ready?',second='Is pickup available?';
const privateData=/private-(?:token|cookie|header|account|api-key|detail)/;

async function fixture(t){
  const workspace=await mkdtemp(join(tmpdir(),'mp-http-ai-'));
  t.after(()=>rm(workspace,{recursive:true,force:true}));
  const requests=[],evaluations=[],reviews=[];
  const state={approve:()=>true,outcome:'pass'};
  async function listen(handler){
    const server=createServer(handler);
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(()=>{server.closeAllConnections();server.close();});
    return 'http://127.0.0.1:'+server.address().port;
  }
  const target=await listen((req,res)=>{
    requests.push({url:req.url,method:req.method,headers:req.headers});
    if(req.url==='/moved')return res.writeHead(302,{location:'/other'}).end('private-detail');
    res.writeHead(200,{'content-type':'application/json','set-cookie':'sid=private-cookie','x-info':'private-header'});
    res.end(JSON.stringify({state:'ready',token:'private-token',echo:'private-token'}));
  });
  const provider=await listen(async(req,res)=>{
    let raw='';
    for await(const chunk of req)raw+=chunk;
    evaluations.push({url:req.url,method:req.method,headers:req.headers,raw});
    if(state.outcome==='error')return res.writeHead(503).end('private-detail');
    try{
      const {evidence}=JSON.parse(JSON.parse(raw).messages[1].content);
      const decision={schemaVersion:2,kind:'assertion',observationId:evidence.observationId,outcome:state.outcome};
      res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({
        choices:[{message:{content:JSON.stringify({decision})},finish_reason:'stop'}]
      }));
    }catch{res.writeHead(400).end();}
  });
  const get=(route='/order',options={})=>({request:{method:'GET',url:target+route,status:200,...options}});
  const project=(...steps)=>({version:1,execution:[{scenario:'shop',executor:'http',concurrency:1,iterations:1}],
    scenarios:{shop:{steps}}});
  const save=value=>writeFile(join(workspace,path),stringify(value));
  await save(project(get(),check(first),check(second)));
  async function connect(ai=true){
    const client=new Client({name:'http-debug-test',version:'1'},{capabilities:{elicitation:{form:{}}}});
    client.setRequestHandler(ElicitRequestSchema,async({params})=>{
      reviews.push(params.message);
      return await state.approve()?{action:'accept',content:{confirm:true}}:{action:'decline'};
    });
    const transport=new StdioClientTransport({
      command:process.execPath,cwd:workspace,stderr:'pipe',
      args:[resolve('dist/cli.js'),'mcp','--workspace',workspace,'--allow-local-run',target,
        ...(ai?['--allow-http-ai',provider,model]:[])],
      env:{PATH:process.env.PATH,HOME:workspace,TMPDIR:workspace,
        ...Object.fromEntries(Object.entries(process.env).filter(([key])=>
          /^MINIPERF_(K6_PATH|LOCUST_PATH|JMETER_PATH|GATLING_(PROJECT|PATH|JAVA_HOME|MAVEN_REPOSITORY))$|^JAVA_HOME$/.test(key))),OPENAI_API_KEY:'private-api-key',MAXOPERF_TOKEN:'private-token',
        MAXOPERF_ACCOUNT_ID:'private-account'}
    });
    let logs='';
    transport.stderr.on('data',chunk=>{logs+=chunk;});
    t.after(async()=>{await client.close();assert.doesNotMatch(logs,privateData);});
    await client.connect(transport);
    async function call(name=tool,args={}){
      const reply=await client.callTool({name,arguments:{schemaVersion,path,...args}});
      assert.doesNotMatch(JSON.stringify(reply),privateData);
      return reply;
    }
    async function denied(name,args){
      const reply=await call(name,args);
      assert.equal(reply.isError,true,JSON.stringify(reply));
      return reply.content[0].text;
    }
    async function report(){
      const reply=await call();
      assert.ok(!reply.isError,JSON.stringify(reply));
      const value=JSON.parse(reply.content[0].text);
      if(reply.structuredContent)assert.deepEqual(reply.structuredContent,value);
      return value;
    }
    return {client,denied,report};
  }
  return {workspace,requests,evaluations,reviews,state,target,provider,connect,get,save,project};
}

// feature: mcpTools/journey_debug
// feature: cliFlags/allow-http-ai
test('HTTP AI debug requires separate target and evaluator grants, even for an approved local GET',posix,async t=>{
  const {workspace,target,provider,connect,requests,evaluations,reviews}=await fixture(t);
  const local=await connect(false);
  assert.ok(!(await local.client.listTools()).tools.some(x=>x.name===tool));
  await local.denied('journey_debug');
  const {parseMcpOptions,createMcpServer}=await import('../dist/mcp.js');
  const scope=['--workspace',workspace,'--allow-local-run',target];
  for(const args of [
    ['--workspace',workspace,'--allow-http-ai',provider,model],
    [...scope,'--allow-http-ai',provider],
    [...scope,'--allow-http-ai',target,model],
    [...scope,'--allow-http-ai',provider+'/path',model]
  ])await assert.rejects(async()=>createMcpServer(parseMcpOptions(args)));
  assert.deepEqual({requests,evaluations,reviews},{requests:[],evaluations:[],reviews:[]});
});

test('declining or editing the reviewed assertion blocks both GET and inference',posix,async t=>{
  const {connect,state,reviews,target,provider,requests,evaluations,save,project,get}=await fixture(t);
  const {client,denied}=await connect();
  assert.ok((await client.listTools()).tools.some(x=>x.name===tool));
  const capabilities=await client.readResource({uri:'miniperf://capabilities'});
  assert.equal(JSON.parse(capabilities.contents[0].text).httpAiDebug,true);
  state.approve=()=>false;
  assert.match(await denied(),/declined/i);
  assert.equal(reviews.length,1);
  const [message]=reviews;
  for(const part of [target+'/order',provider+'/v1/chat/completions',model,first,second])
    assert.ok(message.includes(part),message);
  const summary=JSON.parse(message.slice(message.indexOf('{')));
  assert.match(summary.digest,/^sha256:[a-f0-9]{64}$/);
  assert.deepEqual(summary,{targets:[{url:target+'/order',status:200,maxDecisions:2}],maxRequests:1,
    instructions:[first,second],maxDecisions:2,origin:provider,model,digest:summary.digest});
  state.approve=async()=>{
    await save(project(get(),check(first),check('Is shipping available?')));
    return true;
  };
  assert.match(await denied(),/changed/i);
  assert.deepEqual(reviews,[message,message]);
  assert.deepEqual({requests,evaluations},{requests:[],evaluations:[]});
});

test('HTTP AI debug denies invalid plans and overrides before prompting or dispatching',posix,async t=>{
  const {connect,requests,evaluations,reviews,provider,get,save,project}=await fixture(t);
  const {denied}=await connect();
  await denied(tool,{model:'override'});
  await denied(tool,{schemaVersion:'2.0.0'});
  for(const plan of [
    project(check(first)),project(get()),project(get(),{mode:'runtime',ai:{action:'act',instruction:first}}),
    project(get('/order',{method:'POST'}),check(first)),project(get('/order?q=1'),check(first)),
    project(get('/order',{url:provider+'/order'}),check(first)),project(get('/order',{cookies:true}),check(first)),
    project(get('/order',{headers:{authorization:'private-token'}}),check(first)),
    project(get(),...Array.from({length:11},()=>check(first))),
    {...project(get(),check(first)),execution:[{executor:'http',scenario:'shop',iterations:2}]}
  ]){
    await save(plan);
    await denied();
  }
  assert.deepEqual({requests,evaluations,reviews},{requests:[],evaluations:[],reviews:[]});
});

// feature: mcpTools/journey_http_ai_debug
test('approved HTTP AI debug sends only masked evidence and returns counts to the client',posix,async t=>{
  const {connect,workspace,requests,evaluations,reviews}=await fixture(t);
  const {report}=await connect();
  assert.deepEqual(await report(),{schemaVersion,passed:true,requests:1,decisions:2,failedAssertions:0});
  assert.equal(reviews.length,1);
  assert.deepEqual(requests.map(r=>[r.method,r.url]),[['GET','/order']]);
  assert.doesNotMatch(JSON.stringify({requests,evaluations,reviews}),privateData);
  for(const {headers} of [...requests,...evaluations])
    assert.doesNotMatch(Object.keys(headers).join(' '),/authorization|cookie|x-account|x-api-key|x-maxoperf/i);
  const observations=evaluations.map(({method,url,raw})=>{
    assert.equal(method,'POST');
    assert.equal(url,'/v1/chat/completions');
    const body=JSON.parse(raw);
    assert.equal(body.model,model);
    return JSON.parse(body.messages[1].content);
  });
  assert.deepEqual(observations.map(o=>o.instruction),[first,second]);
  assert.equal(new Set(observations.map(o=>o.evidence.observationId)).size,2);
  for(const {evidence} of observations){
    assert.deepEqual(evidence,{schemaVersion:2,mode:'assert',observationId:evidence.observationId,redacted:true,
      response:{status:200,body:'{"echo":"[REDACTED]","state":"ready"}'}});
  }
  assert.deepEqual(await readdir(workspace),[path]);
});

test('HTTP AI debug distinguishes rejected assertions from failed GETs and never follows a redirect',posix,async t=>{
  const {connect,state,requests,evaluations,reviews,get,save,project}=await fixture(t);
  const {report}=await connect();
  state.outcome='fail';
  assert.deepEqual(await report(),{schemaVersion,passed:false,requests:1,decisions:1,failedAssertions:1});
  await save(project(get('/moved'),check(first)));
  assert.deepEqual(await report(),{schemaVersion,passed:false,requests:1,decisions:0,failedAssertions:0});
  assert.equal(reviews.length,2);
  assert.deepEqual(requests.map(r=>r.url),['/order','/moved']);
  assert.equal(evaluations.length,1);
  state.outcome='error';
  await save(project(get(),check(first)));
  assert.deepEqual(await report(),{schemaVersion,passed:false,requests:1,decisions:1,failedAssertions:0});
  assert.equal(evaluations.length,2);
});

test('native HTTP AI debug binds approval to the driver and cannot switch after approval',posix,async t=>{
  const {connect,state,reviews,requests,evaluations,get,project,save}=await fixture(t);
  const doc=project(get(),check(first));
  doc.execution[0].driver='k6';
  await save(doc);
  const {denied}=await connect();
  state.approve=async()=>{doc.execution[0].driver='jmeter';await save(doc);return true;};
  await denied();
  assert.match(reviews[0],/Launch generated k6 code/);
  assert.deepEqual([requests,evaluations],[[],[]]);
});

export function qualifyMcpDriver(driver){
  test('MCP runs reviewed local HTTP AI assertions on '+driver,
    {timeout:90000},async t=>{
      const {connect,reviews,requests,evaluations,get,project,save}=await fixture(t);
      const doc=project(get(),check(first),get('/pickup',{cookies:false}),check(second));
      doc.execution[0].driver=driver;
      await save(doc);
      const {report}=await connect();
      assert.deepEqual(await report(),{schemaVersion,passed:true,requests:2,decisions:2,failedAssertions:0});
      assert.ok(reviews[0].includes('Launch generated '+driver+' code'));
      assert.deepEqual(requests.map(r=>r.url),['/order','/pickup']);
      assert.ok(requests.every(r=>!r.headers.cookie));
      assert.equal(evaluations.length,2);
      assert.doesNotMatch(JSON.stringify({requests,evaluations,reviews}),privateData);
    });
}

async function chooser(t,f){
  // Answers act, type and read choices from the same observation contract as assertions.
  const seen=[];
  const server=createServer(async(req,res)=>{
    let raw='';
    for await(const chunk of req)raw+=chunk;
    seen.push(raw);
    const {evidence,instruction}=JSON.parse(JSON.parse(raw).messages[1].content);
    const base={schemaVersion:2,observationId:evidence.observationId};
    const decision=evidence.mode==='read'?{...base,kind:'value',path:'$.state'}
      :evidence.mode==='assert'?{...base,kind:'assertion',outcome:'pass'}
      :{...base,kind:'request',method:evidence.mode==='type'?'POST':'GET',url:f.target+'/order/'+evidence.mode};
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({
      choices:[{message:{content:JSON.stringify({decision})},finish_reason:'stop'}]}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return {url:'http://127.0.0.1:'+server.address().port,seen};
}

test('HTTP AI debug reviews and runs act, type and read on the approved fixture origin',posix,async t=>{
  const f=await fixture(t);
  const model2=await chooser(t,f);
  f.provider=model2.url;
  const allow={origins:[f.target],methods:['GET','POST'],calls:1};
  const step=(action,extra={},row={})=>structuredClone({...row,mode:'runtime',ai:{action,instruction:action+' the order',...extra}});
  await f.save(f.project(f.get(),step('act',{allow}),step('type',{allow:structuredClone(allow),input:'public note'}),
    step('read',{},{save:'state'}),check(first)));
  const client=new Client({name:'http-debug-test',version:'1'},{capabilities:{elicitation:{form:{}}}});
  const reviews=[];
  client.setRequestHandler(ElicitRequestSchema,async({params})=>{reviews.push(params.message);return {action:'accept',content:{confirm:true}};});
  t.after(()=>client.close());
  await client.connect(new StdioClientTransport({command:process.execPath,cwd:f.workspace,
    args:[resolve('dist/cli.js'),'mcp','--workspace',f.workspace,'--allow-local-run',f.target,'--allow-http-ai',model2.url,model],
    env:{PATH:process.env.PATH,HOME:f.workspace,TMPDIR:f.workspace}}));
  const call=async()=>client.callTool({name:tool,arguments:{schemaVersion,path}});
  const reply=await call();
  assert.ok(!reply.isError,JSON.stringify(reply));
  assert.deepEqual(JSON.parse(reply.content[0].text),{schemaVersion,passed:true,requests:3,decisions:4,failedAssertions:0});
  assert.deepEqual(f.requests.map(r=>[r.method,r.url]),[['GET','/order'],['GET','/order/act'],['POST','/order/type']]);
  const summary=JSON.parse(reviews[0].slice(reviews[0].indexOf('{')));
  assert.equal(summary.maxRequests,3);
  assert.deepEqual(summary.followUps,[
    {action:'act',origins:[f.target],methods:['GET','POST'],calls:1},
    {action:'type',origins:[f.target],methods:['GET','POST'],calls:1,input:'public note'}]);
  assert.match(reviews[0],/follow-up/i);
  assert.doesNotMatch(model2.seen.join(''),/public note|private-/);

  for(const ai of [{allow:{...allow,origins:['https://shop.example']}},{allow:{...allow,origins:[f.target,model2.url]}},
    {allow,input:'x'},{},{allow,tools:['a.b']}]){
    await f.save(f.project(f.get(),step('act',ai)));
    assert.ok((await call()).isError,JSON.stringify(ai));
  }
  for(const doc of [f.project(f.get(),step('type',{allow})),f.project(f.get(),step('type',{allow,input:'${secret}'})),
    {...f.project(f.get(),step('act',{allow})),execution:[{executor:'http',scenario:'shop',driver:'k6'}]}]){
    await f.save(doc);
    assert.ok((await call()).isError,JSON.stringify(doc));
  }
  assert.equal(reviews.length,1);
  assert.equal(f.requests.length,3);
});
