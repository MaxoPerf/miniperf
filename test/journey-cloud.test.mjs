// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,writeFile,rm,stat,symlink} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {LdjsonWriter} from '../dist/ldjson.js';

const route='/v1/projects/proj-1/miniperf/e2e';
const secret='not-for-the-cloud';
const token='only-authenticated';
const stale='0'.repeat(64);

async function fixture(t) {
  const root=await mkdtemp(resolve('.cloud-'));
  const server=createServer(async (req,res)=>{
    let bytes='';
    for await(const chunk of req) bytes+=chunk;
    const body=bytes?JSON.parse(bytes):undefined;
    state.calls.push({method:req.method,path:req.url,headers:req.headers,body});
    res.setHeader('content-type','application/json; charset=utf-8');
    const send=(status,value)=>{res.statusCode=status;res.end(JSON.stringify(value));};
    if(state.override) return state.override(req,res,send);
    if(req.headers.authorization!=='Bearer '+token||req.headers['x-account-id']!=='account-1') return send(401,{});
    if(req.url===route+'/reports'&&req.method==='PUT') {
      if(body.revision!==state.source?.revision) return send(409,{});
      const digest=body.payload.contentSha256;
      state.reports.add(digest);
      return send(200,{revision:body.revision,digest,sequence:state.reports.size});
    }
    if(req.url!==route) return send(400,{});
    if(req.method==='GET') return state.source?send(200,state.source):send(404,{});
    if(req.method!=='PUT') return send(405,{});
    if(body.base!==(state.source?.revision??null)) return send(409,{});
    const {payload}=body;
    const {revision}=payload;
    const receipt={revision,digest:revision,sequence:++state.version};
    state.source={...receipt,payload};
    return send(200,receipt);
  });
  const state={calls:[],source:null,version:0,reports:new Set()};
  t.after(async()=>{
    server.closeAllConnections();
    server.close();
    await rm(root,{recursive:true,force:true});
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const target=['--account','account-1','--project','proj-1','--name','e2e','--token-env','CLOUD_TOKEN'];
  const output=async (...args)=>{
    const {stdout}=await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'cloud',...args],
      {cwd:root,env:{...process.env,CLOUD_TOKEN:token,PASS:secret},timeout:15000});
    assert.doesNotMatch(stdout,/only-authenticated|not-for-the-cloud|private-response/);
    return stdout;
  };
  const invoke=async (...args)=>JSON.parse(await output(...args,'--json'));
  const human=(...args)=>output(...args,'--origin',origin,...target);
  const cli=(...args)=>invoke(...args,'--origin',origin,...target);
  const source='# keep comments\nscenarios:\n  cart:\n    steps:\n      - use: ./shop.yaml\n';
  await writeFile(join(root,'miniperf.yaml'),source);
  await writeFile(join(root,'shop.yaml'),'steps:\n  - request: { url: "http://127.0.0.1:1", headers: { X-Auth: "${secret.PASS}" } }\n');
  await writeFile(join(root,'ignored.txt'),secret);
  async function push() {
    const {revision}=await cli('push');
    await cli('push','--apply','--base','new','--revision',revision);
    return revision;
  }
  return {root,origin,state,target,invoke,cli,human,source,push};
}

// feature: cliFlags/account cliFlags/apply cliFlags/direction cliFlags/name cliFlags/origin cliFlags/output
// feature: cliFlags/project cliFlags/revision cliFlags/token-env
test('preview, push, pull and sync preserve files, bind by name and reject overwrites',async t=>{
  const {root,state,cli,human,source}=await fixture(t);
  const preview=await cli('push');
  const {revision}=preview;
  assert.match(revision,/^[0-9a-f]{64}$/);
  assert.deepEqual(preview.added,['miniperf.yaml','shop.yaml']);
  assert.deepEqual(preview.bindings.secret,['PASS']);
  assert.equal(preview.base,'new');
  const message=await human('push');
  assert.match(message,/Review local connections · shop.yaml/);
  assert.ok(message.includes('--apply --revision '+revision+' --base new'));
  assert.equal(state.version,0);
  await assert.rejects(cli('push','--apply','--revision',revision),/--base/);
  await assert.rejects(cli('push','--apply','--base','new','--revision',stale),/revision/);
  assert.equal(state.version,0);
  await cli('push','--apply','--revision',revision,'--base','new');
  assert.equal(state.version,1);
  assert.doesNotMatch(JSON.stringify(state.source),/only-authenticated|not-for-the-cloud|ignored.txt/);
  assert.equal(Buffer.from(state.source.payload.files['miniperf.yaml'],'base64').toString(),source);
  const pull=await cli('pull','--output','copy');
  assert.equal(pull.revision,revision);
  await assert.rejects(stat(join(root,'copy')),{code:'ENOENT'});
  await cli('pull','--output','copy','--revision',revision,'--apply');
  assert.equal(await readFile(join(root,'copy/miniperf.yaml'),'utf8'),source);
  await assert.rejects(cli('pull','--output','copy','--revision',revision,'--apply'),/exists/);
  await writeFile(join(root,'copy/miniperf.yaml'),source+'# edited\n');
  const diff=await cli('diff','copy/miniperf.yaml');
  assert.deepEqual(diff.changed,['miniperf.yaml']);
  const sync=await cli('sync','copy/miniperf.yaml');
  assert.equal(sync.base,revision);
  assert.equal(state.version,1);
  await assert.rejects(cli('sync','--apply','--revision',sync.revision,'--base',revision),/direction/);
  await cli('sync','copy/miniperf.yaml','--direction','push','--apply','--revision',sync.revision,'--base',revision);
  assert.equal(state.version,2);
  await cli('sync','--direction','pull','--output','latest','--apply','--revision',sync.revision);
  assert.equal(await readFile(join(root,'latest/miniperf.yaml'),'utf8'),source+'# edited\n');
  await assert.rejects(cli('push','--apply','--revision',revision,'--base',revision),/conflict/i);
  assert.equal(state.version,2);
});

test('refuses unsafe destinations, redirects, failures and ambiguous writes without leaking credentials',async t=>{
  const {state,target,invoke,origin,cli}=await fixture(t);
  for(const url of ['http://example.org','https://user:pass@example.org','https://example.org/a','https://example.org?x=1']) {
    await assert.rejects(invoke('push','--origin',url,...target),/origin/i);
  }
  await assert.rejects(invoke('push','--origin',origin,...target.slice(0,-1),'UNSET_TOKEN'),/token/i);
  for(const name of ['bad.name','_bad','x'.repeat(81)]) {
    await assert.rejects(invoke('push','--origin',origin,...target.map(s=>s==='e2e'?name:s)),/--name/);
  }
  assert.equal(state.calls.length,0);
  state.override=(req,res,send)=>{res.setHeader('location',origin+'/unexpected');send(307,{secret:'private-response'});};
  await assert.rejects(cli('push'),e=>!e.stderr.includes('private-response')&&!e.stderr.includes(token));
  assert.equal(state.calls.length,1);
  state.override=undefined;
  const {revision}=await cli('push');
  state.override=(req,res,send)=>req.method==='GET'?send(404,{}):send(409,{detail:'private-response'});
  await assert.rejects(cli('push','--apply','--base','new','--revision',revision),/conflict/i);
  assert.equal(state.calls.filter(c=>c.method==='PUT').length,1);
  state.override=(req,res,send)=>req.method==='GET'?send(404,{}):send(200,{revision,digest:stale,sequence:1});
  await assert.rejects(cli('push','--apply','--base','new','--revision',revision),/receipt|response/i);
  assert.equal(state.calls.filter(c=>c.method==='PUT').length,2);
});

test('pull refuses damaged, unsafe and oversized remote bundles before creating output',async t=>{
  const {root,state,cli,push}=await fixture(t);
  const revision=await push();
  const pull=()=>cli('pull','--apply','--revision',revision,'--output','copy');
  for(const [key,value] of [['miniperf.yaml','ZXZpbA=='],['../escape','ZXZpbA==']]) {
    const altered=structuredClone(state.source);
    altered.payload.files[key]=value;
    state.override=(req,res,send)=>send(200,altered);
    await assert.rejects(pull());
  }
  for(const field of ['revision','digest']) {
    state.override=(req,res,send)=>send(200,{...state.source,[field]:stale});
    await assert.rejects(pull());
  }
  state.override=(req,res,send)=>{res.setHeader('content-length',30000000);send(200,{});};
  await assert.rejects(pull());
  for(const file of ['copy','escape']) await assert.rejects(stat(join(root,file)),{code:'ENOENT'});
});

// feature: cliFlags/digest
test('report preview and upload pin approved project and content, excluding private local evidence',async t=>{
  const {root,state,cli,push}=await fixture(t);
  const revision=await push();
  const directory=join(root,'results');
  await mkdir(directory);
  const writer=await LdjsonWriter.create({directory,flushIntervalMs:0});
  try {
    await writer.add({scenarioId:'private',scenarioRef:'private',executor:'journey',sampleKind:'transaction',
      label:'COMBINED',timestampMs:1000,outcome:'passed',elapsedMs:1310});
  } finally {await writer.finalize();}
  await writeFile(join(directory,'run.ai.ldjson'),'private-model-response');
  const {digest}=await cli('upload-results','results');
  assert.match(digest,/^[0-9a-f]{64}$/);
  await assert.rejects(cli('upload-results','results','--apply','--revision',revision,'--digest',stale),/digest/i);
  await assert.rejects(cli('upload-results','results','--apply','--revision',stale,'--digest',digest),/revision/i);
  assert.equal(state.reports.size,0);
  for(let n=0;n<2;n++) {
    await cli('upload-results','results','--apply','--revision',revision,'--digest',digest);
    assert.equal(state.reports.size,1);
  }
  const {payload}=state.calls.at(-1).body;
  assert.equal(payload.provenance,'external');
  assert.equal(payload.trusted,false);
  assert.equal(payload.contentSha256,digest);
  assert.equal(payload.transaction.count,1);
  assert.doesNotMatch(JSON.stringify(payload),/private/);
});

// feature: cliFlags/at
test('historical reads bind the selected revision and never silently use the latest project',async t=>{
  const {root,state,cli,human,push,source}=await fixture(t);
  const old=await push();
  const previous=structuredClone(state.source);
  await writeFile(join(root,'miniperf.yaml'),source+'# later\n');
  const current=(await cli('push')).revision;
  await cli('push','--apply','--base',old,'--revision',current);
  const before=state.calls.length;
  await assert.rejects(cli('push','--at',old),/--at/);
  await assert.rejects(cli('sync','--direction','push','--at',old),/--at/);
  await assert.rejects(cli('pull','--at','bad'),/--at/);
  await assert.rejects(cli('pull','--at',old,'--apply','--revision',current,'--output','copy'),/confirm/);
  assert.equal(state.calls.length,before);
  state.override=(req,res,send)=>send(200,state.source);
  const pull=()=>cli('pull','--at',old,'--apply','--revision',old,'--output','copy');
  await assert.rejects(pull(),/revision mismatch/);
  state.override=(req,res,send)=>send(404,{});
  await assert.rejects(pull(),/revision not found/);
  await assert.rejects(stat(join(root,'copy')),{code:'ENOENT'});
  state.override=(req,res,send)=>send(200,previous);
  const diff=await cli('diff','--at',old);
  assert.equal(diff.selectedRevision,old);
  assert.equal(diff.revision,current);
  assert.deepEqual(diff.changed,['miniperf.yaml']);
  assert.ok((await human('pull','--at',old)).includes('--at '+old+' --apply --revision '+old));
  assert.equal((await pull()).revision,old);
  assert.equal(await readFile(join(root,'copy/miniperf.yaml'),'utf8'),source);
  assert.equal(state.source.revision,current);
  assert.ok(state.calls.slice(before).every(c=>c.method==='GET'&&c.path===route+'?revision='+old));
});

// feature: commands/cloud cliFlags/base cliFlags/base-sequence
test('push binds the reviewed head sequence even when the previous content returns',async t=>{
  const {root,cli,state,push,source,human}=await fixture(t);
  const old=await push();
  await writeFile(join(root,'miniperf.yaml'),source+'# edited\n');
  const preview=await cli('push');
  assert.equal(preview.baseSequence,1);
  assert.match(await human('push'),/--base-sequence 1/);
  const apply=['push','--apply','--revision',preview.revision,'--base',old,'--base-sequence'];
  state.source.sequence=state.version=3;
  await assert.rejects(cli(...apply,'1'),/sequence changed/);
  await assert.rejects(cli(...apply,'0'),/positive sequence/);
  await assert.rejects(cli('pull','--base-sequence','3'),/base-sequence/);
  assert.equal(state.calls.filter(c=>c.method==='PUT').length,1);
  assert.equal((await cli(...apply,'3')).sequence,4);
  assert.equal(state.calls.at(-1).body.baseSequence,3);
  assert.equal((await cli(...apply,'3')).unchanged,true);
  assert.equal(state.calls.filter(c=>c.method==='PUT').length,2);
});

async function agent(t,setup,settings={}){
  const {Client}=await import('./mcp-client.mjs');
  const {StdioClientTransport}=await import('@modelcontextprotocol/sdk/client/stdio.js');
  const {ElicitRequestSchema}=await import('@modelcontextprotocol/sdk/types.js');
  const {root,origin,target}=setup;
  const args=[resolve('dist/cli.js'),'mcp','--workspace',root];
  if(settings.cloud!==false)args.push('--allow-cloud','--origin',origin,...target);
  if(settings.cancel)args.push('--allow-cloud-cancel');
  if(settings.launch)args.push('--allow-cloud-run',settings.launch);
  if(settings.write!==false)args.push('--allow-writes');
  const client=new Client({name:'transfer-test',version:'1.0.0'},{capabilities:{elicitation:{form:{}}}});
  const prompts=[];
  client.setRequestHandler(ElicitRequestSchema,async ({params})=>{
    prompts.push(params.message);
    if(settings.approve && !await settings.approve(params.message))return {action:'decline'};
    return {action:'accept',content:{confirm:true}};
  });
  const transport=new StdioClientTransport({command:process.execPath,args,cwd:root,env:{PATH:process.env.PATH,CLOUD_TOKEN:token,PASS:secret},stderr:'pipe'});
  await client.connect(transport);
  t.after(()=>client.close());
  await client.listTools();
  const call=async (name,args,denied=false)=>{
    const result=await client.callTool({name,arguments:{schemaVersion:'1.0.0',...args}});
    assert.doesNotMatch(JSON.stringify(result),/only-authenticated|not-for-the-cloud|private-response|shop\.yaml|X-Auth|private-model-response/);
    assert.equal(!!result.isError,denied,JSON.stringify(result.content).slice(0,320));
    if(denied)return;
    const value=JSON.parse(result.content[0].text);
    assert.deepEqual(result.structuredContent,value);
    const {validate}=await import('../dist/schemas/index.js');
    assert.equal(value.schemaVersion,args.schemaVersion??'1.0.0');
    assert.deepEqual(validate('mcp-'+name.replaceAll('_','-')+'-output',value.schemaVersion,value),[]);
    assert.equal(value.startsTest,name==='cloud_run'&&!value.replayed);
    return value;
  };
  return {client,prompts,call,preview:(action='push',path='miniperf.yaml',options={})=>call('cloud_preview',{action,path,...options}),
    apply:({previewId},denied=false)=>call('cloud_apply',{previewId},denied)};
}

