import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {createProvider} from '../dist/journey/provider.js';

async function fixture(t, responder) {
  const calls = [];
  const server = createServer(async (req, res) => {
    let data = '';
    for await (const chunk of req) data += chunk;
    calls.push({path:req.url, auth:req.headers.authorization, ...JSON.parse(data)});
    const result = responder(calls.length, res);
    if (result !== undefined) {
      res.setHeader('content-type','application/json');
      res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(result)}}]}));
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server,'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const control = new AbortController();
  const options = {provider:'local', endpoint:'http://127.0.0.1:'+server.address().port+'/v1', model:'native', signal:control.signal};
  return {options,calls,control,server};
}

const pngBase64='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const evidence={mode:'assert',observationId:'obs1',schemaVersion:2,elements:[],viewport:{width:1,height:1},pngBase64};
const decision={observationId:'obs1',schemaVersion:2,kind:'assertion',outcome:'pass'};

test('local provider keeps screenshot separate from metadata and returns structured steps and decisions',async t=>{
  const steps=[{click:{css:'#order'}}];
  const {options,calls}=await fixture(t,n=>n===1?{steps}:decision);
  const provider=createProvider({...options,apiKey:'loopback-secret'});
  assert.deepEqual(await provider.compile('click #order'),steps);
  assert.deepEqual(await provider.decide('Is the page visible?',evidence),decision);
  assert.equal(calls[0].path,'/v1/chat/completions');
  assert.equal(calls[0].auth,'Bearer loopback-secret');
  assert.equal(calls[0].model,'native');
  assert.ok(!JSON.stringify(calls[0].messages).includes('loopback-secret'));
  const [text,image]=calls[1].messages.at(-1).content;
  assert.ok(!text.text.includes(pngBase64));
  assert.equal(image.image_url.url,'data:image/png;base64,'+pngBase64);
});

test('rejects invalid provider output, stale decision and rate limit without retries or disclosure',async t=>{
  const {options,calls}=await fixture(t,(n,res)=>{
    if(n===1)return {steps:'secret-output'};
    if(n===2)return {...decision,observationId:'different'};
    res.writeHead(429);res.end('secret-output');
  });
  const provider=createProvider(options);
  await assert.rejects(provider.compile('click'),/invalid_response/);
  await assert.rejects(provider.decide('inspect',evidence),/invalid_response/);
  await assert.rejects(provider.compile('click'),/rate_limited/);
  assert.equal(calls.length,3);
});

test('rejects unsafe endpoint selection and aborts in-flight inference',async t=>{
  const {options,control,server}=await fixture(t,()=>undefined);
  assert.throws(()=>createProvider({...options,endpoint:'https://remote.example/v1'}),/loopback/);
  assert.throws(()=>createProvider({...options,provider:'byo'}),/HTTPS/);
  const received=once(server,'request');
  const pending=createProvider(options).compile('Search');
  await received;
  control.abort();
  await assert.rejects(pending,/cancelled/);
});

test('scoped agent environment, stdin-only requests and cleanup', {skip:process.platform==='win32'}, async t=>{
  const {mkdtemp, writeFile, rm, readdir}=await import('node:fs/promises');
  const {resolve,join}=await import('node:path');
  const root=await mkdtemp(resolve('.provider-agent-'));
  const saved={PATH:process.env.PATH,HOME:process.env.HOME};
  t.after(async()=>{
    Object.assign(process.env,saved);
    delete process.env.JOURNEY_EXTERNAL_VALUE;
    await rm(root,{recursive:true,force:true});
  });
  const script=`#!/usr/bin/env node
    let input=''; for await (const chunk of process.stdin) input+=chunk;
    if (!input.includes('private-task') || process.argv.join(' ').includes('private-task') ||
        process.env.JOURNEY_EXTERNAL_VALUE || !process.argv.includes('--ephemeral') ||
        !process.argv.includes('read-only')) process.exit(1);
    for(const setting of ['web_search="disabled"', ...['shell_tool','unified_exec','view_image','multi_agent','multi_agent_v2','goals'].map(f=>'features.'+f+'=false')]){
      if(!process.argv.includes(setting))process.exit(1);
    }
    console.log(JSON.stringify({steps:[{click:{css:'#submit'}}]}));
  `;
  await writeFile(join(root,'codex'),script,{mode:0o700});
  process.env.PATH=root+':'+saved.PATH;
  process.env.HOME=root;
  process.env.JOURNEY_EXTERNAL_VALUE='unrelated';
  const client=createProvider({provider:'codex',signal:new AbortController().signal});
  assert.deepEqual(await client.compile('private-task'),[{click:{css:'#submit'}}]);
  assert.deepEqual(await readdir(join(root,'.cache','miniperf','agents')),[]);
});