// feature: cliFlags/allow-cloud
test('MCP cloud access requires a startup destination and independent write permission',async t=>{
  const {parseMcpOptions}=await import('../dist/mcp.js');
  const setup=await fixture(t);
  const scope=['--origin',setup.origin,...setup.target];
  for(const args of [['--allow-cloud-cancel'],['--workspace',setup.root,'--allow-cloud','--allow-cloud-cancel','--allow-cloud-cancel',...scope],scope,['--allow-cloud',...scope],['--allow-cloud','--workspace',setup.root],
    ['--allow-cloud','--workspace',setup.root,...scope,...scope]])assert.throws(()=>parseMcpOptions(args));
  const names=async client=>(await client.listTools()).tools.map(t=>t.name).filter(n=>n.startsWith('cloud_'));
  assert.deepEqual(await names((await agent(t,setup,{cloud:false})).client),[]);
  const {client,preview,call}=await agent(t,setup,{write:false});
  assert.deepEqual(await names(client),['cloud_preview','cloud_status','cloud_compile_status','cloud_sources','cloud_review']);
  assert.equal((await preview()).previewId,undefined);
  await call('cloud_preview',{action:'push',path:'miniperf.yaml',origin:'http://elsewhere.test'},true);
  assert.deepEqual(setup.state.calls.map(c=>c.method),['GET']);
});

// feature: mcpTools/cloud_run
// feature: cliFlags/allow-cloud-run
test('MCP cloud_run requires a separate digest, exact CLI review and human approval for one billable submission',async t=>{
  const {parseMcpOptions,createMcpServer}=await import('../dist/mcp.js');
  const setup=await fixture(t);
  const {root,origin,state,cli,target}=setup;
  const path='cart.review.json',key='launch-0001',runId='run-0000000001';
  const review={schemaVersion:'1.0.0',destination:{origin,account:'account-1',project:'proj-1',name:'e2e'},
    test:{name:'e2e',revision:'a'.repeat(64),proof:'b'.repeat(64),testId:'tst-0000000001',users:2,
      publicEnv:{SITE:'private-site'},runtime:{origins:['https://private-origin.invalid'],modes:['assert'],maxDecisions:3,shareEvidence:true},
      browsers:['chrome'],count:1,estimatedVuHours:2,placement:{region:'us-east-1',count:1,maxDurationMs:3600000,runnerSize:'s'}}};
  const save=()=>writeFile(join(root,path),JSON.stringify(review));
  await save();
  const {confirm}=await cli('run',path,'--key',key);
  const flags=['--workspace',root,'--allow-cloud','--origin',origin,...target,'--allow-cloud-run'];
  for(const args of [flags,[...flags,'yes'],[...flags,confirm,'--allow-cloud-run',confirm],['--allow-cloud-run',confirm]])
    assert.throws(()=>parseMcpOptions(args));
  await assert.rejects(createMcpServer({workspace:root,allowCloudRun:confirm}));
  const plain=await agent(t,setup,{cancel:true});
  assert.equal((await plain.client.listTools()).tools.some(tool=>tool.name==='cloud_run'),false);
  let approval='deny';
  const operator=await agent(t,setup,{write:false,launch:confirm,approve:async()=>{
    if(approval==='replace')await writeFile(join(root,path),JSON.stringify({...review,test:{...review.test,proof:stale}}));
    return approval!=='deny';
  }});
  const args={path,key,apply:true};
  const run=(extra={},deny=true)=>operator.call('cloud_run',{...args,...extra},deny);
  await symlink(path,join(root,'link.json'));
  for(const extra of [{path:'link.json'},{path:'../cart.review.json'},{apply:false},{apply:undefined},
    {project:'other'},{key:'launch-0002'},{confirm},{authorizeLoad:true}])await run(extra);
  assert.equal(operator.prompts.length,0);
  await run();
  assert.equal(operator.prompts.length,1);
  const prompt=operator.prompts[0];
  for(const phrase of ['billable',origin,'account-1','proj-1','e2e',review.test.testId,review.test.revision,'2 users',
    'us-east-1','3600','VU-hours','chrome','3 decisions','evidence'])assert.ok(prompt.includes(phrase),phrase);
  for(const phrase of [review.test.proof,confirm,token,'private-origin','private-site'])assert.ok(!prompt.includes(phrase));
  approval='replace';
  await run();
  await save();
  assert.equal(state.calls.length,0);
  approval='accept';
  state.override=(req,res,send)=>{
    if(state.calls.length>1)res.setHeader('idempotent-replayed','true');
    send(state.calls.length>1?200:201,{runId,status:'allocating'});
  };
  const expected={schemaVersion:'1.0.0',runId,status:'allocating',reportUrl:origin+'/runs/'+runId};
  assert.deepEqual(await run({},false),{...expected,startsTest:true,replayed:false});
  await run();
  assert.equal(operator.prompts.length,3);
  assert.equal(state.calls.length,1);
  const replay=await agent(t,setup,{launch:confirm});
  assert.deepEqual(await replay.call('cloud_run',args),{...expected,startsTest:false,replayed:true});
  assert.equal(state.calls.length,2);
  assert.deepEqual(state.calls[0].body,state.calls[1].body);
  for(const request of state.calls){
    assert.equal(request.path,'/v1/runs');
    assert.equal(request.headers['idempotency-key'],key);
    assert.equal(request.headers['x-account-id'],'account-1');
    assert.equal(request.headers.authorization,'Bearer '+token);
    assert.equal(request.body.miniPerf.authorized,true);
    assert.equal(request.body.miniPerf.proof,review.test.proof);
  }
  state.override=(_req,_res,send)=>send(503,{message:'private-response'});
  const ambiguous=await agent(t,setup,{launch:confirm});
  const result=await ambiguous.client.callTool({name:'cloud_run',arguments:{schemaVersion:'1.0.0',...args}});
  assert.equal(result.isError,true);
  assert.match(result.content[0].text,/cloud_status/);
  assert.doesNotMatch(result.content[0].text,/private-response|startsTest/);
  await ambiguous.call('cloud_run',args,true);
  assert.equal(state.calls.length,3);
  assert.equal(ambiguous.prompts.length,1);
});

// feature: mcpTools/cloud_sources
test('MCP cloud_sources returns only the configured name, newest first and without source contents',async t=>{
  const setup=await fixture(t);
  const {state}=setup;
  const {client,call,prompts}=await agent(t,setup,{write:false});
  const tool=(await client.listTools()).tools.find(tool=>tool.name==='cloud_sources');
  assert.equal(tool.annotations.readOnlyHint,true);
  for(const args of [{name:'other'},{project:'other'},{apply:true},{schemaVersion:'1.1.0'}])
    await call('cloud_sources',args,true);
  assert.equal(state.calls.length,0);
  const newest={name:'e2e',revision:'a'.repeat(64),sequence:3,createdAt:'2026-12-13T10:00:00.000Z'};
  const other={name:'E2E',revision:'b'.repeat(64),sequence:2,createdAt:'2026-12-12T10:00:00.000Z'};
  const old={name:'e2e',revision:'c'.repeat(64),sequence:1,createdAt:'2026-12-11T10:00:00.000Z'};
  state.override=(req,res,send)=>send(200,{sources:[newest,other,old]});
  assert.deepEqual(await call('cloud_sources',{}),{schemaVersion:'1.0.0',startsTest:false,sources:[newest,old]});
  state.override=(req,res,send)=>send(200,{sources:[other]});
  assert.deepEqual((await call('cloud_sources',{})).sources,[]);
  state.override=(req,res,send)=>send(200,{sources:[{...newest,payload:'private-response'}]});
  await call('cloud_sources',{},true);
  state.override=(req,res,send)=>send(403,{detail:'private-response'});
  await call('cloud_sources',{},true);
  assert.equal(prompts.length,0);
  assert.equal(state.calls.length,4);
  for(const request of state.calls){
    assert.equal(request.method,'GET');
    assert.equal(request.path,'/v1/projects/proj-1/miniperf/sources/revisions');
    assert.equal(request.headers.authorization,'Bearer '+token);
    assert.equal(request.headers['x-account-id'],'account-1');
    assert.equal(request.body,undefined);
  }
});

// feature: mcpTools/cloud_review
test('MCP cloud_review exposes only saved launch metadata and binding names without write permission',async t=>{
  const setup=await fixture(t);
  const {state}=setup;
  const {client,call,prompts}=await agent(t,setup,{write:false});
  const tool=(await client.listTools()).tools.find(tool=>tool.name==='cloud_review');
  assert.equal(tool.annotations.readOnlyHint,true);
  const testId='tst-0123456789',revision='a'.repeat(64),proof='b'.repeat(64);
  const placement={region:'us-east-1',count:2,maxDurationMs:600000,runnerSize:'s',syncStartSeconds:30};
  const metadata={testId,name:'e2e',revision,users:12,estimatedVuHours:2,placement,browsers:['chrome','webkit']};
  const saved={...metadata,count:2,proof,publicEnv:{URL:'https://private-response.example',ENV:'private-response'},
    tunnelRefs:{'web-cart':{id:'tun-abcdef1234',origin:'https://private-response.example'}}};
  const secretRefs={PASS:'sec-0123456789'};
  const runtime={origins:['https://private-response.example'],modes:['assert'],maxDecisions:3,shareEvidence:true};
  for(const args of [{},{testId:'x'},{testId,project:'other'},{testId,name:'other'},{testId,apply:true},{testId,path:'save.json'}])
    await call('cloud_review',args,true);
  assert.equal(state.calls.length,0);
  const summary={schemaVersion:'1.0.0',startsTest:false,...metadata};
  const bindingNames={publicEnv:['ENV','URL'],secretRefs:['PASS'],tunnelRefs:['web-cart']};
  state.override=(req,res,send)=>send(200,{...saved,secretRefs});
  assert.deepEqual(await call('cloud_review',{testId}),{...summary,bindingNames});
  state.override=(req,res,send)=>send(200,{...saved,runtime});
  assert.deepEqual(await call('cloud_review',{testId}),{
    ...summary,bindingNames:{...bindingNames,secretRefs:[]},
    runtime:{originCount:1,modes:['assert'],maxDecisions:3,shareEvidence:true}
  });
  const resourceSha256='d'.repeat(64),single={region:placement.region,count:1,maxDurationMs:600000,runnerSize:'s'};
  const resourceReads=[{name:'cart.price',tunnel:'web-cart',version:'1.0.0',worker:2,evidence:0}];
  state.override=(req,res,send)=>send(200,{...saved,count:1,placement:single,resourceSha256,resourceReads});
  await call('cloud_review',{testId},true);
  assert.deepEqual(await call('cloud_review',{testId,schemaVersion:'1.1.0'}),{
    ...summary,schemaVersion:'1.1.0',placement:single,resourceSha256,bindingNames:{...bindingNames,secretRefs:[]}
  });
  assert.deepEqual(await call('cloud_review',{testId,schemaVersion:'1.2.0'}),{
    ...summary,schemaVersion:'1.2.0',placement:single,resourceSha256,resourceReads,bindingNames:{...bindingNames,secretRefs:[]}
  });
  const regions=[{region:'us-east-1',count:1,weight:0.5},{region:'eu-west-1',count:1,weight:1}];
  const regional={...metadata,browsers:[],placement:{...placement,regions}};
  state.override=(req,res,send)=>send(200,{...regional,count:2,proof});
  for(const schemaVersion of ['1.0.0','1.1.0','1.2.0'])
    await call('cloud_review',{testId,schemaVersion},true);
  assert.deepEqual(await call('cloud_review',{testId,schemaVersion:'1.3.0'}),{
    ...summary,...regional,schemaVersion:'1.3.0',bindingNames:{publicEnv:[],secretRefs:[],tunnelRefs:[]}
  });
  for(const change of [{name:'other'},{testId:'tst-abcdef1234'},{proof:'invalid'},{provider:'private-model-response'}]){
    state.override=(req,res,send)=>send(200,{...saved,...change});
    await call('cloud_review',{testId},true);
  }
  state.override=(req,res,send)=>send(403,{detail:'private-response'});
  await call('cloud_review',{testId},true);
  assert.equal(prompts.length,0);
  assert.equal(state.calls.length,14);
  for(const request of state.calls){
    assert.equal(request.method,'GET');
    assert.equal(request.path,'/v1/projects/proj-1/miniperf/tests/'+testId+'/review');
    assert.equal(request.headers.authorization,'Bearer '+token);
    assert.equal(request.headers['x-account-id'],'account-1');
    assert.equal(request.body,undefined);
  }
});

// feature: mcpTools/cloud_compile
test('MCP cloud compilation previews offline and requires exact human approval for each generation',async t=>{
  const setup=await fixture(t);
  const {state,origin}=setup;
  const selection={testId:'tst-0123456789',revision:'a'.repeat(64),output:'new-copy',maxCalls:7,key:'review-0001'};
  const {key,...body}=selection;
  const ready={state:'ready',name:selection.output,revision:'b'.repeat(64)};
  let approve=false;
  const {call,prompts}=await agent(t,setup,{approve:()=>approve});
  const apply={...selection,apply:true};
  const preview=await call('cloud_compile',selection);
  assert.equal(preview.state,'preview');
  assert.equal(preview.apply,false);
  assert.equal(preview.sourceRevision,selection.revision);
  assert.equal(preview.destination.name,'e2e');
  for(const extra of [{maxCalls:-1},{maxCalls:101},{maxCalls:1.5},{output:'e2e'},{origin},{authorizeGeneration:true},{confirm:true}]){
    await call('cloud_compile',{...apply,...extra},true);
  }
  assert.equal(prompts.length,0);
  await call('cloud_compile',apply,true);
  assert.equal(prompts.length,1);
  for(const item of [origin,'account-1','proj-1','e2e',selection.testId,selection.revision,selection.output,'7 metered'])
    assert.ok(prompts[0].includes(item),item);
  assert.doesNotMatch(prompts[0],/only-authenticated|not-for-the-cloud/);
  assert.equal(state.calls.length,0);
  approve=true;
  state.override=(req,res,send)=>send(200,ready);
  const result=await call('cloud_compile',apply);
  assert.equal(prompts.length,2);
  assert.equal(result.state,'ready');
  assert.equal(result.revision,ready.revision);
  assert.equal(result.name,selection.output);
  assert.equal(result.apply,true);
  assert.ok(!JSON.stringify(result).includes(key));
  assert.equal(state.calls.length,1);
  const request=state.calls[0];
  assert.equal(request.method,'POST');
  assert.equal(request.path,'/v1/projects/proj-1/miniperf/compilations');
  assert.equal(request.headers['idempotency-key'],key);
  assert.equal(request.headers.authorization,'Bearer '+token);
  assert.equal(request.headers['x-account-id'],'account-1');
  assert.deepEqual(request.body,{...body,name:'e2e',authorizeGeneration:true});
  state.override=(req,res,send)=>send(502,{detail:'private-response'});
  await call('cloud_compile',apply,true);
  assert.equal(prompts.length,3);
  assert.equal(state.calls.length,2);
});

test('MCP cloud compilation cancellation invalidates late approval without a generation request',async t=>{
  const setup=await fixture(t);
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  const {client,call,prompts}=await agent(t,setup,{approve:async()=>{started.resolve();return await release.promise;}});
  const selection={testId:'tst-0123456789',revision:'a'.repeat(64),output:'new-copy',maxCalls:4,key:'review-0003'};
  const controller=new AbortController();
  const pending=client.callTool({name:'cloud_compile',arguments:{schemaVersion:'1.0.0',...selection,apply:true}},
    undefined,{signal:controller.signal});
  try {
    await Promise.race([started.promise,pending.then(()=>assert.fail('expected a confirmation prompt'))]);
    await call('cloud_compile',{...selection,apply:true},true);
    controller.abort();
    await assert.rejects(pending);
  } finally {release.resolve(true);}
  assert.equal((await call('cloud_compile',selection)).state,'preview');
  assert.equal(prompts.length,1);
  assert.equal(setup.state.calls.length,0);
});

// feature: mcpTools/cloud_compile_status
test('MCP cloud compilation status needs no write permission and cannot authorize generation',async t=>{
  const setup=await fixture(t);
  const {state}=setup;
  const {call,prompts}=await agent(t,setup,{write:false});
  const selection={testId:'tst-0123456789',revision:'a'.repeat(64),output:'new-copy',maxCalls:0,key:'review-0002'};
  const {key,...body}=selection;
  for(const extra of [{apply:true},{authorizeGeneration:true},{key:''}]){
    await call('cloud_compile_status',{...selection,...extra},true);
  }
  assert.equal(state.calls.length,0);
  for(const receipt of [{state:'missing'},{state:'pending'},{state:'failed',reason:'compile_timeout'},
    {state:'failed',reason:'compile_failed'},{state:'ready',name:selection.output,revision:'b'.repeat(64)}]){
    state.override=(req,res,send)=>send(200,receipt);
    const result=await call('cloud_compile_status',selection);
    for(const [field,value] of Object.entries(receipt))assert.equal(result[field],value);
    assert.ok(!JSON.stringify(result).includes(key));
  }
  assert.equal(prompts.length,0);
  assert.equal(state.calls.length,5);
  for(const request of state.calls){
    assert.equal(request.method,'POST');
    assert.equal(request.path,'/v1/projects/proj-1/miniperf/compilation-receipts');
    assert.equal(request.headers['idempotency-key'],key);
    assert.deepEqual(request.body,{...body,name:'e2e'});
  }
});

// feature: mcpTools/cloud_apply mcpTools/cloud_preview
test('MCP transfers immutable bundles and external summaries without revealing source or rerunning a test',async t=>{
  const setup=await fixture(t);
  const {root,state,source}=setup;
  const {preview,apply,prompts}=await agent(t,setup);
  const first=await preview();
  assert.equal(first.fileCount,2);
  assert.equal(first.secretCount,1);
  assert.equal(first.added,2);
  assert.equal((await apply(first)).sequence,1);
  await apply(first,true);
  assert.match(prompts[0],/shop\.yaml/);
  assert.match(prompts[0],/proj-1/);
  assert.doesNotMatch(prompts[0],/only-authenticated|not-for-the-cloud|X-Auth/);
  assert.equal((await preview('diff')).unchanged,true);
  const pull=await preview('pull','copy');
  assert.equal((await apply(pull)).revision,first.revision);
  assert.equal(await readFile(join(root,'copy/miniperf.yaml'),'utf8'),source);
  await writeFile(join(root,'miniperf.yaml'),source+'# edited\n');
  const next=await preview();
  assert.equal(next.changed,1);
  await apply(next);
  assert.equal(state.calls.at(-1).body.baseSequence,1);
  const directory=join(root,'results');
  await mkdir(directory);
  const writer=await LdjsonWriter.create({directory,flushIntervalMs:0});
  try {
    await writer.add({scenarioId:'private',scenarioRef:'private',executor:'journey',sampleKind:'transaction',
      label:'COMBINED',timestampMs:1000,outcome:'passed',elapsedMs:1310});
  } finally {await writer.finalize();}
  await writeFile(join(directory,'run.ai.ldjson'),'private-model-response');
  const report=await preview('upload-results','results');
  const receipt=await apply(report);
  assert.equal(receipt.digest,report.digest);
  assert.equal(receipt.trusted,false);
  assert.equal(receipt.transactions,1);
  assert.equal(state.reports.size,1);
  assert.doesNotMatch(JSON.stringify(state.calls.at(-1).body),/private/);
  assert.equal(prompts.length,4);
  assert.ok(state.calls.every(c=>c.headers.authorization==='Bearer '+token&&c.headers['x-account-id']==='account-1'));
});

test('MCP rejects denied, superseded and changed transfers including a restore during approval',async t=>{
  const setup=await fixture(t);
  const {root,state,push,source}=setup;
  const original=await push();
  const file=join(root,'miniperf.yaml');
  await writeFile(file,source+'# new\n');
  let approve=()=>false;
  const {preview,apply,call,prompts}=await agent(t,setup,{approve:()=>approve()});
  for(const [action,path] of [['push','../outside.yaml'],['pull','../copy'],['pull','node_modules'],['pull','shop.yaml']])
    await call('cloud_preview',{action,path},true);
  const stale=await preview();
  await preview('diff');
  await apply(stale,true);
  assert.equal(prompts.length,0);
  await apply(await preview(),true);
  approve=async()=>{await writeFile(file,source+'# another edit\n');return true;};
  await apply(await preview(),true);
  approve=()=>{state.source.sequence++;return true;};
  await apply(await preview(),true);
  approve=async()=>{await mkdir(join(root,'copy'));return true;};
  await apply(await preview('pull','copy'),true);
  await assert.rejects(stat(join(root,'copy/miniperf.yaml')),{code:'ENOENT'});
  assert.equal(state.calls.filter(c=>c.method==='PUT').length,1);
  assert.equal(state.source.revision,original);
  state.override=(req,res,send)=>send(403,{error:'private-response'});
  await call('cloud_preview',{action:'diff',path:'miniperf.yaml'},true);
});

test('the packaged MCP client previews without permission to publish',async t=>{
  const {root,origin,state}=await fixture(t);
  const {stdout}=await promisify(execFile)(process.execPath,[resolve('examples/api/journey/cloud-agent.mjs'),'push','miniperf.yaml','e2e'],{
    cwd:root,env:{PATH:process.env.PATH,MAXOPERF_ORIGIN:origin,ACCOUNT_ID:'account-1',PROJECT_ID:'proj-1',MAXOPERF_TOKEN:token}
  });
  const result=JSON.parse(stdout);
  assert.equal(result.fileCount,2);
  assert.equal(result.previewId,undefined);
  assert.deepEqual(state.calls.map(c=>c.method),['GET']);
});

test('MCP can pull an exact historical revision and refuses a substituted response',async t=>{
  const setup=await fixture(t);
  const {state,root,source,push,cli}=setup;
  const old=await push();
  const previous=structuredClone(state.source);
  await writeFile(join(root,'miniperf.yaml'),source+'# later\n');
  const current=(await cli('push')).revision;
  await cli('push','--apply','--base',old,'--revision',current);
  const {preview,apply,call}=await agent(t,setup);
  const before=state.calls.length;
  state.override=(req,res,send)=>send(200,state.source);
  await call('cloud_preview',{action:'pull',path:'copy',at:old},true);
  state.override=(req,res,send)=>send(200,previous);
  const historic=await preview('pull','copy',{at:old});
  assert.equal((await apply(historic)).revision,old);
  assert.equal(await readFile(join(root,'copy/miniperf.yaml'),'utf8'),source);
  assert.equal(state.source.revision,current);
  assert.ok(state.calls.slice(before).every(c=>c.method==='GET'&&c.path===route+'?revision='+old));
});

test('cancelling the MCP approval consumes the preview and cannot dispatch a write',async t=>{
  const setup=await fixture(t);
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  const {client,preview,apply}=await agent(t,setup,{approve:async()=>{started.resolve();return await release.promise;}});
  const draft=await preview();
  const controller=new AbortController();
  const run=client.callTool({name:'cloud_apply',arguments:{schemaVersion:'1.0.0',previewId:draft.previewId}},
    undefined,{signal:controller.signal});
  try {
    await Promise.race([started.promise,run.then(()=>assert.fail('expected a confirmation prompt'))]);
    await apply(draft,true);
    controller.abort();
    await assert.rejects(run);
  } finally {release.resolve(true);}
  await apply(draft,true);
  assert.equal((await preview('diff')).base,'new');
  assert.ok(setup.state.calls.every(c=>c.method==='GET'));
});

// feature: cliFlags/key
test('register a frozen revision and approve one exact launch with an account-scoped retry key',async t=>{
  const {root,origin,state,cli,human,target,invoke}=await fixture(t);
  const revision='2'.repeat(64),proof='a'.repeat(64);
  const save=['register','--revision',revision,'--region','us-east-1','--workers','2','--seconds','600','--key','save-0001','--output','review.json'];
  const run=['run','review.json','--key','launch-0001'];
  const placement={region:'us-east-1',count:2,maxDurationMs:600000,runnerSize:'s',syncStartSeconds:30};
  const source={name:'e2e',revision,placement};
  const response={...source,proof,testId:'tst-0000000001',users:2,browsers:['chrome'],count:2,estimatedVuHours:1/3};
  let saved=response;
  state.override=(req,res,send)=>{
    if(req.url==='/v1/projects/proj-1/miniperf/tests')return send(200,saved);
    if(req.url==='/v1/runs')return send(201,{runId:'run-0000000001',status:'allocating'});
    send(400,{});
  };
  assert.equal((await cli(...save)).startsTest,false);
  await assert.rejects(stat(join(root,'review.json')),{code:'ENOENT'});
  await assert.rejects(cli(...run,'--apply'),/review|approval/i);
  await assert.rejects(cli('push','--key','launch-0001'),/option|cloud/i);
  assert.equal(state.calls.length,0);
  saved={...response,placement:{...placement,count:3}};
  await assert.rejects(cli(...save,'--apply'),/receipt/i);
  await assert.rejects(stat(join(root,'review.json')),{code:'ENOENT'});
  saved=response;
  const review=await cli(...save,'--apply');
  assert.equal(review.startsTest,false);
  assert.deepEqual(state.calls.at(-1).body,source);
  assert.equal(state.calls.at(-1).headers['idempotency-key'],'save-0001');
  assert.equal(state.calls.at(-1).method,'POST');
  assert.equal(state.calls.at(-1).headers.authorization,'Bearer '+token);
  const stored=await readFile(join(root,'review.json'),'utf8');
  assert.doesNotMatch(stored,/only-authenticated/);
  const {confirm}=await cli(...run);
  assert.match(confirm,/^[a-f0-9]{64}$/);
  assert.ok((await human(...run)).includes('--confirm '+confirm));
  const consent=['--apply','--confirm',confirm,'--authorize-load'];
  await assert.rejects(cli(...run,'--apply','--confirm',confirm),/authorize-load/);
  await assert.rejects(cli('run','review.json','--key','launch-0002',...consent),/confirm/i);
  await assert.rejects(invoke(...run,...consent,'--origin',origin,...target.map(s=>s==='proj-1'?'proj-2':s)),/destination/i);
  assert.equal(state.calls.length,2);
  const result=await cli(...run,...consent);
  assert.equal(result.runId,'run-0000000001');
  assert.equal(result.startsTest,true);
  assert.deepEqual(state.calls.at(-1).body,{testId:response.testId,engineKind:'miniperf',
    miniPerf:{projectId:'proj-1',...source,proof,users:2,authorized:true}});
  assert.equal(state.calls.at(-1).method,'POST');
  assert.equal(state.calls.at(-1).headers['idempotency-key'],'launch-0001');
  state.override=(_req,res,send)=>{
    res.setHeader('Idempotent-Replayed','true');
    send(200,{runId:'run-0000000001',status:'cancelled'});
  };
  const recovered=await cli(...run,...consent);
  assert.equal(recovered.replayed,true);
  assert.equal(recovered.startsTest,false);
  assert.equal(recovered.status,'cancelled');
  state.override=(_req,_res,send)=>send(409,{reason:'private-response'});
  await assert.rejects(cli(...run,...consent),e=>/conflict/i.test(e.stderr)&&!e.stderr.includes('private-response'));
});