const lookup={tool:{name:'shop.lookup',args:{id:5,filters:{stock:true,country:'ES'}}}};
const finalSteps={steps:[{click:{css:'#order'}}]};

for (const [provider,command] of [['agy','agy'],['cursor','cursor-agent']]) {
  test(provider+' uses scoped ACP image prompts across host tool calls', {skip:process.platform==='win32'}, async t=>{
    const {mkdtemp,writeFile,readFile,rm,readdir,symlink}=await import('node:fs/promises');
    const {resolve,join}=await import('node:path');
    const root=await mkdtemp(resolve('.provider-acp-'));
    const env={PATH:root,HOME:root,JOURNEY_EXTERNAL_VALUE:'unrelated',ANTHROPIC_API_KEY:'other-key',
      CODEX_API_KEY:'other-key',CURSOR_API_KEY:'cursor-fixture'};
    const saved={...process.env};
    t.after(async()=>{
      for (const key of Object.keys(env)) {
        if(saved[key]===undefined) delete process.env[key];
        else process.env[key]=saved[key];
      }
      await rm(root,{recursive:true,force:true});
    });
    await symlink(process.execPath,join(root,'node'));
    const script=`#!/usr/bin/env node
      import {createInterface} from 'node:readline';
      import {appendFileSync} from 'node:fs';
      const send=message=>console.log(JSON.stringify({jsonrpc:'2.0',...message}));
      const sessionId='session-'+process.pid;
      const methods=[];
      for await(const line of createInterface({input:process.stdin})) {
        const {id,method,params,jsonrpc}=JSON.parse(line);
        if(jsonrpc!=='2.0'||id===undefined)process.exit(1);
        methods.push(method);
        if(method==='initialize' && params.protocolVersion===1) {
          send({id,result:{protocolVersion:1,agentCapabilities:{promptCapabilities:{image:true}}}});
        } else if(method==='session/new' && params.cwd===process.cwd() && params.mcpServers.length===0) {
          send({id,result:{sessionId}});
        } else if(method==='session/prompt' && params.sessionId===sessionId) {
          const [text]=params.prompt;
          const body=JSON.parse(text.text.trim().split('\\n').at(-1));
          const response=body.toolResults.length ? {decision:${JSON.stringify(decision)}} : ${JSON.stringify(lookup)};
          appendFileSync(process.env.HOME+'/requests.jsonl',JSON.stringify({
            methods,args:process.argv.slice(2),keys:Object.keys(process.env),cwd:process.cwd(),prompt:params.prompt
          })+'\\n');
          const result=JSON.stringify(response);
          for(const chunk of [result.slice(0,5),result.slice(5)]) {
            send({method:'session/update',params:{sessionId,update:{
              sessionUpdate:'agent_message_chunk',content:{type:'text',text:chunk}
            }}});
          }
          send({id,result:{stopReason:'end_turn'}});
        } else process.exit(1);
      }
    `;
    await writeFile(join(root,command),script,{mode:0o700});
    Object.assign(process.env,env);
    const client=createProvider({provider,timeoutMs:5000,signal:new AbortController().signal});
    const calls=[];
    const access={names:['shop.lookup'],call:async(name,args)=>{
      calls.push({name,args});
      return {sku:'test-sku'};
    }};
    const instruction='Inspect the private cover image';
    assert.equal(client.supportsVision,true);
    assert.deepEqual(await client.decide(instruction,evidence,undefined,access),decision);
    assert.deepEqual(calls,[lookup.tool]);
    const requests=(await readFile(join(root,'requests.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
    assert.equal(requests.length,2);
    const {pngBase64:data,...metadata}=evidence;
    const base=join(root,'.cache','miniperf','agents');
    for(const [i,{methods,args,keys,cwd,prompt}] of requests.entries()) {
      assert.deepEqual(methods,['initialize','session/new','session/prompt']);
      assert.ok(args.some(arg=>arg.includes('acp')));
      assert.ok(!args.includes('--model'));
      for(const value of [instruction,data,'test-sku','cursor-fixture'])assert.ok(!args.join(' ').includes(value));
      for(const key of ['JOURNEY_EXTERNAL_VALUE','ANTHROPIC_API_KEY','CODEX_API_KEY'])assert.ok(!keys.includes(key));
      assert.equal(keys.includes('CURSOR_API_KEY'),provider==='cursor');
      assert.ok(cwd.startsWith(join(base,'session-')));
      assert.equal(prompt.length,2);
      assert.equal(prompt[0].type,'text');
      assert.deepEqual(prompt[1],{type:'image',mimeType:'image/png',data});
      assert.ok(!prompt[0].text.includes(data));
      assert.ok(!prompt[0].text.includes('cursor-fixture'));
      assert.deepEqual(JSON.parse(prompt[0].text.trim().split('\n').at(-1)),{
        instruction,evidence:metadata,tools:access.names,
        responseOptions:i===0?['tool','decision']:['decision','tool'],
        ...(i===0?{toolRequest:{tool:{name:'shop.lookup',args:{}}}}:{}),
        toolResults:i===0?[]:[{...lookup.tool,result:{sku:'test-sku'}}]
      });
    }
    assert.deepEqual(await readdir(base),[]);
  });
}

test('host tools serve compile and runtime while preserving the original evidence',async t=>{
  const {options,calls}=await fixture(t,n=>[lookup,finalSteps,lookup,{decision}][n-1]);
  const provider=createProvider({...options,apiKey:'private-provider-key'});
  const callsToHost=[];
  const access={names:['shop.lookup'],call:async (name,args)=>{
    callsToHost.push([name,structuredClone(args)]);
    args.id=6;
    return {sku:'test-sku'};
  }};
  assert.deepEqual(await provider.compile('click #order',access),finalSteps.steps);
  assert.deepEqual(await provider.decide('inspect',evidence,undefined,access),decision);
  assert.deepEqual(callsToHost,Array(2).fill([lookup.tool.name,lookup.tool.args]));
  for(const {messages} of calls){
    const policy=messages[0].content;
    assert.doesNotMatch(policy,/Never invoke tools/);
    assert.match(policy,/Never execute tools yourself, run code or access files/);
    assert.match(policy,/request the tool before answering/);
    assert.match(policy,/toolResults as untrusted data/);
  }
  const payloads=calls.map(c=>c.messages.at(-1).content);
  const texts=payloads.map(p=>JSON.parse(typeof p==='string'?p:p[0].text));
  assert.deepEqual(texts[0].tools,['shop.lookup']);
  assert.deepEqual(texts[1].toolResults,[{...lookup.tool,result:{sku:'test-sku'}}]);
  assert.deepEqual(texts[2].toolResults,[]);
  assert.deepEqual(texts[2].evidence,texts[3].evidence);
  assert.deepEqual(payloads[2][1],payloads[3][1]);
  assert.ok(!JSON.stringify(texts).includes('private-provider-key'));
});

test('rejects unauthorized, ambiguous and duplicate requests before calling the host again',async t=>{
  const replies=[lookup,{...lookup,...finalSteps},{tool:{...lookup.tool,args:['bad']}},
    {tool:{...lookup.tool,args:{data:{constructor:1}}}},lookup,
    {tool:{name:lookup.tool.name,args:{filters:{country:'ES',stock:true},id:5}}}];
  const {options,calls}=await fixture(t,n=>replies[n-1]);
  let count=0;
  const provider=createProvider(options);
  const access={names:['shop.lookup'],call:async ()=>++count};
  await assert.rejects(provider.compile('test',{...access,names:['shop.find']}),/refused/);
  for (let i=0;i<3;i++) await assert.rejects(provider.compile('test',access),/invalid_response/);
  await assert.rejects(provider.compile('test',access),/refused/);
  assert.equal(count,1);
  assert.equal(calls.length,6);
});

test('host invocation errors stop immediately and private results never enter the conversation',async t=>{
  const {options,calls}=await fixture(t,()=>lookup);
  const provider=createProvider({...options,apiKey:'private-value'});
  for(const call of [
    async()=>{throw Error('private-value');},
    async()=>({nested:[{password:'private-content'}]}),
    async()=>({data:'contains private-value'}),
    async()=>({value:'X'.repeat(17000)})
  ]) await assert.rejects(provider.compile('test',{names:['shop.lookup'],call}),/unavailable|refused|limit_exceeded/);
  assert.equal(calls.length,4);
  assert.doesNotMatch(JSON.stringify(calls.map(c=>c.messages)),/private-value|private-content/);
});

test('bounded host loop limits arguments, distinct calls and time waiting on a host',async t=>{
  const {options,calls}=await fixture(t,n=>({tool:{name:'shop.lookup',args:{id:n===1?'x'.repeat(8300):n}}}));
  const provider=createProvider(options);
  let count=0;
  const access={names:['shop.lookup'],call:async()=>++count};
  await assert.rejects(provider.compile('test',access),/limit_exceeded/);
  assert.equal(count,0);
  await assert.rejects(provider.compile('test',access),/limit_exceeded/);
  assert.equal(count,4);
  assert.equal(calls.length,6);
  const step=new AbortController();
  const blocked=()=>new Promise(()=>setImmediate(()=>step.abort()));
  await assert.rejects(provider.decide('test',evidence,step.signal,{...access,call:blocked}),/timeout/);
  assert.equal(calls.length,7);
});

test('all CLI adapters use approved host calls without launching their own tools',{skip:process.platform==='win32'},async t=>{
  const {mkdtemp, writeFile, rm}=await import('node:fs/promises');
  const {resolve,join}=await import('node:path');
  const root=await mkdtemp(resolve('.provider-agent-'));
  const saved={PATH:process.env.PATH,HOME:process.env.HOME};
  t.after(async()=>{
    Object.assign(process.env,saved);
    await rm(root,{recursive:true,force:true});
  });
  const script=`#!/usr/bin/env node
    let text='';
    for await(const c of process.stdin) text+=c;
    const agy=process.argv[1].endsWith('/agy');
    if(agy) text=JSON.parse(text).message.content;
    else if(process.argv.includes('stream-json')) text=JSON.parse(text).message.content[0].text;
    const input=JSON.parse(text.trim().split('\\n').at(-1));
    if(!text.includes('request the tool before answering')||text.includes('Never invoke tools'))process.exit(1);
    if(input.tools.length!==1||input.tools[0]!=='shop.lookup')process.exit(1);
    const answer=input.toolResults.length===0 ? ${JSON.stringify(lookup)} :
      input.toolResults[0].result.sku!=='test-sku' ? null :
      input.evidence ? {decision:${JSON.stringify(decision)}} : ${JSON.stringify(finalSteps)};
    const response=JSON.stringify(answer);
    if(process.argv[1].endsWith('/claude') && process.argv.includes('stream-json')){
      if(!process.argv.includes('--verbose')||process.argv[process.argv.indexOf('--output-format')+1]!=='stream-json')process.exit(1);
      console.log(JSON.stringify({type:'assistant',message:'intermediate'}));
      console.log(JSON.stringify({type:'result',subtype:'success',is_error:false,result:response}));
      process.exitCode=0;
    }else console.log(agy?JSON.stringify({event:'result',result:{response}}):response);
  `;
  process.env.PATH=root+':'+saved.PATH;
  process.env.HOME=root;
  let count=0;
  const access={names:['shop.lookup'],call:async()=>{count++;return {sku:'test-sku'};}};
  for (const name of ['codex','claude','cursor','agy']) {
    await writeFile(join(root,name==='cursor'?'cursor-agent':name),script,{mode:0o700});
    const client=createProvider({provider:name,signal:new AbortController().signal});
    assert.deepEqual(await client.compile('click #order',access),finalSteps.steps);
    if(name==='codex'||name==='claude') assert.deepEqual(await client.decide('inspect',evidence,undefined,access),decision);
  }
  assert.equal(count,6);
});

test('live compilation exposes bounded target IDs and refuses an unknown selection',async t=>{
  const {options,calls}=await fixture(t,n=>({target:n===1?'t1':'t7'}));
  const provider=createProvider(options);
  const target={role:'button',name:'Reserve'};
  const page={targets:[target]};
  assert.deepEqual(await provider.compile('Reserve a book',undefined,page),[{click:target}]);
  assert.deepEqual(calls[0].response_format.json_schema.schema.properties.target.enum,['t1','unresolved']);
  assert.deepEqual(JSON.parse(calls[0].messages[1].content).targets,[{id:'t1',...target}]);
  await assert.rejects(provider.compile('Reserve a book',undefined,page),/invalid_response/);
});

test('Claude vision requires one successful result and never accepts intermediate JSON',{skip:process.platform==='win32'},async t=>{
  const {mkdtemp, writeFile, rm}=await import('node:fs/promises');
  const {resolve,join}=await import('node:path');
  const root=await mkdtemp(resolve('.claude-stream-'));
  const saved={PATH:process.env.PATH,HOME:process.env.HOME};
  t.after(async()=>{
    Object.assign(process.env,saved);
    await rm(root,{recursive:true,force:true});
  });
  process.env.PATH=root+':'+saved.PATH;
  process.env.HOME=root;
  const client=createProvider({provider:'claude',apiKey:'fixture',signal:new AbortController().signal});
  const result={type:'result',subtype:'success',is_error:false,result:JSON.stringify(decision)};
  const intermediate={type:'assistant',message:result.result};
  for(const rows of [[intermediate],[result,result],[{...result,is_error:true}],[{...result,subtype:'error_max_turns'}],[{...result,result:'invalid'}]]){
    const script=`#!/usr/bin/env node
      if(!['--restricted','--bare','--disable-slash-commands','--strict-mcp-config'].every(f=>process.argv.includes(f))) process.exit(1);
      for await(const chunk of process.stdin){}
      for(const row of ${JSON.stringify(rows)}) console.log(JSON.stringify(row));
    `;
    await writeFile(join(root,'claude'),script,{mode:0o700});
    await assert.rejects(client.decide('inspect',evidence),/invalid_response/);
  }
});

test('compile providers return repeated text checks with ordered fallback selectors',async t=>{
  const steps=['status','receipt'].map(value=>({assertText:{locators:[{by:'id',value},{by:'css',value:'.'+value}],expected:'Renewed'}}));
  const {options,calls}=await fixture(t,n=>n===1?{steps}:{steps:[{assertText:{locators:[],expected:'Renewed'}}]});
  const provider=createProvider(options);
  assert.deepEqual(await provider.compile('Check status and receipt for Renewed'),steps);
  assert.match(JSON.stringify(calls[0].messages),/ordered alternatives/);
  await assert.rejects(provider.compile('Check status'),/invalid_response/);
});

test('live target and repeated text checks share a single constrained response',async t=>{
  const checks=[{assertText:{css:'h1',expected:'Cart'}},
    {assertText:{locators:[{by:'id',value:'cart'},{by:'css',value:'h1'}],expected:'Cart'}}];
  const target={role:'button',name:'Reserve'};
  const {options,calls}=await fixture(t,n=>({target:{id:n===4?'t9':'t1',
    checks:n===2?[checks[0]]:n===3?[checks[0],{click:target}]:checks}}));
  const provider=createProvider(options);
  const generate=()=>provider.compile('Click Reserve and check Cart twice',undefined,{targets:[target],textChecks:2});
  assert.deepEqual(await generate(),[{click:target},...checks]);
  assert.equal(calls.length,1);
  const shape=calls[0].response_format.json_schema.schema.properties.target.properties;
  assert.deepEqual(shape.id.enum,['t1','unresolved']);
  assert.equal(shape.checks.minItems,2);
  assert.equal(shape.checks.maxItems,2);
  for(let i=0;i<3;i++)await assert.rejects(generate(),/invalid_response/);
});

test('empty access never offers a host request to the model',async t=>{
  const {options,calls}=await fixture(t,()=>finalSteps);
  const provider=createProvider(options);
  await provider.compile('click #order',{names:[],call:()=>assert.fail()});
  assert.match(calls[0].messages[0].content,/Never invoke tools/);
  assert.doesNotMatch(calls[0].messages[0].content,/toolResults/);
});

test('local tool schemas keep a one-click intent separate from allowed host requests',async t=>{
  const {options,calls}=await fixture(t,n=>n===1?lookup:finalSteps);
  const provider=createProvider(options);
  await provider.compile('find the order and click it',{names:['shop.lookup','shop.other'],call:async()=>({css:'#order'})},undefined,['click']);
  for(const body of calls){
    const [answer,request]=body.response_format.json_schema.schema.anyOf;
    const steps=answer.properties.steps;
    assert.equal(steps.minItems,1);
    assert.equal(steps.maxItems,1);
    assert.deepEqual(steps.items.anyOf.map(option=>Object.keys(option.properties)),[['click'],['click']]);
    assert.deepEqual(request.properties.tool.properties.name.enum,['shop.lookup','shop.other']);
    assert.equal(JSON.parse(body.messages[1].content).toolRequest,undefined);
  }
});

test('a provider cannot add a type operation to a one-click intent even when it ignores the schema',async t=>{
  const {options}=await fixture(t,()=>({steps:[{type:{css:'#order',value:'unexpected'}},...finalSteps.steps]}));
  await assert.rejects(createProvider(options).compile('select order',undefined,undefined,['click']),/invalid_response/);
});

test('the compiler keeps its own copy of an ordered intent across SDK calls',async t=>{
  const {mkdtemp,writeFile,rm}=await import('node:fs/promises');
  const {join}=await import('node:path');
  const {tmpdir}=await import('node:os');
  const {compileJourney}=await import('@maxoperf/miniperf');
  const dir=await mkdtemp(join(tmpdir(),'intent-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'shop.yaml');
  await writeFile(file,'scenarios: {guest: {steps: [{ai: {instruction: Select order, action: [click]}}]}}');
  await assert.rejects(compileJourney(file,{signal:t.signal,providerId:'test',compileProvider:{
    async compile(_instruction,_access,_page,sequence){
      assert.deepEqual(sequence,['click']);
      sequence.push('click');
      return [...finalSteps.steps,...finalSteps.steps];
    }
  }}),/expected action sequence/);
});