test('SDK and CLI share review digests and reject changed approvals before dispatch',async t=>{
  const {root,origin,state,cli}=await fixture(t);
  const {managedJourneys}=await import('../dist/index.js');
  const scope={origin,account:'account-1',project:'proj-1',name:'e2e',tokenEnv:'MINIPERF_SDK_TEST_TOKEN'};
  process.env[scope.tokenEnv]=token;
  t.after(()=>{delete process.env[scope.tokenEnv]});
  const sdk=managedJourneys(scope);
  const revision='7'.repeat(64),key='sdk-run-0001';
  const registration={key:'sdk-save-0001',revision,region:'us-east-1',workers:1,seconds:3600};
  state.override=(req,res,send)=>{
    if(req.url.endsWith('/tests'))return send(200,{...state.calls.at(-1).body,users:1,count:1,estimatedVuHours:1,
      browsers:[],proof:'c'.repeat(64),testId:'tst-0000000001'});
    return send(201,{status:'allocating',runId:'run-0000000001'});
  };
  await assert.rejects(sdk.register({...registration,workers:0}));
  await assert.rejects(sdk.register({...registration,key:12345678}));
  assert.equal(state.calls.length,0);
  const review=await sdk.register(registration);
  assert.equal(state.calls.length,1);
  assert.ok(!JSON.stringify(review).includes(token));
  await writeFile(join(root,'sdk.json'),JSON.stringify(review));
  const {confirm}=await cli('run','sdk.json','--key',key);
  assert.equal(sdk.preview(review,key).confirm,confirm);
  const approval={key,confirm,authorizeLoad:true};
  await assert.rejects(sdk.launch(review,{...approval,authorizeLoad:'true'}),/authorize/i);
  await assert.rejects(sdk.launch(review,{...approval,key:key+'2'}),/confirm/i);
  await assert.rejects(sdk.launch({...review,test:{...review.test,revision:stale}},approval),/confirm/i);
  await assert.rejects(managedJourneys({...scope,account:'other'}).launch(review,approval),/destination/i);
  assert.equal(state.calls.length,1);
  assert.equal((await sdk.launch(review,approval)).runId,'run-0000000001');
  assert.equal(state.calls.length,2);
  assert.equal(state.calls.at(-1).headers['idempotency-key'],key);
  assert.equal(state.calls.at(-1).path,'/v1/runs');
  assert.equal(state.calls.at(-1).body.miniPerf.authorized,true);
  for(const status of [404,503,200]){
    state.override=(_req,_res,send)=>send(status,{detail:'private-response'});
    const before=state.calls.length;
    await assert.rejects(sdk.launch(review,approval),e=>!e.message.includes('private-response')&&(status===404||/cloud status/.test(e.message)));
    assert.equal(state.calls.length,before+1);
    assert.equal(state.calls.at(-1).path,'/v1/runs');
    assert.deepEqual(state.calls.at(-1).body,state.calls[1].body);
  }
});

test('a registration waits while the service is busy, and repeats nothing else',{timeout:90000},async t=>{
  const {managedJourneys}=await import('../dist/index.js');
  process.env.MINIPERF_SDK_BUSY_TOKEN=token;
  t.after(()=>{delete process.env.MINIPERF_SDK_BUSY_TOKEN});
  const registration={key:'sdk-save-0001',revision:'7'.repeat(64),region:'us-east-1',workers:1,seconds:3600};
  // Registers against a service that gives the listed answers first.
  const register=async answers=>{
    const {origin,state}=await fixture(t);
    const sdk=managedJourneys({origin,account:'account-1',project:'proj-1',name:'e2e',tokenEnv:'MINIPERF_SDK_BUSY_TOKEN'});
    state.override=(_req,_res,send)=>answers.length?send(answers.shift(),{message:'private-response'}):
      send(200,{...state.calls.at(-1).body,users:1,count:1,estimatedVuHours:1,browsers:[],proof:'c'.repeat(64),testId:'tst-0000000001'});
    const result=await sdk.register(registration).then(value=>value.test.testId,error=>error.message);
    return {result,calls:state.calls};
  };
  const [soon,never,broken]=await Promise.all([register([503]),register([503,503,503,503]),register([500])]);
  assert.equal(soon.result,'tst-0000000001');
  assert.equal(soon.calls.length,2);
  assert.match(never.result,/HTTP 503/);
  assert.equal(never.calls.length,4);
  for(const {calls} of [soon,never])for(const call of calls){
    assert.equal(call.headers['idempotency-key'],registration.key);
    assert.deepEqual(call.body,calls[0].body);
  }
  assert.match(broken.result,/HTTP 500/);
  assert.equal(broken.calls.length,1);
});

test('cloud help and offline registration require explicit decision and origin approval',async t=>{
  const {cli,state}=await fixture(t);
  const {stdout}=await promisify(execFile)(process.execPath,['dist/cli.js','cloud','--help']);
  assert.match(stdout,/--runtime-mode act\|assert\|decide/);
  const args=['register','--revision','8'.repeat(64),'--region','us-east-1','--workers','1','--seconds','30',
    '--output','review.json','--key','control-review','--runtime-mode','decide','--max-decisions','2'];
  await assert.rejects(cli(...args,'--share-evidence'),/runtime-origin/);
  args.push('--runtime-origin','https://shop.example');
  await assert.rejects(cli(...args),/share-evidence/);
  assert.deepEqual((await cli(...args,'--share-evidence')).runtime,
    {origins:['https://shop.example'],modes:['decide'],maxDecisions:2,shareEvidence:true});
  assert.equal(state.calls.length,0);
});

test('runtime approval is explicit, echoed exactly and bound to the launch digest',async t=>{
  const {root,origin,state,cli,human}=await fixture(t);
  const {managedJourneys}=await import('../dist/index.js');
  const scope={origin,account:'account-1',project:'proj-1',name:'e2e',tokenEnv:'MINIPERF_RUNTIME_TEST_TOKEN'};
  process.env[scope.tokenEnv]=token;
  t.after(()=>{delete process.env[scope.tokenEnv]});
  const sdk=managedJourneys(scope);
  const revision='8'.repeat(64),key='runtime-0001';
  const registration={key:'runtime-save',revision,region:'us-east-1',workers:1,seconds:3600};
  const runtime={origins:['https://shop.example','https://checkout.example'],modes:['assert','act'],maxDecisions:4,shareEvidence:true};
  const save=['register','--revision',revision,'--region','us-east-1','--workers','1','--seconds','3600','--output','review.json','--key',registration.key,
    '--runtime-origin',runtime.origins[0],'--runtime-origin',runtime.origins[1],'--runtime-mode','assert','--runtime-mode','act','--max-decisions','4'];
  await assert.rejects(cli(...save,'--apply'),/share-evidence/);
  for(const changed of [{origins:[]},{origins:['https://*.example']},{origins:['https://shop.example/']},{shareEvidence:false},{modes:['act','act']},{maxDecisions:31}])
    await assert.rejects(sdk.register({...registration,runtime:{...runtime,...changed}}));
  await assert.rejects(sdk.register({...registration,runtime,workers:5}));
  await assert.rejects(sdk.register({...registration,runtime,workers:2,seconds:86399}));
  save.push('--share-evidence');
  assert.deepEqual((await cli(...save)).runtime,runtime);
  assert.equal(state.calls.length,0);
  let substitute=true;
  state.override=(req,res,send)=>{
    if(req.url.endsWith('/tests'))return send(200,{...state.calls.at(-1).body,users:1,count:1,estimatedVuHours:1,
      runtime:substitute?{...runtime,maxDecisions:6}:runtime,browsers:['chrome'],proof:'c'.repeat(64),testId:'tst-0000000001'});
    return send(201,{status:'allocating',runId:'run-0000000001'});
  };
  await assert.rejects(sdk.register({...registration,runtime}),/receipt/i);
  substitute=false;
  await cli(...save,'--apply');
  assert.deepEqual(state.calls.at(-1).body.runtime,runtime);
  const review=JSON.parse(await readFile(join(root,'review.json'),'utf8'));
  const {confirm}=sdk.preview(review,key);
  const run=['run','review.json','--key',key];
  const summary=await human(...run);
  for(const text of [...runtime.origins,'assert','act','4 decisions','evidence',confirm])assert.ok(summary.includes(text),text);
  const approval={key,confirm,authorizeLoad:true};
  await assert.rejects(sdk.launch({...review,test:{...review.test,runtime:{...runtime,maxDecisions:5}}},approval),/confirm/i);
  await assert.rejects(cli(...run,'--max-decisions','5','--apply','--confirm',confirm,'--authorize-load'));
  assert.equal(state.calls.length,2);
  await cli(...run,'--apply','--confirm',confirm,'--authorize-load');
  assert.deepEqual(state.calls.at(-1).body.miniPerf.runtime,runtime);
});

// feature: cliFlags/max-decisions cliFlags/region cliFlags/runtime-mode cliFlags/runtime-origin cliFlags/seconds
// feature: cliFlags/share-evidence
test('managed runtime partitions require synchronized placement and one reviewed group budget',async t=>{
  const {state,cli}=await fixture(t);
  const runtime={origins:['https://shop.example'],modes:['assert'],maxDecisions:3,shareEvidence:true};
  const save=['register','--revision','8'.repeat(64),'--region','us-east-1','--workers','2','--seconds','600',
    '--output','group.json','--key','group-save','--runtime-mode','assert','--runtime-origin',runtime.origins[0],
    '--max-decisions','3','--share-evidence'];
  let sync=false;
  state.override=(req,res,send)=>{
    const body=state.calls.at(-1).body;
    if(req.url.endsWith('/tests'))return send(200,{...body,users:2,count:2,estimatedVuHours:1/3,
      placement:{...body.placement,syncStartSeconds:sync?30:undefined},
      browsers:['chrome'],proof:'c'.repeat(64),testId:'tst-0000000001'});
    return send(201,{status:'allocating',runId:'run-0000000001'});
  };
  await assert.rejects(cli(...save,'--apply'),/receipt/i);
  sync=true;
  const {test:review}=await cli(...save,'--apply');
  assert.equal(review.placement.syncStartSeconds,30);
  assert.deepEqual(review.runtime,runtime);
  const run=['run','group.json','--key','group-start'];
  const {confirm}=await cli(...run);
  await cli(...run,'--confirm',confirm,'--apply','--authorize-load');
  assert.equal(state.calls.at(-1).body.miniPerf.placement.count,2);
  assert.deepEqual(state.calls.at(-1).body.miniPerf.runtime,runtime);
});

// feature: mcpTools/cloud_status
test('read-only receipt lookup binds the actor destination, key and reviewed policy without a launch',async t=>{
  const setup=await fixture(t);
  const {root,origin,state,cli,human}=setup;
  const {managedJourneys}=await import('../dist/index.js');
  const scope={origin,account:'account-1',project:'proj-1',name:'e2e',tokenEnv:'MINIPERF_STATUS_TEST_TOKEN'};
  process.env[scope.tokenEnv]=token;
  t.after(()=>{delete process.env[scope.tokenEnv]});
  const sdk=managedJourneys(scope);
  const key='lookup-0001',runId='run-0000000001';
  const runtime={origins:['https://shop.example'],modes:['assert'],maxDecisions:2,shareEvidence:true};
  const fields={revision:'b'.repeat(64),name:'e2e',testId:'tst-0000000001',proof:'a'.repeat(64),users:1,runtime,
    placement:{region:'us-east-1',count:1,maxDurationMs:3600000,runnerSize:'s'}};
  const review={schemaVersion:'1.0.0',destination:{origin,account:scope.account,project:scope.project,name:scope.name},
    test:{...fields,browsers:['chrome'],count:1,estimatedVuHours:1}};
  await writeFile(join(root,'review.json'),JSON.stringify(review));
  const args=['status','review.json','--key',key];
  for(const option of [['--apply'],['--confirm','x'],['--authorize-load'],['--output','other']])
    await assert.rejects(cli(...args,...option));
  await assert.rejects(sdk.status({...review,destination:{...review.destination,project:'other'}},key),/destination/i);
  assert.equal(state.calls.length,0);
  let result={found:false};
  state.override=(_req,_res,send)=>send(200,result);
  assert.deepEqual(await sdk.status(review,key),{found:false,startsTest:false});
  assert.match(await human(...args),/not found.*pending/i);
  result={found:true,runId,status:'running'};
  assert.deepEqual(await sdk.status(review,key),{...result,startsTest:false});
  const {call,prompts}=await agent(t,setup,{write:false});
  const argsMcp={path:'review.json',key};
  const before=state.calls.length;
  for(const extra of [{path:'../review.json'},{origin:'https://other.invalid'},{authorized:true},{key:'invalid'}])
    await call('cloud_status',{...argsMcp,...extra},true);
  assert.equal(state.calls.length,before);
  assert.deepEqual((await call('cloud_status',argsMcp)).receipt,result);
  let capture='image_unavailable';
  state.override=(_req,res,send)=>{res.setHeader('X-MiniPerf-Capture-Status',capture);send(200,result);};
  assert.equal((await sdk.status(review,key)).miniPerfCaptureStatus,capture);
  assert.equal((await cli(...args)).miniPerfCaptureStatus,capture);
  assert.match(await human(...args),/Error body capture.*runner image/i);
  const old=await call('cloud_status',argsMcp);
  assert.deepEqual(old,{schemaVersion:'1.0.0',startsTest:false,receipt:result});
  for(capture of ['enabled','disabled','image_unavailable','unknown']){
    const modern=await call('cloud_status',{...argsMcp,schemaVersion:'1.1.0'});
    assert.deepEqual(modern,{schemaVersion:'1.1.0',startsTest:false,receipt:result,miniPerfCaptureStatus:capture});
  }
  capture='private-response';
  await assert.rejects(sdk.status(review,key),e=>/receipt/i.test(e.message)&&!e.message.includes(capture));
  await call('cloud_status',{...argsMcp,schemaVersion:'1.1.0'},true);
  state.override=(_req,_res,send)=>send(200,result);
  assert.deepEqual(await call('cloud_status',{...argsMcp,schemaVersion:'1.1.0'}),
    {schemaVersion:'1.1.0',startsTest:false,receipt:result});
  assert.equal(prompts.length,0);
  result={found:false};
  assert.deepEqual((await call('cloud_status',argsMcp)).receipt,result);
  result={found:true,runId,status:'running'};
  const observed=await cli(...args);
  assert.equal(observed.runId,runId);
  assert.equal(observed.startsTest,false);
  for(const invalid of [{found:true},{found:false,runId},{...result,private:'private-response'}]){
    result=invalid;
    await assert.rejects(sdk.status(review,key),e=>/receipt/i.test(e.message)&&!e.message.includes('private-response'));
  }
  for(const status of [403,404,409,503]){
    state.override=(_req,_res,send)=>send(status,{detail:'private-response'});
    await assert.rejects(sdk.status(review,key),e=>!e.message.includes('private-response'));
  }
  for(const call of state.calls){
    assert.equal(call.path,'/v1/projects/proj-1/miniperf/receipts');
    assert.equal(call.method,'POST');
    assert.equal(call.headers['idempotency-key'],key);
    assert.deepEqual(call.body,fields);
  }
});

// feature: mcpTools/cloud_cancel
// feature: cliFlags/allow-cloud-cancel
test('cancel rechecks the approved receipt and mode in CLI, SDK and opt-in MCP',async t=>{
  const setup=await fixture(t);
  const {root,origin,state,cli}=setup;
  const {managedJourneys}=await import('../dist/index.js');
  const scope={origin,account:'account-1',project:'proj-1',name:'e2e',tokenEnv:'MINIPERF_CANCEL_TEST_TOKEN'};
  process.env[scope.tokenEnv]=token;
  t.after(()=>delete process.env[scope.tokenEnv]);
  const sdk=managedJourneys(scope),key='cancel-0001',runId='run-0000000001';
  const review={schemaVersion:'1.0.0',destination:{origin,account:scope.account,project:scope.project,name:scope.name},
    test:{name:'e2e',revision:'a'.repeat(64),proof:'b'.repeat(64),testId:'tst-0000000001',users:1,
      browsers:[],count:1,estimatedVuHours:1,placement:{region:'us-east-1',count:1,maxDurationMs:3600000,runnerSize:'s'}}};
  await writeFile(join(root,'review.json'),JSON.stringify(review));
  let lookup={found:false},code=202,reply={runId,status:'stopping'};
  state.override=(req,_res,send)=>req.url.endsWith('/receipts')?send(200,lookup):send(code,reply);
  const args=['cancel','review.json','--key',key];
  const writes=()=>state.calls.filter(c=>!c.path.endsWith('/receipts'));
  await assert.rejects(cli(...args,'--apply'),/confirm/i);
  await assert.rejects(cli(...args,'--authorize-load'));
  await assert.rejects(sdk.previewCancel(review,key,'other'),/mode/i);
  assert.equal(state.calls.length,0);
  await assert.rejects(sdk.previewCancel(review,key),/not found/i);
  lookup={found:true,runId,status:'running'};
  const plan=await cli(...args);
  assert.equal(plan.runId,runId);
  assert.equal(plan.mode,'graceful');
  assert.equal(plan.startsTest,false);
  assert.equal(plan.confirm,(await sdk.previewCancel(review,key)).confirm);
  assert.notEqual(plan.confirm,sdk.preview(review,key).confirm);
  const approval={key,mode:'graceful',confirm:plan.confirm};
  for(const changed of [{mode:'kill'},{key:'cancel-0002'},{confirm:sdk.preview(review,key).confirm}])
    await assert.rejects(sdk.cancel(review,{...approval,...changed}),/confirm/i);
  lookup.runId='run-0000000002';
  await assert.rejects(sdk.cancel(review,approval),/confirm/i);
  lookup.runId=runId;
  assert.equal(writes().length,0);
  assert.equal((await cli(...args,'--apply','--confirm',plan.confirm)).status,'stopping');
  assert.equal(writes().length,1);
  assert.deepEqual(writes()[0].body,{mode:'graceful'});
  assert.equal(writes()[0].headers['idempotency-key'],undefined);
  assert.equal(writes()[0].path,'/v1/runs/'+runId+'/cancel');
  for(const bad of [200,403,503,202]){
    code=bad;
    reply=bad===202?{runId:'run-0000000002',status:'stopping'}:{detail:'private-response'};
    const n=writes().length;
    await assert.rejects(sdk.cancel(review,approval),e=>!e.message.includes('private-response'));
    assert.equal(writes().length,n+1);
  }
  reply={runId,status:'cancelled'};
  const plain=await agent(t,setup);
  assert.equal((await plain.client.listTools()).tools.some(tool=>tool.name==='cloud_cancel'),false);
  let accept=false;
  const operator=await agent(t,setup,{cancel:true,write:false,approve:msg=>{
    assert.match(msg,/kill/);assert.ok(msg.includes(runId));
    if(accept==='change')lookup.runId='run-0000000002';
    if(accept==='replace')return writeFile(join(root,'review.json'),JSON.stringify({...review,test:{...review.test,proof:'c'.repeat(64)}})).then(()=>true);
    return accept;
  }});
  const input={path:'review.json',key,mode:'kill'};
  const n=writes().length;
  await operator.call('cloud_cancel',input,true);
  accept='change';
  await operator.call('cloud_cancel',input,true);
  assert.equal(writes().length,n);
  lookup.runId=runId;
  accept='replace';
  await operator.call('cloud_cancel',input,true);
  assert.equal(writes().length,n);
  await writeFile(join(root,'review.json'),JSON.stringify(review));
  accept=true;
  assert.equal((await operator.call('cloud_cancel',input)).status,'cancelled');
  assert.equal(writes().length,n+1);
  assert.deepEqual(writes().at(-1).body,{mode:'kill'});
  assert.ok(writes().every(w=>w.method==='POST'&&w.path==='/v1/runs/'+runId+'/cancel'));
});

// feature: cliFlags/public-env
test('register and review exact public bindings, then use them for launch and receipt lookup',async t=>{
  const {root,origin,state,cli,human}=await fixture(t);
  const {managedJourneys}=await import('../dist/index.js');
  const scope={origin,account:'account-1',project:'proj-1',name:'e2e',tokenEnv:'MINIPERF_PUBLIC_ENV_TEST_TOKEN'};
  process.env[scope.tokenEnv]=token;
  t.after(()=>{delete process.env[scope.tokenEnv]});
  const sdk=managedJourneys(scope);
  const revision='8'.repeat(64), key='launch-public';
  const registration={key:'save-public',revision,region:'us-east-1',workers:1,seconds:3600};
  const save=['register','--revision',revision,'--region',registration.region,'--workers','1','--seconds','3600',
    '--output','review.json','--key',registration.key,'--public-env','public.json'];
  const publicEnv={VARIANT:'green',REGION:'eu'};
  await writeFile(join(root,'public.json'),JSON.stringify(publicEnv,null,2));
  assert.deepEqual(Object.keys((await cli(...save)).publicEnv),['REGION','VARIANT']);
  assert.match(await human(...save),/plaintext/i);
  await assert.rejects(cli(...save,'--runtime-origin','https://shop.example','--runtime-mode','act',
    '--max-decisions','2','--apply'),/share-evidence/i);
  assert.equal(state.calls.length,0);

  let returned;
  state.override=(req,_res,send)=>{
    if(req.url.endsWith('/tests'))return send(200,{...state.calls.at(-1).body,users:1,count:1,estimatedVuHours:1,
      browsers:['chrome'],proof:'c'.repeat(64),testId:'tst-0000000001',publicEnv:returned});
    if(req.url.endsWith('/receipts'))return send(200,{found:false});
    return send(201,{status:'allocating',runId:'run-0000000001'});
  };
  await assert.rejects(sdk.register({...registration,publicEnv}),/receipt/i);
  returned={...publicEnv,REGION:'other'};
  await assert.rejects(sdk.register({...registration,publicEnv}),/receipt/i);
  await assert.rejects(sdk.register(registration),/receipt/i);
  returned=publicEnv;
  await cli(...save,'--apply');
  assert.deepEqual(Object.keys(state.calls.at(-1).body.publicEnv),['REGION','VARIANT']);
  const review=JSON.parse(await readFile(join(root,'review.json'),'utf8'));
  assert.deepEqual(review.test.publicEnv,publicEnv);
  assert.deepEqual(Object.keys(review.test.publicEnv),['REGION','VARIANT']);
  const run=['run','review.json','--key',key];
  const summary=await human(...run);
  for(const item of ['plaintext','REGION','green']) assert.ok(summary.includes(item),item);
  const {confirm}=await cli(...run);
  const change=values=>({...review,test:{...review.test,publicEnv:values}});
  assert.equal(sdk.preview(change(publicEnv),key).confirm,confirm);
  const before=state.calls.length;
  for(const values of [undefined,{...publicEnv,REGION:'other'}])
    await assert.rejects(sdk.launch(change(values),{key,confirm,authorizeLoad:true}),/confirm/i);
  await assert.rejects(cli(...run,'--public-env','public.json'));
  assert.equal(state.calls.length,before);
  await cli(...run,'--apply','--confirm',confirm,'--authorize-load');
  assert.deepEqual(state.calls.at(-1).body.miniPerf.publicEnv,publicEnv);
  await sdk.status(review,key);
  assert.deepEqual(state.calls.at(-1).body.publicEnv,publicEnv);
});

test('reject invalid and oversized public bindings before sending or printing values',async t=>{
  const {root,origin,state,cli}=await fixture(t);
  const {managedJourneys}=await import('../dist/index.js');
  const scope={origin,account:'account-1',project:'proj-1',name:'e2e',tokenEnv:'MINIPERF_INVALID_ENV_TEST_TOKEN'};
  process.env[scope.tokenEnv]=token;
  t.after(()=>{delete process.env[scope.tokenEnv]});
  const sdk=managedJourneys(scope);
  const registration={key:'save-public',revision:'a'.repeat(64),region:'us-east-1',workers:1,seconds:60};
  for(const publicEnv of [null,{},[],{A:1},{A:''},{A:'\n'},{A:'\u0085'},{A:'a'.repeat(1025)},
    {A:'é'.repeat(1024),B:'é'.repeat(1024)},Object.fromEntries(Array.from({length:33},(_,i)=>['A'+i,'a'])),
    ...['1A','bad.key','BAD-KEY','A'.repeat(65),'constructor','__proto__','prototype'].map(k=>({[k]:secret}))])
    await assert.rejects(sdk.register({...registration,publicEnv}),e=>!e.message.includes(secret));
  const runtime={origins:['https://shop.example'],modes:['assert'],maxDecisions:2,shareEvidence:true};
  await assert.rejects(sdk.register({...registration,runtime,publicEnv:{REGION:''}}));
  await writeFile(join(root,'public.json'),JSON.stringify({constructor:secret}));
  await assert.rejects(cli('register','--revision',registration.revision,'--region',registration.region,'--workers','1',
    '--seconds','60','--key',registration.key,'--output','review.json','--public-env','public.json','--apply'),
    e=>/public-env/.test(e.stderr)&&!e.stderr.includes(secret)&&!e.stdout.includes(secret));
  assert.equal(state.calls.length,0);
});

for(const withTunnels of [false,true])
test('one approval binds public values and runtime AI through registration, replay and lookup'+(withTunnels?' with tunnels':''),async t=>{
  const {root,origin,state,cli,human}=await fixture(t);
  const {managedJourneys}=await import('../dist/index.js');
  const scope={origin,account:'account-1',project:'proj-1',name:'e2e',tokenEnv:'MINIPERF_COMBINED_TEST_TOKEN'};
  process.env[scope.tokenEnv]=token;
  t.after(()=>{delete process.env[scope.tokenEnv]});
  const sdk=managedJourneys(scope);
  const key='launch-combined',revision='a'.repeat(64);
  const publicEnv={SITE:'https://shop.example',REGION:'eu'};
  const runtime={origins:[publicEnv.SITE],modes:['assert'],maxDecisions:2,shareEvidence:true};
  const tunnelRefs=withTunnels?{
    shop:{id:'tun-0000000001',origin:publicEnv.SITE},
    api:{id:'tun-0000000002',origin:'https://api.example'}
  }:undefined;
  const registration={key:'save-combined',revision,region:'us-east-1',workers:1,seconds:3600,runtime,publicEnv,tunnelRefs};
  const save=['register','--revision',revision,'--region',registration.region,'--workers','1','--seconds','3600',
    '--output','review.json','--key',registration.key,'--public-env','public.json','--runtime-origin',publicEnv.SITE,
    '--runtime-mode','assert','--max-decisions','2','--share-evidence'];
  await writeFile(join(root,'public.json'),JSON.stringify(publicEnv));
  if(tunnelRefs){
    await writeFile(join(root,'tunnels.json'),JSON.stringify(tunnelRefs));
    save.push('--tunnel-refs','tunnels.json');
    await assert.rejects(sdk.register({...registration,runtime:{...runtime,shareEvidence:false}}));
    await assert.rejects(sdk.register({...registration,runtime:{...runtime,origins:[]}}));
  }
  const check=fields=>{
    assert.deepEqual(fields.tunnelRefs,tunnelRefs);
    assert.deepEqual(fields.runtime,runtime);
    assert.deepEqual(fields.publicEnv,publicEnv);
  };
  check(await cli(...save));
  assert.equal(state.calls.length,0);
  const receipt={status:'allocating',runId:'run-0000000001'};
  let override={},first;
  state.override=(req,res,send)=>{
    if(req.url.endsWith('/tests'))return send(200,{...state.calls.at(-1).body,users:1,count:1,estimatedVuHours:1,
      browsers:['chrome'],proof:'c'.repeat(64),testId:'tst-0000000001',...override});
    if(req.url.endsWith('/receipts'))return send(200,{found:true,...receipt});
    if(first){
      res.setHeader('idempotent-replayed','true');
      return send(200,receipt);
    }
    first=state.calls.at(-1);
    return send(201,receipt);
  };
  const changed=[{runtime:undefined},{runtime:{...runtime,maxDecisions:3}},
    {publicEnv:undefined},{publicEnv:{...publicEnv,REGION:'us'}}];
  if(tunnelRefs)changed.push({tunnelRefs:undefined},
    {tunnelRefs:{...tunnelRefs,api:{...tunnelRefs.api,origin:'https://other.example'}}},
    {runtime:{...runtime,origins:[publicEnv.SITE,tunnelRefs.api.origin]}});
  // HTTP-only runtime approvals get an empty browser list. A browser action
  // can never run on an HTTP-only assignment.
  override={browsers:[]};
  const httpReview=await sdk.register(registration);
  assert.deepEqual(httpReview.test.browsers,[]);
  assert.deepEqual(httpReview.test.runtime,runtime);
  await assert.rejects(sdk.register({...registration,runtime:{...runtime,modes:['act']}}),/receipt/i);
  for(override of [...changed,{browsers:['unknown']}]){
    await assert.rejects(sdk.register(registration),/receipt/i);
  }
  override={};
  const review=await sdk.register(registration);
  check(review.test);
  check(state.calls.at(-1).body);
  assert.deepEqual((await cli(...save,'--apply')).test,review.test);
  const run=['run','review.json','--key',key];
  const {confirm}=sdk.preview(review,key);
  const summary=await human(...run);
  if(tunnelRefs){
    assert.ok(summary.includes(tunnelRefs.api.origin));
    assert.equal(summary.split('\n').find(line=>line.startsWith('Share redacted')), 'Share redacted browser evidence or masked HTTP responses for '+publicEnv.SITE);
  }
  for(const item of ['plaintext','REGION','eu','evidence',publicEnv.SITE,'2 decisions',confirm])assert.ok(summary.includes(item),item);
  const approval={key,confirm,authorizeLoad:true};
  const before=state.calls.length;
  for(const patch of changed){
    await assert.rejects(sdk.launch({...review,test:{...review.test,...patch}},approval),/confirm/i);
  }
  assert.equal(state.calls.length,before);
  assert.equal((await cli(...run,'--apply','--confirm',confirm,'--authorize-load')).startsTest,true);
  check(first.body.miniPerf);
  assert.deepEqual(await sdk.launch(review,approval),{...receipt,replayed:true,startsTest:false});
  assert.deepEqual(state.calls.at(-1).body,first.body);
  assert.deepEqual(await sdk.status(review,key),{...receipt,found:true,startsTest:false});
  check(state.calls.at(-1).body);
  for(const call of state.calls.slice(before))assert.equal(call.headers['idempotency-key'],key);
});

// feature: cliFlags/authorize-load cliFlags/confirm cliFlags/secret-refs
test('cloud secret references bind IDs to registration, approval and receipt without resolving credentials',async t=>{
  const {root,origin,state,cli,human}=await fixture(t);
  const {managedJourneys}=await import('../dist/index.js');
  const scope={origin,account:'account-1',project:'proj-1',name:'e2e',tokenEnv:'MINIPERF_SECRET_TEST_TOKEN'};
  process.env[scope.tokenEnv]=token;
  t.after(()=>{delete process.env[scope.tokenEnv]});
  const sdk=managedJourneys(scope);
  const secretRefs={PASS:'sec-0123456789',API:'sec-abcdef1234'};
  const key='launch-secrets',revision='a'.repeat(64),publicEnv={SITE:'https://shop.example'};
  const runtime={origins:[publicEnv.SITE],modes:['assert'],maxDecisions:2,shareEvidence:true};
  const registration={key:'save-secrets',revision,region:'us-east-1',workers:1,seconds:3600,publicEnv};
  const save=['register','--revision',revision,'--region',registration.region,'--workers','1','--seconds','3600',
    '--output','review.json','--key',registration.key,'--secret-refs','refs.json','--public-env','public.json'];
  await writeFile(join(root,'public.json'),JSON.stringify(publicEnv));
  await writeFile(join(root,'refs.json'),JSON.stringify({PASS:secret}));
  await assert.rejects(cli(...save,'--apply'),e=>/secret-refs/.test(e.stderr)&&!e.stderr.includes(secret)&&!e.stdout.includes(secret));
  for(const refs of [null,{},[],{PASS:secret},{PASS:1},{PASS:'sec-abcdef123'},{PASS:'sec-ABCDEF1234'},
    {PASS:'sec-01234567890'},Object.fromEntries(Array.from({length:33},(_,i)=>['A'+i,secretRefs.API])),
    ...['1A','bad.key','BAD-KEY','A'.repeat(65),'constructor','__proto__','prototype'].map(k=>({[k]:secretRefs.API}))])
    await assert.rejects(sdk.register({...registration,secretRefs:refs}),e=>!e.message.includes(secret));
  await writeFile(join(root,'refs.json'),JSON.stringify(secretRefs));
  await assert.rejects(sdk.register({...registration,secretRefs,runtime}),/runtime AI/);
  await assert.rejects(cli(...save,'--runtime-origin',publicEnv.SITE,'--runtime-mode','assert','--max-decisions','2',
    '--share-evidence','--apply'),/runtime AI/);
  assert.deepEqual(Object.keys((await cli(...save)).secretRefs),['API','PASS']);
  assert.equal(state.calls.length,0);

  let returned;
  state.override=(req,_res,send)=>{
    if(req.url.endsWith('/tests'))return send(200,{...state.calls.at(-1).body,users:1,count:1,estimatedVuHours:1,
      browsers:['chrome'],proof:'c'.repeat(64),testId:'tst-0000000001',secretRefs:returned});
    if(req.url.endsWith('/receipts'))return send(200,{found:false});
    return send(201,{status:'allocating',runId:'run-0000000001'});
  };
  const changed={...secretRefs,PASS:'sec-1111111111'};
  for(returned of [undefined,changed,{PASS:secret}]){
    await assert.rejects(sdk.register({...registration,secretRefs}),e=>/receipt/i.test(e.message)&&!e.message.includes(secret));
  }
  returned=secretRefs;
  await assert.rejects(sdk.register(registration),/receipt/i);
  await cli(...save,'--apply');
  assert.deepEqual(state.calls.at(-1).body.secretRefs,secretRefs);
  const raw=await readFile(join(root,'review.json'),'utf8');
  assert.ok(!raw.includes(secret));
  const review=JSON.parse(raw);
  assert.deepEqual(review.test.secretRefs,secretRefs);
  const run=['run','review.json','--key',key];
  const summary=await human(...run);
  for(const item of ['secret references','PASS',secretRefs.PASS,'API',secretRefs.API])assert.ok(summary.includes(item),item);
  const {confirm}=await cli(...run);
  const change=refs=>({...review,test:{...review.test,secretRefs:refs}});
  assert.equal(sdk.preview(change(secretRefs),key).confirm,confirm);
  const before=state.calls.length;
  assert.throws(()=>sdk.preview({...review,test:{...review.test,runtime}},key),/review/i);
  for(const refs of [undefined,changed])
    await assert.rejects(sdk.launch(change(refs),{key,confirm,authorizeLoad:true}),/confirm/i);
  await assert.rejects(cli(...run,'--secret-refs','refs.json'));
  assert.equal(state.calls.length,before);
  await cli(...run,'--apply','--confirm',confirm,'--authorize-load');
  assert.deepEqual(state.calls.at(-1).body.miniPerf.secretRefs,secretRefs);
  assert.deepEqual(state.calls.at(-1).body.miniPerf.publicEnv,publicEnv);
  await sdk.status(review,key);
  assert.deepEqual(state.calls.at(-1).body.secretRefs,secretRefs);
  assert.ok(state.calls.every(call=>!JSON.stringify(call.body).includes(secret)));
});

// feature: cliFlags/tunnel-refs
test('managed tunnels bind exact aliases, IDs and HTTPS origins through launch and receipt lookup',async t=>{
  const {root,origin,state,cli,human}=await fixture(t);
  const {managedJourneys}=await import('../dist/index.js');
  const scope={origin,account:'account-1',project:'proj-1',name:'e2e',tokenEnv:'MINIPERF_TUNNEL_TEST_TOKEN'};
  process.env[scope.tokenEnv]=token;
  t.after(()=>{delete process.env[scope.tokenEnv]});
  const sdk=managedJourneys(scope);
  const key='launch-tunnels',revision='a'.repeat(64),publicEnv={REGION:'eu'},secretRefs={PASS:'sec-1122334455'};
  const registration={key:'save-tunnels',revision,region:'us-east-1',workers:1,seconds:3600,publicEnv,secretRefs};
  const cart={id:'tun-0123456789',origin:'https://cart.example:8443'};
  const tunnelRefs={'web-cart':cart,API:{origin:'https://api.example',id:'tun-abcdef1234'}};
  const runtime={origins:[cart.origin],modes:['assert'],maxDecisions:2,shareEvidence:true};
  const save=['register','--revision',revision,'--region',registration.region,'--workers','1','--seconds','3600',
    '--output','review.json','--key',registration.key,'--tunnel-refs','tunnels.json'];
  const write=refs=>writeFile(join(root,'tunnels.json'),JSON.stringify(refs));
  await write({cart:{...cart,origin:'https://'+secret+'@cart.example'}});
  await assert.rejects(cli(...save,'--apply'),e=>/tunnel-refs/.test(e.stderr)&&!e.stderr.includes(secret)&&!e.stdout.includes(secret));
  const many=(n,ref)=>Object.fromEntries(Array.from({length:n},(_,i)=>['A'+i,ref]));
  const long='https://'+'a'.repeat(2040);
  let accessed=false;
  for(const refs of [null,{},[],many(33,cart),many(4,{...cart,origin:long}),
    {get cart(){accessed=true;return cart;}},{cart:{...cart,extra:true}},{cart:{origin:cart.origin}},
    ...['1A','bad.key','A'.repeat(64),'constructor','__proto__','prototype'].map(k=>({[k]:cart})),
    ...[secret,'tun-abcdef123','tun-ABCDEF1234','tun-01234567890'].map(id=>({cart:{...cart,id}})),
    ...['http://cart.example',cart.origin+'/',cart.origin+'/path',long+'a'].map(origin=>({cart:{...cart,origin}}))])
    await assert.rejects(sdk.register({...registration,tunnelRefs:refs}),e=>!e.message.includes(secret));
  assert.equal(accessed,false);
  await write(tunnelRefs);
  await assert.rejects(sdk.register({...registration,tunnelRefs,runtime}),/runtime AI/);
  await assert.rejects(cli(...save,'--runtime-mode','assert','--max-decisions','2','--share-evidence','--apply'),/runtime-origin/);
  await assert.rejects(cli(...save,'--runtime-origin',cart.origin,'--runtime-mode','assert','--max-decisions','2','--apply'),/share-evidence/);
  await assert.rejects(cli(...save,'--runtime-origin',cart.origin,'--runtime-mode','assert','--max-decisions','2',
    '--share-evidence','--secret-refs','refs.json','--apply'),/runtime AI/);
  assert.deepEqual(Object.keys((await cli(...save)).tunnelRefs),['API','web-cart']);
  assert.equal(state.calls.length,0);

  let returned;
  state.override=(req,_res,send)=>{
    if(req.url.endsWith('/tests'))return send(200,{...state.calls.at(-1).body,users:1,count:1,estimatedVuHours:1,
      browsers:['chrome'],proof:'c'.repeat(64),testId:'tst-0000000001',tunnelRefs:returned});
    if(req.url.endsWith('/receipts'))return send(200,{found:false});
    return send(201,{status:'allocating',runId:'run-0000000001'});
  };
  const altered=[undefined,{...tunnelRefs,'web-cart':{...cart,id:'tun-1111111111'}},
    {...tunnelRefs,'web-cart':{...cart,origin:'https://other.example'}},{web:cart,API:tunnelRefs.API}];
  for(returned of altered)await assert.rejects(sdk.register({...registration,tunnelRefs}),/receipt/i);
  returned=tunnelRefs;
  await assert.rejects(sdk.register(registration),/receipt/i);
  await writeFile(join(root,'public.json'),JSON.stringify(publicEnv));
  await writeFile(join(root,'refs.json'),JSON.stringify(secretRefs));
  await cli(...save,'--secret-refs','refs.json','--public-env','public.json','--apply');
  assert.deepEqual(state.calls.at(-1).body.tunnelRefs,tunnelRefs);
  const review=JSON.parse(await readFile(join(root,'review.json'),'utf8'));
  assert.deepEqual(review.test.tunnelRefs,tunnelRefs);
  const run=['run','review.json','--key',key];
  const summary=await human(...run);
  for(const item of ['Cloud tunnels','web-cart',cart.id,cart.origin])assert.ok(summary.includes(item),item);
  const {confirm}=await cli(...run);
  const change=refs=>({...review,test:{...review.test,tunnelRefs:refs}});
  assert.equal(sdk.preview(change(tunnelRefs),key).confirm,confirm);
  const before=state.calls.length;
  assert.throws(()=>sdk.preview({...review,test:{...review.test,runtime}},key),/review/i);
  for(const refs of altered)
    await assert.rejects(sdk.launch(change(refs),{key,confirm,authorizeLoad:true}),/confirm/i);
  await assert.rejects(cli(...run,'--tunnel-refs','tunnels.json'));
  assert.equal(state.calls.length,before);
  await cli(...run,'--apply','--confirm',confirm,'--authorize-load');
  const launched=state.calls.at(-1).body.miniPerf;
  await sdk.status(review,key);
  for(const fields of [launched,state.calls.at(-1).body]){
    assert.deepEqual(fields.tunnelRefs,tunnelRefs);
    assert.deepEqual(fields.secretRefs,secretRefs);
    assert.deepEqual(fields.publicEnv,publicEnv);
  }
});

// feature: cliFlags/project-revision
test('frozen run pins the full project for CLI and agent uploads after a workspace edit',async t=>{
  const setup=await fixture(t);
  const {root,cli,state,push}=setup;
  const file=join(root,'miniperf.yaml');
  const source='version: 1\nscenarios:\n  cart:\n    steps:\n      - use: ./shop.yaml\n';
  await writeFile(file,source);
  await writeFile(join(root,'shop.yaml'),"steps:\n  - assert: '1 == 1'\n");
  await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'compile','miniperf.yaml'],{cwd:root,timeout:15000});
  const revision=await push();
  const previous=structuredClone(state.source);
  const {runJourney}=await import('../dist/index.js');
  const sdk={signal:AbortSignal.timeout(15000),directory:join(root,'sdk'),projectRevision:revision,frozen:true};
  assert.equal((await runJourney(file,sdk)).completed,1);
  assert.equal(await readFile(join(root,'sdk','project.revision'),'utf8'),revision);
  const run=(...options)=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'run','miniperf.yaml',
    '--project-revision',revision,'--output','results','--json',...options],{cwd:root,timeout:15000});
  await assert.rejects(run(),/frozen/i);
  await writeFile(join(root,'shop.yaml'),"steps:\n  - assert: '1 == 2'\n");
  await assert.rejects(run('--frozen'),/revision mismatch/i);
  await assert.rejects(stat(join(root,'results')),{code:'ENOENT'});
  await writeFile(join(root,'shop.yaml'),"steps:\n  - assert: '1 == 1'\n");
  assert.equal(JSON.parse((await run('--frozen')).stdout).completed,1);
  await assert.rejects(run('--frozen'),/new results directory/i);
  const {digest}=await cli('upload-results','results');
  const {call,preview,apply}=await agent(t,setup);
  const pending=await preview('upload-results','results');
  await writeFile(file,source+'# workspace edit\n');
  const next=await cli('push');
  await cli('push','--apply','--revision',next.revision,'--base',revision,'--base-sequence','1');
  await assert.rejects(cli('upload-results','results'),/--at /);
  await assert.rejects(cli('upload-results','results','--apply','--revision',next.revision,'--digest',digest),/--at /);
  await apply(pending,true);
  await call('cloud_preview',{action:'upload-results',path:'results'},true);
  assert.equal(state.reports.size,0);
  state.override=(req,res,send)=>req.method==='GET'&&req.url===route+'?revision='+revision?
    send(200,previous):send(409,{});
  const historic=await preview('upload-results','results',{at:revision});
  assert.equal(historic.revision,revision);
  assert.equal(historic.digest,digest);
  await writeFile(join(root,'results','project.revision'),'invalid');
  await assert.rejects(cli('upload-results','results'),/invalid project revision/i);
});

test('cloud register, review, launch and receipt bind ordered weighted AWS regions',async t=>{
  const {root,origin,state,cli,human}=await fixture(t);
  const {managedJourneys}=await import('../dist/index.js');
  const scope={origin,account:'account-1',project:'proj-1',name:'e2e',tokenEnv:'MINIPERF_REGIONS_TOKEN'};
  process.env[scope.tokenEnv]=token;
  t.after(()=>{delete process.env[scope.tokenEnv];});
  const sdk=managedJourneys(scope);
  const revision='2'.repeat(64),proof='a'.repeat(64),key='launch-001',testId='tst-0000000001';
  const regions=[{region:'us-east-1',count:2,weight:0.5},{region:'eu-west-1',count:1,weight:0.25}];
  const placement={region:'us-east-1',count:3,runnerSize:'s',maxDurationMs:600000,syncStartSeconds:30,regions};
  const source={name:'e2e',revision,placement};
  const saved={...source,proof,testId,users:11,count:3,estimatedVuHours:11/6,browsers:[]};
  const save=['register','--revision',revision,'--seconds','600','--key','save-001','--output','review.json'];
  const flag=['--regions',JSON.stringify(regions)];
  const run=['run','review.json','--key',key];
  let response=saved;
  state.override=(req,res,send)=>{
    if(req.url.endsWith('/tests')||req.url.endsWith('/review'))return send(200,response);
    if(req.url.endsWith('/receipts'))return send(200,{found:false});
    if(req.url==='/v1/runs')return send(201,{status:'allocating',runId:'run-0000000001'});
    send(400,{});
  };
  const draft=await cli(...save,...flag);
  assert.deepEqual(draft.placement,placement);
  assert.equal(draft.startsTest,false);
  await writeFile(join(root,'regions.json'),JSON.stringify(regions,null,2)+'\n');
  assert.deepEqual(await cli(...save,'--regions','@regions.json'),draft);
  assert.match(await human(...save,'-regions',flag[1]),/us-east-1.*0\.5[\s\S]*eu-west-1.*0\.25/);
  assert.equal(state.calls.length,0);
  const registration={key:'save-001',revision,region:'us-east-1',workers:3,seconds:600,regions};
  for(const changed of [undefined,[...regions].reverse(),[regions[0],{...regions[1],weight:1}]]){
    response={...saved,placement:{...placement,regions:changed}};
    await assert.rejects(sdk.register(registration),/receipt/);
  }
  response=saved;
  const applied=await cli(...save,'--regions','@regions.json','--apply');
  assert.deepEqual(applied.test,saved);
  assert.deepEqual(state.calls.at(-1).body,source);
  const review=JSON.parse(await readFile(join(root,'review.json'),'utf8'));
  assert.deepEqual(await sdk.review(testId),review);
  assert.deepEqual(await sdk.register(registration),review);
  const before=state.calls.length;
  const {confirm}=await cli(...run);
  assert.equal(sdk.preview(review,key).confirm,confirm);
  assert.match(await human(...run),/us-east-1.*0\.5[\s\S]*eu-west-1.*0\.25/);
  for(const patch of [
    {regions:undefined},
    {regions:[regions[0],{...regions[1],weight:1}]},
    {regions:[{...regions[0],count:1},{...regions[1],count:2}]},
    {region:regions[1].region,regions:[...regions].reverse()},
  ]) {
    const changed={...review,test:{...saved,placement:{...placement,...patch}}};
    await assert.rejects(sdk.launch(changed,{confirm,key,authorizeLoad:true}),/confirm/);
  }
  assert.equal(state.calls.length,before);
  await cli(...run,'--apply','--authorize-load','--confirm',confirm);
  assert.deepEqual(state.calls.at(-1).body,{testId,engineKind:'miniperf',
    miniPerf:{projectId:'proj-1',...source,users:11,proof,authorized:true}});
  await sdk.status(review,key);
  assert.deepEqual(state.calls.at(-1).body,{testId,...source,users:11,proof});
});

test('rejects invalid AWS groups and incompatible registration settings offline',async t=>{
  const {root,origin,state,target}=await fixture(t);
  const {managedJourneys}=await import('../dist/index.js');
  const {cloudCommand}=await import('../dist/journey/cloud.js');
  const previous=process.env.CLOUD_TOKEN;
  process.env.CLOUD_TOKEN=token;
  t.after(()=>{if(previous===undefined)delete process.env.CLOUD_TOKEN;else process.env.CLOUD_TOKEN=previous;});
  const sdk=managedJourneys({origin,account:'account-1',project:'proj-1',name:'e2e',tokenEnv:'CLOUD_TOKEN'});
  const first={region:'us-east-1',weight:0.25,count:2},last={region:'eu-west-1',weight:1,count:1};
  const input={revision:'b'.repeat(64),region:first.region,workers:3,seconds:30,key:'save-001',regions:[first,last]};
  const save=['register','--origin',origin,...target,'--revision',input.revision,'--key',input.key,'--seconds','30','--output','review.json'];
  const register=(...extra)=>cloudCommand([...save,...extra]);
  for(const value of [null,{},[],[first],[first,first],[first,{...last,extra:'private-response'}],
    ...['us-central1','eastus','US-EAST-1','eu-west-0','eu-west-1 '].map(region=>[first,{...last,region}]),
    ...[null,0,-1,'1',1000001].map(weight=>[first,{...last,weight}]),
    ...[0,0.5,9999].map(count=>[first,{...last,count}])]){
    await assert.rejects(register('--regions',JSON.stringify(value)),/regions/i);
    await assert.rejects(sdk.register({...input,regions:value}),/registration/i);
  }
  const raw=JSON.stringify(input.regions);
  await assert.rejects(register('--regions',raw.replace('"weight":1','"weight":2,"weight":1')),/regions/i);
  const path=join(root,'private-placement.json');
  const rejectFile=file=>assert.rejects(register('--regions','@'+file,'--apply'),error=>{
    assert.match(error.message,/--regions/);
    assert.doesNotMatch(error.message,/private-placement|private-response|\.cloud-|us-east-1/);
    return true;
  });
  for(const file of ['',root,path])await rejectFile(file);
  for(const data of [
    raw.padEnd(65537),Buffer.concat([Buffer.from(raw),Buffer.from([0xff])]),
    raw.replace('"weight":1','"we\\u0069ght":2,"weight":1'),
    JSON.stringify([first,first]),JSON.stringify([first,{...last,extra:'private-response'}]),
  ]){
    await writeFile(path,data);
    await rejectFile(path);
  }
  await writeFile(path,raw);
  await symlink(path,path+'.link');
  await rejectFile(path+'.link');
  await symlink(root,join(root,'alias'),'dir');
  await rejectFile(join(root,'alias','private-placement.json'));
  await assert.rejects(register('--regions','@'+path,'--regions',raw,'--apply'),/duplicate/);
  for(const flags of [['--region',first.region],['--workers','3'],['--regions',raw],['--secret-refs','missing.json'],
    ['--public-env','missing.json'],['--runtime-mode','act'],['--tunnel-refs','missing.json']])
    await assert.rejects(register('--regions',raw,...flags));
  for(const patch of [{region:last.region},{workers:4},{publicEnv:{NAME:'value'}},{secretRefs:{NAME:'sec-0000000001'}}])
    await assert.rejects(sdk.register({...input,...patch}),/registration/i);
  assert.equal(state.calls.length,0);
});

test('06-states: an expired account names the token check and sends no write', async t => {
  const {state,cli}=await fixture(t);
  const {revision}=await cli('push');
  state.calls.length=0;
  state.override=(req,res,send)=>send(401,{detail:'private-response'});
  await assert.rejects(cli('push','--apply','--base','new','--revision',revision),
    e=>/Access denied\. Check the token, account and project permissions\./.test(e.stderr) && !e.stderr.includes('private-response'));
  assert.equal(state.calls.filter(call=>call.method!=='GET').length,0);
});

test('06-states PTY: an expired account names the token check on a terminal', {skip:process.platform === 'win32'}, async t => {
  const {root,state,origin,target,cli}=await fixture(t);
  const {revision}=await cli('push');
  state.calls.length=0;
  state.override=(req,res,send)=>send(401,{detail:'private-response'});
  const spawn='import os,pty,sys; sys.exit(os.waitstatus_to_exitcode(pty.spawn(sys.argv[1:])))';
  await assert.rejects(promisify(execFile)('python3',['-c',spawn,process.execPath,resolve('dist/cli.js'),'cloud','push','--apply',
    '--base','new','--revision',revision,'--origin',origin,...target],{cwd:root,env:{...process.env,CLOUD_TOKEN:token,PASS:secret},timeout:15000}),
    e=>/Access denied\. Check the token, account and project permissions\./.test(e.stdout) && !e.stdout.includes('private-response'));
  assert.equal(state.calls.filter(call=>call.method!=='GET').length,0);
});

test('a rejected conflicting edit is resolved by pulling, merging and pushing on the current head',async t=>{
  const {root,state,cli,push,source}=await fixture(t);
  const first=await push();
  await cli('pull','--output','theirs','--revision',first,'--apply');
  await writeFile(join(root,'theirs/miniperf.yaml'),source+'# theirs\n');
  const theirs=await cli('push','theirs/miniperf.yaml');
  await cli('push','theirs/miniperf.yaml','--apply','--revision',theirs.revision,'--base',first);
  await writeFile(join(root,'miniperf.yaml'),source+'# mine\n');
  const mine=await cli('push');
  await assert.rejects(cli('push','--apply','--revision',mine.revision,'--base',first),/conflict/i);
  assert.equal(state.source.revision,theirs.revision);
  await cli('pull','--output','head','--revision',theirs.revision,'--apply');
  assert.equal(await readFile(join(root,'head/miniperf.yaml'),'utf8'),source+'# theirs\n');
  await writeFile(join(root,'head/miniperf.yaml'),source+'# theirs\n# mine\n');
  const merged=await cli('push','head/miniperf.yaml');
  await cli('push','head/miniperf.yaml','--apply','--revision',merged.revision,'--base',theirs.revision);
  assert.equal(state.source.revision,merged.revision);
  assert.equal(state.version,3);
  assert.equal(Buffer.from(state.source.payload.files['miniperf.yaml'],'base64').toString(),source+'# theirs\n# mine\n');
});

test('a Git project round-trips through two workspaces with nested tools, a missing secret and conflicting edits',async t=>{
  const {root:first,state,target,origin,cli}=await fixture(t);
  const second=await mkdtemp(resolve('.cloud-b-'));
  const hits=[];
  const app=createServer((req,res)=>{hits.push(req.url);res.end('ok');});
  t.after(async()=>{app.closeAllConnections();app.close();await rm(second,{recursive:true,force:true});});
  app.listen(0,'127.0.0.1');
  await once(app,'listening');
  const git=async(cwd,...args)=>(await promisify(execFile)('git',['-c','user.name=t','-c','user.email=t@example.invalid','-c','core.autocrlf=false',...args],{cwd})).stdout;
  const env={...process.env,CLOUD_TOKEN:token,MINIPERF_HOME:join(second,'home'),XDG_CONFIG_HOME:join(second,'config')};
  delete env.PASS;
  const node=(cwd,...args)=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),...args],{cwd,env,timeout:15000});
  const other=async(...args)=>JSON.parse((await node(second,'cloud',...args,'--json','--origin',origin,...target)).stdout);
  const files={
    'miniperf.yaml':'tools: {helper: ./tools/helper.mjs}\nscenarios:\n  cart:\n    steps:\n      - use: ./shop.yaml\n      - call: helper.sign\n',
    'shop.yaml':'steps:\n  - request: { url: "http://127.0.0.1:'+app.address().port+'/cart", headers: { X-Auth: "${secret.PASS}" } }\n',
    'tools/helper.mjs':'import {value} from "./lib/value.mjs"; export const sign=()=>value;\n',
    'tools/lib/value.mjs':'export const value="one";\n',
  };
  await mkdir(join(first,'tools/lib'),{recursive:true});
  for(const [name,text] of Object.entries(files)) await writeFile(join(first,name),text);
  await git(first,'init','-q');
  await git(first,'add',...Object.keys(files));
  await git(first,'commit','-qm','project');
  const base=(await cli('push')).revision;
  await cli('push','--apply','--revision',base,'--base','new');
  assert.deepEqual(Object.keys(state.source.payload.files).sort(),Object.keys(files).sort());

  // Workspace B has no PASS: nested files arrive byte for byte and the missing name is reported.
  await other('pull','--output','project','--revision',base,'--apply');
  const project=join(second,'project');
  for(const [name,text] of Object.entries(files)) assert.equal(await readFile(join(project,name),'utf8'),text);
  await git(project,'init','-q');
  await git(project,'add','.');
  await git(project,'commit','-qm','pulled');
  assert.deepEqual((await other('push','project/miniperf.yaml')).missingLocalBindings.secret,['PASS']);
  await assert.rejects(node(second,'run','project/miniperf.yaml','--json'),error=>{
    assert.match(error.stdout+error.stderr,/Missing secret PASS\. Run: miniperf secret set PASS/);
    return true;
  });
  assert.deepEqual(hits,[]);

  // Both sides edit. B publishes a nested tool change first, so A's push is a conflict.
  await writeFile(join(project,'tools/lib/value.mjs'),'export const value="two";\n');
  const theirs=(await other('push','project/miniperf.yaml')).revision;
  await other('push','project/miniperf.yaml','--apply','--revision',theirs,'--base',base);
  await writeFile(join(first,'shop.yaml'),files['shop.yaml']+'# mine\n');
  const mine=(await cli('push')).revision;
  await assert.rejects(cli('push','--apply','--revision',mine,'--base',base),/conflict/i);
  assert.equal(state.source.revision,theirs);

  // A takes the head's tool into its Git tree, keeps its own edit and pushes on the head.
  await cli('pull','--output','head','--revision',theirs,'--apply');
  await writeFile(join(first,'tools/lib/value.mjs'),await readFile(join(first,'head/tools/lib/value.mjs')));
  assert.equal((await git(first,'diff','--name-only')).trim(),'shop.yaml\ntools/lib/value.mjs');
  const merged=(await cli('push')).revision;
  await cli('push','--apply','--revision',merged,'--base',theirs);
  await other('pull','--output','final','--revision',merged,'--apply');
  assert.equal(await readFile(join(second,'final/tools/lib/value.mjs'),'utf8'),'export const value="two";\n');
  assert.equal(await readFile(join(second,'final/shop.yaml'),'utf8'),files['shop.yaml']+'# mine\n');
  assert.equal(state.version,3);
  assert.deepEqual(hits,[]);
});

test('push and pull keep every project dependency: flows, page map, data, tools, uploads, lock and failure criteria',async t=>{
  const {root,state,cli}=await fixture(t);
  const {parseProject}=await import('../dist/journey/project.js');
  const {coordinationDigest}=await import('../dist/journey/dependencies.js');
  const files={
    'miniperf.yaml':[
      'version: 1',
      'datasets: {readers: {file: data/readers.csv}}',
      'tools: {helper: ./tools/helper.mjs}',
      'pages: {library: ./pages/library.yaml}',
      'directives: [{file: notes/style.md}]',
      'execution: [{scenario: shop, concurrency: 3, iterations: 2}]',
      'monitors: {graphite: [{label: app, address: "http://127.0.0.1:1", metrics: [lag], interval: 1s}], criteria: [{source: app, metric: lag, above: 5, policy: stop}]}',
      'scenarios:',
      '  shop:',
      '    ai: {mode: compiled}',
      '    steps:',
      '      - use: ./flows/visit.yaml',
      '      - call: helper.sign',
      '      - upload: {by: id, value: receipt, file: data/receipt.txt}',
      '      - ai: {action: act, instruction: Click Reserve, compiled: [{click: library.reserve}]}',''].join('\n'),
    'miniperf.lock.yaml':'version: 1\n',
    'flows/visit.yaml':'steps:\n  - use: ./inner.yaml\n',
    'flows/inner.yaml':'steps:\n  - go: http://127.0.0.1:1/\n',
    'tools/helper.mjs':'import {value} from "./lib/value.mjs"; export const sign=()=>value;\n',
    'tools/lib/value.mjs':'export const value="one";\n',
    'data/readers.csv':'name\nAda\n',
    'data/receipt.txt':'receipt\n',
    'pages/library.yaml':'elements:\n  reserve: {role: button, name: Reserve}\n',
    'notes/style.md':'Use the primary button.\n',
  };
  for(const dir of ['flows','tools/lib','data','pages','notes']) await mkdir(join(root,dir),{recursive:true});
  for(const [name,text] of Object.entries(files)) await writeFile(join(root,name),text);
  const revision=(await cli('push')).revision;
  await cli('push','--apply','--revision',revision,'--base','new');
  assert.deepEqual(Object.keys(state.source.payload.files).sort(),Object.keys(files).sort());

  await cli('pull','--output','copy','--revision',revision,'--apply');
  for(const [name,text] of Object.entries(files)) assert.equal(await readFile(join(root,'copy',name),'utf8'),text,name);
  const resolved=async dir=>{
    const file=join(dir,'miniperf.yaml');
    return coordinationDigest(parseProject(await readFile(file,'utf8'),file));
  };
  assert.equal(await resolved(join(root,'copy')),await resolved(root));
  assert.equal((await cli('diff','copy/miniperf.yaml')).revision,revision);
});

test('a project moves to another workspace revision by revision, rebinding by name and leaving the source untouched',async t=>{
  const {root,state,cli,invoke,origin,push,source}=await fixture(t);
  const first=await push();
  await cli('pull','--output','history-1','--revision',first,'--apply');
  await writeFile(join(root,'miniperf.yaml'),source+'# second\n');
  const second=(await cli('push')).revision;
  await cli('push','--apply','--revision',second,'--base',first);
  await cli('pull','--output','history-2','--revision',second,'--apply');
  const origin1=structuredClone(state.source);

  // proj-2 belongs to the other workspace. It starts empty and keeps its own head.
  let moved=null;
  state.override=(req,res,send)=>{
    if(req.url!=='/v1/projects/proj-2/miniperf/e2e')return send(403,{});
    if(req.method==='GET')return moved?send(200,moved):send(404,{});
    const {base,payload}=state.calls.at(-1).body;
    if(base!==(moved?.revision??null))return send(409,{});
    const receipt={revision:payload.revision,digest:payload.revision,sequence:(moved?.sequence??0)+1};
    moved={...receipt,payload};
    send(200,receipt);
  };
  const there=['--origin',origin,'--account','account-1','--project','proj-2','--name','e2e','--token-env','CLOUD_TOKEN'];
  let base='new';
  for(const [dir,revision] of [['history-1',first],['history-2',second]]) {
    const preview=await invoke('push',dir+'/miniperf.yaml',...there);
    assert.equal(preview.revision,revision);
    assert.deepEqual(preview.bindings.secret,['PASS']);
    await invoke('push',dir+'/miniperf.yaml','--apply','--revision',revision,'--base',base,...there);
    base=revision;
  }
  assert.equal(moved.revision,second);
  assert.equal(moved.sequence,2);
  assert.deepEqual(moved.payload,origin1.payload);
  assert.deepEqual(state.source,origin1);
  assert.doesNotMatch(JSON.stringify(state.calls),/not-for-the-cloud/);
});

// Bug: a reviewed decision grant and control tree were refused by both managed clients.
// Fix: bind the complete review, but send only the requested runtime policy back.
const controlReview={
  testId:'tst-0123456789',name:'e2e',revision:'a'.repeat(64),proof:'b'.repeat(64),
  users:2,count:2,estimatedVuHours:1/3,browsers:[],
  placement:{region:'us-east-1',count:2,runnerSize:'s',maxDurationMs:600000,syncStartSeconds:30},
  decisionGrant:{origins:['https://shop.example'],modes:['assert','decide'],maxDecisions:6,shareEvidence:true},
  syncStartRequired:true,
  controls:{controlVersion:1,capability:'aiControlV1',target:'http',driver:'k6',controlSha256:'c'.repeat(64),demand:4,
    nodes:[{scenario:'order',control:{controlVersion:1,id:'ready',path:'steps[1]',question:'Is the order ready?',
      evidence:'http',kind:'waitFor',children:[],maxAttempts:2,timeoutMs:4000,intervalMs:500,
      refresh:{method:'GET',url:'https://shop.example/status'}}}]}
};

test('decision reviews round trip through CLI registration, SDK recovery, launch, status and MCP',async t=>{
  const setup=await fixture(t);
  const {root,origin,state,cli,human}=setup;
  const {managedJourneys}=await import('../dist/index.js');
  const {validate}=await import('../dist/schemas/index.js');
  const scope={origin,account:'account-1',project:'proj-1',name:'e2e',tokenEnv:'MINIPERF_DECISION_TEST_TOKEN'};
  process.env[scope.tokenEnv]=token;
  t.after(()=>{delete process.env[scope.tokenEnv]});
  const sdk=managedJourneys(scope);
  const {testId,revision,decisionGrant,controls}=controlReview;
  const key='decision-start',path='review.json',run=['run',path,'--key',key];
  state.override=(req,res,send)=>send(200,controlReview);
  assert.deepEqual((await cli('register','--revision',revision,'--region','us-east-1','--workers','2','--seconds','600',
    '--output',path,'--key','decision-save','--runtime-mode','assert','--runtime-mode','decide',
    '--runtime-origin',decisionGrant.origins[0],'--max-decisions','6','--share-evidence','--apply')).test,controlReview);
  assert.deepEqual(state.calls.at(-1).body.runtime,decisionGrant);
  const review=JSON.parse(await readFile(join(root,path),'utf8'));
  assert.equal(review.schemaVersion,'1.1.0');
  assert.deepEqual(validate('cloud-review-file','1.1.0',review),[]);
  assert.deepEqual(await sdk.review(testId),review);
  const {confirm}=sdk.preview(review,key);
  assert.equal((await cli(...run)).confirm,confirm);
  const summary=await human(...run);
  for(const entry of [confirm,'decide','k6','http','4','Synchronized start','waitFor','Is the order ready?',controls.controlSha256])
    assert.ok(summary.includes(entry),entry);
  const approval={key,confirm,authorizeLoad:true};
  for(const mutate of [r=>r.controls.nodes[0].control.question='New question?',r=>r.controls.driver='locust',
    r=>r.controls.controlSha256='f'.repeat(64),r=>r.decisionGrant.maxDecisions++,r=>r.controls.demand++]){
    const changed=structuredClone(review);
    mutate(changed.test);
    await assert.rejects(sdk.launch(changed,approval),/confirm/i);
  }
  assert.equal(state.calls.length,2);
  const {call,prompts}=await agent(t,setup,{write:false,launch:confirm});
  await call('cloud_review',{testId,schemaVersion:'1.3.0'},true);
  const meta=await call('cloud_review',{testId,schemaVersion:'1.4.0'});
  assert.deepEqual(meta.decisionGrant,{originCount:1,modes:['assert','decide'],maxDecisions:6,shareEvidence:true});
  assert.deepEqual(meta.controls,{controlVersion:1,target:'http',driver:'k6',count:1,demand:4});
  assert.equal(meta.syncStartRequired,true);
  assert.doesNotMatch(JSON.stringify(meta),/shop.example|order ready|cccccccc|bbbbbbbb/);
  const receipt={status:'allocating',runId:'run-0000000001'};
  state.override=(req,res,send)=>req.method==='GET'?send(200,controlReview):send(201,receipt);
  await call('cloud_run',{path,key,apply:true});
  assert.match(prompts[0],/decide/);
  assert.match(prompts[0],/k6/);
  assert.doesNotMatch(prompts[0],/shop.example|order ready/);
  const {name,placement,users,proof}=controlReview;
  const fields={name,revision,placement,users,proof,runtime:decisionGrant};
  assert.deepEqual(state.calls.at(-1).body,{testId,engineKind:'miniperf',miniPerf:{...fields,projectId:scope.project,authorized:true}});
  state.override=(req,res,send)=>send(200,{found:true,...receipt});
  assert.equal((await sdk.status(review,key)).found,true);
  assert.deepEqual(state.calls.at(-1).body,{testId,...fields});
});

// Bug: editing a saved decision review before preview could approve different behavior from the registered test.
// Fix: compare every approved field with a fresh registration review before submitting the run.
test('decision launches verify the current reviewed controls and grant on every attempt',async t=>{
  const {state,origin}=await fixture(t);
  const {managedJourneys}=await import('../dist/index.js');
  const destination={origin,account:'account-1',project:'proj-1',name:'e2e'};
  const tokenEnv='MINIPERF_CURRENT_REVIEW_TOKEN';
  process.env[tokenEnv]=token;
  t.after(()=>{delete process.env[tokenEnv]});
  const sdk=managedJourneys({...destination,tokenEnv});
  const saved={schemaVersion:'1.1.0',destination,test:controlReview};
  const key='decision-start';
  const reviewPath='/v1/projects/proj-1/miniperf/tests/'+controlReview.testId+'/review';
  let registered=controlReview;
  state.override=(req,res,send)=>req.url===reviewPath?send(200,registered):
    send(201,{status:'allocating',runId:'run-0000000001'});
  const launch=review=>sdk.launch(review,{key,confirm:sdk.preview(review,key).confirm,authorizeLoad:true});
  for(const mutate of [
    r=>r.controls.nodes[0].control.question='New question?',
    r=>r.controls.nodes[0].control.refresh.url='https://shop.example/other',
    r=>r.controls.driver='locust',r=>r.controls.demand++,r=>r.controls.controlSha256='f'.repeat(64),
    r=>r.decisionGrant.origins.push('https://other.example'),r=>r.decisionGrant.maxDecisions++,
    r=>r.proof='d'.repeat(64)
  ]){
    const changed=structuredClone(saved);
    mutate(changed.test);
    await assert.rejects(launch(changed),/registration review/i,String(mutate));
    assert.deepEqual(state.calls.splice(0).map(c=>[c.method,c.path]),[['GET',reviewPath]]);
  }

  assert.equal((await launch(saved)).startsTest,true);
  assert.deepEqual(state.calls.splice(0).map(c=>[c.method,c.path]),[['GET',reviewPath],['POST','/v1/runs']]);
  registered={...registered,proof:'e'.repeat(64)};
  await assert.rejects(launch(saved),/registration review/i);
  registered={...registered,unexpected:true};
  await assert.rejects(launch(saved),/review response/i);
  assert.deepEqual(state.calls.map(c=>[c.method,c.path]),[['GET',reviewPath],['GET',reviewPath]]);
});

test('decision reviews reject incomplete, incompatible or over-budget controls and substituted grants',async t=>{
  const {state,origin}=await fixture(t);
  const {managedJourneys}=await import('../dist/index.js');
  const destination={origin,account:'account-1',project:'proj-1',name:'e2e'};
  const tokenEnv='MINIPERF_BAD_DECISION_TEST_TOKEN';
  process.env[tokenEnv]=token;
  t.after(()=>{delete process.env[tokenEnv]});
  const sdk=managedJourneys({...destination,tokenEnv});
  const {testId,decisionGrant,revision}=controlReview;
  for(const mutate of [
    r=>delete r.decisionGrant,r=>delete r.controls,r=>delete r.syncStartRequired,r=>r.syncStartRequired=false,
    r=>r.runtime=decisionGrant,r=>r.decisionGrant.modes=['assert'],r=>r.decisionGrant.modes=['act','decide'],
    r=>r.controls.nodes.push(r.controls.nodes[0]),r=>r.controls.demand=7,r=>r.controls.driver='selenium',
    r=>r.controls.nodes[0].control.refresh.url='https://elsewhere.example/status',r=>r.controls.nodes[0].control.refresh.method='POST',
    r=>r.controls.nodes[0].control.additional='secret',r=>r.controls.nodes[0].control.children=['then'],
    r=>r.controls.nodes[0].control.maxAttempts=5,r=>r.controls.nodes[0].control.evidence='page',r=>r.publicEnv={X:'1'},
    r=>r.secretRefs={PASS:'sec-0000000000'},r=>r.browsers=['chrome'],r=>r.controls.controlSha256='short'
  ]){
    const changed=structuredClone(controlReview);
    mutate(changed);
    state.override=(req,res,send)=>send(200,changed);
    await assert.rejects(sdk.review(testId),/review/i,String(mutate));
    assert.throws(()=>sdk.preview({schemaVersion:'1.1.0',destination,test:changed},'decision-start'),/review/i,String(mutate));
  }
  assert.throws(()=>sdk.preview({schemaVersion:'1.0.0',destination,test:controlReview},'decision-start'),/review/i);
  state.override=(req,res,send)=>send(200,controlReview);
  await assert.rejects(sdk.register({revision,region:'us-east-1',workers:2,seconds:600,key:'control-save',
    runtime:{...decisionGrant,maxDecisions:5}}),/receipt/i);
});
