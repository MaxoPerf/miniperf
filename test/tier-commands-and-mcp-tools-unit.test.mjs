// tier: unit
// The real MCP server and workspace files in this process. The network is a function and approval is a flag.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {ElicitRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {LocalRunSessions} from '../dist/assistant/local-run.js';
import {compileJourney,managedJourneys,packJourney,previewJourneyBundle,writeCapture} from '../dist/index.js';
import {LdjsonWriter} from '../dist/ldjson.js';
import {createMcpServer} from '../dist/mcp.js';
import {debugSchemas} from '../dist/schemas/mcp-debug.js';
import {Client} from './mcp-client.mjs';

const origin='http://127.0.0.1:9',model='http://127.0.0.1:10',zero='0'.repeat(64);
const posix={skip:!['linux','darwin'].includes(process.platform)};

async function connect(t,files={},options={allowWrites:true}){
  const dir=await mkdtemp(join(tmpdir(),'miniperf-tool-unit-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const write=(name,value)=>writeFile(join(dir,name),typeof value==='string'?value:JSON.stringify(value));
  for(const [name,value] of Object.entries(files))await write(name,value);
  const server=await createMcpServer({workspace:dir,...options});
  const client=new Client({name:'unit',version:'1'},{capabilities:{elicitation:{form:{}}}});
  const box={dir,write,client,prompts:[],approve:true};
  client.setRequestHandler(ElicitRequestSchema,async({params})=>{
    box.prompts.push(params.message);
    return box.approve?{action:'accept',content:{confirm:true}}:{action:'decline'};
  });
  const [a,b]=InMemoryTransport.createLinkedPair();
  await server.connect(a);await client.connect(b);
  t.after(async()=>{await client.close();await server.close();});
  box.ok=async(name,args)=>{
    const reply=await client.callTool({name,arguments:args});
    assert.ok(!reply.isError,JSON.stringify(reply.content));
    return JSON.parse(reply.content[0].text);
  };
  /** `schema` is a refusal by the input schema, before the tool runs. */
  box.refused=async(name,args,reason='schema')=>{
    const reply=await client.callTool({name,arguments:args});
    assert.equal(reply.isError,true,JSON.stringify(reply.content));
    assert.match(reply.content[0].text,reason==='schema'?/Input validation error/:reason);
  };
  box.declined=async(name,args)=>{
    box.approve=false;
    const asked=box.prompts.length;
    try{await box.refused(name,args,/approv|declined|confirm|cancelled/i);}finally{box.approve=true;}
    assert.equal(box.prompts.length,asked+1);
    return box.prompts.at(-1);
  };
  return box;
}
const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}});
const english={scenarios:{main:{steps:[{id:'pick',ai:'Pick an option'}]}}};
const compile=(file,css)=>compileJourney(file,{signal:AbortSignal.timeout(10000),compileProvider:{compile:async()=>[{click:{css}}]}});

// feature: mcpTools/project_create mcpTools/project_preview mcpTools/project_apply mcpTools/project_manifest mcpTools/project_tools
test('project tools create, change and describe one file',async t=>{
  const s=await connect(t);
  const content=JSON.stringify({version:1,tools:{shop:{module:'./shop.mjs',functions:{buy:{parameters:['sku']}}}},scenarios:{main:{steps:[{call:'shop.buy',with:{sku:'a'}}]}}});
  await s.write('shop.mjs','');
  await s.refused('project_create',{path:'a.yaml'});
  await s.refused('project_create',{path:'a.txt',content},/ya?ml/i);
  assert.equal((await s.ok('project_create',{path:'a.yaml',content})).created,true);
  const changed=content.replace('"a"','"b"');
  const {baseDigest,previewId,valid}=await s.ok('project_preview',{path:'a.yaml',content:changed});
  assert.equal(valid,true);
  assert.equal((await s.ok('project_preview',{path:'a.yaml',content:'version: 1'})).valid,false);
  const apply={path:'a.yaml',content:changed,baseDigest,previewId,confirmed:true};
  await s.refused('project_apply',{...apply,confirmed:false},/explicit confirmation/);
  assert.equal(await readFile(join(s.dir,'a.yaml'),'utf8'),content);
  assert.equal((await s.ok('project_apply',apply)).applied,true);
  assert.equal(await readFile(join(s.dir,'a.yaml'),'utf8'),changed);
  const manifest=await s.ok('project_manifest',{path:'a.yaml'});
  assert.deepEqual([manifest.revision,manifest.fileCount],[previewJourneyBundle(join(s.dir,'a.yaml')).revision,2]);
  await s.refused('project_manifest',{path:'b.yaml'},/\S/);
  assert.equal((await s.ok('project_tools',{path:'a.yaml'})).tools[0].methods[0].name,'shop.buy');
  await s.refused('project_tools',{path:''});
});

// feature: mcpTools/flow_compare mcpTools/flow_pin mcpTools/flow_resolve mcpTools/flow_suggest mcpTools/flow_rewrite
test('flow tools bind each edit to the reviewed revision',async t=>{
  const s=await connect(t,{'a.yaml':'scenarios: {main: {steps: [{use: ./shared.yml, id: buy}]}}','shared.yml':'steps: [{id: submit, ai: "Click #a"}]',
    'b.yaml':'scenarios: {main: {steps: [{ai: "Click #a"}, {ai: "Click #b"}]}}'});
  await mkdir(join(s.dir,'flows'));
  await s.write('flows/pay.yaml','steps: [{ai: "Click #a"}, {ai: "Click #b"}]');
  const a={path:'a.yaml',scenario:'main'},b={path:'b.yaml',scenario:'main'};
  await s.refused('flow_compare',{path:'a.yaml'});
  const review=await s.ok('flow_compare',a);
  assert.deepEqual([review.added,review.changed,review.removed],[['shared.yml'],[],[]]);
  await s.refused('flow_pin',{...a,revision:'short'});
  await s.refused('flow_pin',{...a,revision:zero},/\S/);
  assert.equal((await s.ok('flow_pin',{...a,revision:review.revision})).snapshot,review.snapshot);
  const {scenarios:[main]}=await s.ok('flow_resolve',a);
  assert.deepEqual([main.flowSnapshot,main.resolution[0].id],[review.snapshot,'buy.submit']);
  await s.refused('flow_resolve',{path:'a.yaml',scenario:'other'},/\S/);
  const {suggestions:[suggestion]}=await s.ok('flow_suggest',b);
  assert.equal(suggestion.flow,'pay');
  await s.refused('flow_suggest',{...b,detach:'x'.repeat(201)});
  await s.refused('flow_rewrite',{...b,revision:zero},/\S/);
  await s.ok('flow_rewrite',{...b,revision:suggestion.revision});
  assert.match(await readFile(join(s.dir,'b.yaml'),'utf8'),/"?use"?: ?"?pay/);
});

// feature: mcpTools/compilation_compare mcpTools/compilation_activate mcpTools/journey_compile mcpTools/project_freeze_preview mcpTools/project_freeze
test('compilation tools compare, activate and freeze a saved lock',async t=>{
  const s=await connect(t,{'a.yaml':english});
  const file=join(s.dir,'a.yaml'),lock=join(s.dir,'a.lock.yaml');
  await s.refused('journey_compile',{path:'a.yaml',frozen:true},/\S/);
  await compile(file,'#one');
  const saved=await readFile(lock,'utf8');
  await packJourney(file,join(s.dir,'saved.json'),previewJourneyBundle(file).revision);
  await rm(lock);await compile(file,'#two');
  const args={path:'a.yaml',bundle:'saved.json'};
  await s.refused('compilation_compare',{...args,bundle:'saved.yaml'});
  const review=await s.ok('compilation_compare',args);
  assert.equal(review.changedSteps,1);
  await s.refused('compilation_activate',{...args,revision:review.revision});
  assert.equal((await s.ok('compilation_activate',{...args,revision:review.revision,backup:'old.json'})).applied,true);
  assert.equal(await readFile(lock,'utf8'),saved);
  assert.equal((await s.ok('journey_compile',{path:'a.yaml',frozen:true})).frozen,true);
  await s.refused('project_freeze_preview',{path:'a.json'});
  const freeze=await s.ok('project_freeze_preview',{path:'a.yaml'});
  assert.deepEqual([freeze.instructions,freeze.actions],[1,1]);
  await s.refused('project_freeze',{path:'a.yaml',output:'release',revision:zero},/\S/);
  await s.ok('project_freeze',{path:'a.yaml',output:'release',revision:freeze.revision});
  assert.equal(previewJourneyBundle(join(s.dir,'release',freeze.entry)).revision,freeze.frozenRevision);
});

// feature: mcpTools/project_compile
test('project_compile asks the configured model only after approval of the current revision',posix,async t=>{
  let calls=0;
  t.mock.method(globalThis,'fetch',async url=>{
    calls++;
    assert.equal(String(url),model+'/v1/chat/completions');
    return json({choices:[{message:{content:JSON.stringify({steps:[{click:{css:'#buy'}}],left:[]})},finish_reason:'stop'}]});
  });
  const s=await connect(t,{'a.yaml':english},{allowWrites:true,allowLocalRun:origin,httpAi:{origin:model,model:'fixture'}});
  const {revision}=await s.ok('project_manifest',{path:'a.yaml'});
  await s.refused('project_compile',{path:'a.yaml',revision:zero},/\S/);
  assert.match(await s.declined('project_compile',{path:'a.yaml',revision}),/write its lock/);
  assert.deepEqual([calls,existsSync(join(s.dir,'a.lock.yaml'))],[0,false]);
  assert.equal((await s.ok('project_compile',{path:'a.yaml',revision})).revision,revision);
  assert.match(await readFile(join(s.dir,'a.lock.yaml'),'utf8'),/#buy/);
});

// feature: mcpTools/project_inspect mcpTools/inspect_policy mcpTools/inspect_heal
test('inspection tools read a load bundle, step policies and heal events',async t=>{
  const s=await connect(t,{'load.yaml':{execution:[{executor:'k6',scenario:'cart',concurrency:5,iterations:2}],scenarios:{cart:{script:'cart.js'}}},'cart.js':'',
    'policy.yaml':{scenarios:{shop:{steps:[{ai:{instruction:'Click Buy',ai_fallback:false,heal:{max_attempts:2,confidence:0.95}}},{ai:{instruction:'Is it paid?',mode:'runtime',action:'assert'}}]}}},
    'run.ai.ldjson':JSON.stringify({stepId:'pay',scenario:'shop',iteration:2,heal:{axis:'ai',attempt:1,confidence:0.8}})+'\n{"stepId":"other"}\n'});
  await packJourney(join(s.dir,'load.yaml'),join(s.dir,'load.json'),previewJourneyBundle(join(s.dir,'load.yaml')).revision);
  const plan=await s.ok('project_inspect',{path:'load.json',workerGroups:[{count:1,weight:4},{count:1,weight:1}]});
  assert.deepEqual(plan.workers.map(w=>w.users),[4,1]);
  await s.refused('project_inspect',{path:'load.json',workers:0});
  await s.refused('project_inspect',{path:'load.json',workers:1,workerGroups:[{count:1,weight:1}]},/either workers or workerGroups/);
  const rows=await s.ok('inspect_policy',{project:'policy.yaml'});
  assert.deepEqual(rows.map(row=>row.aiFallback),[false,rows[1].aiFallback]);
  assert.equal(rows[0].heal.maxAttempts,2);
  assert.equal(rows[1].heal,'forbidden');
  await s.refused('inspect_policy',{project:'../policy.yaml'},/outside workspace/);
  assert.deepEqual(await s.ok('inspect_heal',{runId:'.'}),[{stepId:'pay',scenario:'shop',iteration:2,axis:'ai',attempt:1,confidence:0.8}]);
  await s.refused('inspect_heal',{runId:'../'},/outside workspace/);
});

// feature: mcpTools/evidence_list mcpTools/evidence_detail
test('evidence tools select one exchange and keep bodies behind their permission',async t=>{
  const side={headers:{},body_text:'token: hidden',body_truncated:false,body_bytes:13,body_encoding:'utf-8',body_content_type:'text/plain',body_availability:'captured'};
  const item={schema_version:1,scenario_id:'s',scenario_ref:'ref',executor:'jmeter',label_id:'id',sample_label:'checkout',role:'first',role_index:0,
    timestamp:1000,duration_ms:10,response_code:'503',response_message:'fail',error_key:'e',capture_source:'jmeter',
    request:{...side,method:'GET',url:'http://example.test'},response:{...side,status:503}};
  const files={'e.json':[item,{...item,sample_kind:'request',step_label:'Pay'}]},args={path:'e.json',scenarioId:'s'};
  const s=await connect(t,files);
  assert.equal((await s.ok('evidence_list',args)).total,2);
  const pay={...args,sampleKind:'request',stepLabel:'Pay'};
  const {items}=await s.ok('evidence_list',pay);
  assert.deepEqual(items.map(row=>row.index),[1]);
  await s.refused('evidence_list',{path:'e.json'});
  assert.deepEqual((await s.ok('evidence_detail',{...pay,index:1})).item,items[0]);
  await s.refused('evidence_detail',{...pay,index:-1});
  await s.refused('evidence_detail',{...pay,index:1,includeBody:true},/\S/);
  const open=await connect(t,files,{allowEvidenceDetails:true});
  assert.match((await open.ok('evidence_detail',{...pay,index:1,includeBody:true})).item.response.snippet,/REDACTED/);
});

// feature: mcpTools/results_explain mcpTools/results_import_preview mcpTools/results_export_preview mcpTools/monitor_replay
test('result tools count saved samples, captures and monitor observations',async t=>{
  const scope={source:'queue',metric:'lag'};
  const capture=outcome=>({timestamp:1760000000000,sampleKind:'transaction',label:'checkout',outcome,elapsedMs:10});
  const s=await connect(t,{'capture.ndjson':writeCapture([capture('passed'),capture('failed_assertion')]),
    'monitor.json':{version:1,endMs:2000,services:[{module:'monitoring',criteria:[{...scope,above:'1s'}]}],
      events:[{service:0,sample:{...scope,ts:1,value:1001,unit:'milliseconds'}}]}});
  for(const [name,outcomes] of [['run',['passed','passed','failed_error_code']],['clean',['passed','passed']]]){
    await mkdir(join(s.dir,name));
    const writer=await LdjsonWriter.create({directory:join(s.dir,name),flushIntervalMs:0});
    for(const outcome of outcomes)
      await writer.add({timestampMs:1000,scenarioId:'s',scenarioRef:'s',executor:'journey',label:'COMBINED',sampleKind:'transaction',outcome,elapsedMs:50});
    await writer.finalize();
  }
  assert.equal((await s.ok('results_explain',{path:'run/maxoperf-kpis.ldjson'})).summary.count,3);
  assert.equal((await s.ok('results_explain',{path:'run/maxoperf-kpis.ldjson',filter:{outcome:'passed'}})).summary.count,2);
  await s.refused('results_explain',{path:'run/maxoperf-kpis.ldjson',filter:{outcome:'good'}});
  await s.refused('results_explain',{path:'x.ai.ldjson',filter:{outcome:'passed'}},/do not apply/);
  const {transaction}=await s.ok('results_export_preview',{path:'clean'});
  assert.deepEqual([transaction.count,transaction.passed],[2,2]);
  await s.refused('results_export_preview',{path:'run'},/Cannot prepare a report/);
  const summary=await s.ok('results_import_preview',{path:'capture.ndjson',format:'miniperf-capture'});
  assert.deepEqual([summary.events,summary.outcomes],[2,{passed:1,failed_assertion:1}]);
  await s.refused('results_import_preview',{path:'capture.ndjson'});
  const replay=await s.ok('monitor_replay',{path:'monitor.json'});
  assert.deepEqual([replay.exitCode,replay.observations,replay.failed],[3,1,1]);
  await s.refused('monitor_replay',{path:'monitor.json',live:true});
});

// feature: mcpTools/free_runtime_allowance
test('free_runtime_allowance returns the reply of its fixed origin and hides a failure',async t=>{
  const allowance={remaining:30,code:'available',freeRemaining:8,resetAt:new Date(Date.now()+86400000).toISOString()};
  let reply=()=>json(allowance);
  const peer=t.mock.method(globalThis,'fetch',async()=>reply());
  const s=await connect(t,{},{allowFreeCheck:'https://free.example'});
  await s.refused('free_runtime_allowance',{schemaVersion:'1.0.0',origin:'https://other.example'});
  assert.equal(peer.mock.callCount(),0);
  const result=await s.ok('free_runtime_allowance',{schemaVersion:'1.0.0'});
  assert.deepEqual([result.startsTest,result.remaining,result.freeRemaining],[false,30,8]);
  assert.equal(new URL(peer.mock.calls[0].arguments[0]).origin,'https://free.example');
  reply=()=>json({secret:'private-detail'},503);
  await s.refused('free_runtime_allowance',{schemaVersion:'1.0.0'},/^(?!.*private-detail).*unavailable/);
});

const cloudOptions=allowCloudRun=>({allowWrites:true,allowCloudCancel:true,...(allowCloudRun&&{allowCloudRun}),
  cloud:{origin:'https://cloud.example',account:'account-1',project:'proj-1',name:'e2e','token-env':'MINIPERF_UNIT_CLOUD'}});
function cloudToken(t){
  process.env.MINIPERF_UNIT_CLOUD='token';
  t.after(()=>{delete process.env.MINIPERF_UNIT_CLOUD;});
}
const testId='tst-0123456789',version={schemaVersion:'1.0.0'};
const saved={testId,name:'e2e',revision:'a'.repeat(64),proof:'b'.repeat(64),users:2,count:1,estimatedVuHours:1,browsers:['chrome'],
  placement:{region:'us-east-1',count:1,maxDurationMs:1800000,runnerSize:'s'}};

// feature: mcpTools/cloud_preview mcpTools/cloud_apply mcpTools/cloud_sources mcpTools/cloud_review mcpTools/cloud_compile mcpTools/cloud_compile_status
test('cloud source tools build one request per approved action',async t=>{
  cloudToken(t);
  const calls=[];
  let respond;
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    calls.push([init.method,new URL(url).pathname.replace('/v1/projects/proj-1/miniperf',''),init.body&&JSON.parse(init.body)]);
    return respond(calls.at(-1));
  });
  const s=await connect(t,{'a.yaml':'scenarios: {main: {steps: [{assert: true}]}}'},cloudOptions());
  const call=(name,args)=>s.ok(name,{...version,...args}),no=(name,args,why)=>s.refused(name,{...version,...args},why);
  respond=([method,,body])=>method==='GET'?json({},404):json({revision:body.payload.revision,digest:body.payload.revision,sequence:1});
  await no('cloud_preview',{action:'delete',path:'a.yaml'});
  const {revision}=previewJourneyBundle(join(s.dir,'a.yaml'));
  const review=await call('cloud_preview',{action:'push',path:'a.yaml'});
  assert.deepEqual([review.base,review.revision,review.fileCount],['new',revision,1]);
  await no('cloud_apply',{previewId:'11111111-1111-4111-8111-111111111111'},/\S/);
  const {previewId}=await call('cloud_preview',{action:'push',path:'a.yaml'});
  const applied=await call('cloud_apply',{previewId});
  assert.deepEqual([applied.revision,applied.sequence],[revision,1]);
  assert.deepEqual([calls.at(-1)[0],calls.at(-1)[1],calls.at(-1)[2].base],['PUT','/e2e',null]);

  const row={name:'e2e',revision,sequence:2,createdAt:'2026-12-13T10:00:00.000Z'};
  respond=()=>json({sources:[row,{...row,name:'other'}]});
  assert.deepEqual((await call('cloud_sources',{})).sources,[row]);
  await no('cloud_sources',{name:'other'});

  respond=()=>json(saved);
  const test=await call('cloud_review',{testId});
  assert.deepEqual([test.users,test.placement.region,'proof' in test],[2,'us-east-1',false]);
  await no('cloud_review',{testId:'x'});

  const selection={testId,revision,output:'copy',maxCalls:7,key:'review-0001'};
  respond=()=>json({state:'ready',name:'copy',revision:'b'.repeat(64)});
  const sent=calls.length;
  assert.equal((await call('cloud_compile',selection)).state,'preview');
  await no('cloud_compile',{...selection,maxCalls:101});
  await s.declined('cloud_compile',{...version,...selection,apply:true});
  assert.equal(calls.length,sent);
  assert.equal((await call('cloud_compile',{...selection,apply:true})).state,'ready');
  assert.equal(calls.at(-1)[2].authorizeGeneration,true);
  assert.equal((await call('cloud_compile_status',selection)).revision,'b'.repeat(64));
  assert.equal('authorizeGeneration' in calls.at(-1)[2],false);
  await no('cloud_compile_status',{...selection,key:''});
});

// feature: mcpTools/cloud_run mcpTools/cloud_status mcpTools/cloud_cancel
test('cloud run tools bind the launch digest, the key and the saved receipt',async t=>{
  cloudToken(t);
  const review={...version,destination:{origin:'https://cloud.example',account:'account-1',project:'proj-1',name:'e2e'},test:saved};
  const key='launch-0001',runId='run-0000000001',args={...version,path:'review.json',key};
  const {confirm}=managedJourneys({...review.destination,tokenEnv:'MINIPERF_UNIT_CLOUD'}).preview(review,key);
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    const {pathname}=new URL(url);
    calls.push([pathname,init.headers['Idempotency-Key']??init.headers['idempotency-key']]);
    if(pathname.endsWith('/receipts'))return json({found:true,runId,status:'running'});
    return pathname.endsWith('/cancel')?json({runId,status:'stopping'},202):json({runId,status:'allocating'},201);
  });
  const other=await connect(t,{'review.json':review},cloudOptions(zero));
  await other.refused('cloud_run',{...args,apply:true},/\S/);
  const s=await connect(t,{'review.json':review},cloudOptions(confirm));
  await s.refused('cloud_run',args);
  await s.declined('cloud_run',{...args,apply:true});
  assert.deepEqual(calls,[]);
  const run=await s.ok('cloud_run',{...args,apply:true});
  assert.deepEqual([run.startsTest,run.runId,calls[0]],[true,runId,['/v1/runs',key]]);
  assert.deepEqual((await s.ok('cloud_status',args)).receipt,{found:true,runId,status:'running'});
  await s.refused('cloud_status',{...args,key:'x'});
  await s.refused('cloud_cancel',{...args,mode:'pause'});
  await s.declined('cloud_cancel',{...args,mode:'kill'});
  assert.equal(calls.some(([path])=>path.endsWith('/cancel')),false);
  assert.equal((await s.ok('cloud_cancel',{...args,mode:'kill'})).status,'stopping');
  assert.equal(calls.at(-1)[0],'/v1/runs/'+runId+'/cancel');
});

// feature: mcpTools/run_review mcpTools/run_start mcpTools/run_status mcpTools/run_control mcpTools/run_cancel
test('run tools accept one review, the current actor revision and the approved limit',posix,async t=>{
  const s=await connect(t,{'a.yaml':{scenarios:{smoke:{steps:[{request:{url:origin+'/api'}}]}},
    execution:[{scenario:'smoke',concurrency:2,initialConcurrency:1,duration:'8s',arrivalRate:4}]}},{allowLocalRun:origin});
  // Stands in for the running journey: one actor whose revision grows with each command.
  const actor={actorId:'cohort',registrationId:'r1',scenarioId:'smoke',revision:0,target:1};
  const commands=[];
  t.mock.method(LocalRunSessions.prototype,'start',async function(path){
    const plan=await this.review(path);
    const ids={runId:'11111111-1111-4111-8111-111111111111',sessionId:'22222222-2222-4222-8222-222222222222',runnerId:'local'};
    const registry={async refreshRevisions(){},async refreshSnapshots(){},targets:()=>[{...ids,...actor,
      capabilities:[{kind:'concurrency'},{kind:'stop'}],observed:{target:actor.target,active:actor.target,admitted:actor.target,draining:0}}],
    async command(_id,command){
      commands.push([command.kind,command.target??command.mode]);
      actor.revision=command.revision;actor.target=command.target??actor.target;
      return {correlationId:command.correlationId,revision:command.revision,status:'applied'};
    }};
    const handle={...ids,plan,socketPath:'',token:'',state:'running',exitCode:null,signal:null,journey:{registry,completed:4,failed:1}};
    t.mock.method(this,'get',()=>handle);
    return handle;
  });
  const call=(name,args)=>s.ok(name,{...version,...args}),no=(name,args,why)=>s.refused(name,{...version,...args},why);
  await no('run_review',{path:'../a.yaml'},/\S/);
  const {reviewId,plan}=await call('run_review',{path:'a.yaml'});
  assert.deepEqual([plan.targets,plan.limits.maxVus],[[origin+'/api'],2]);
  await no('run_start',{reviewId,planDigest:'sha256:'+zero},/expired or does not match/);
  const fresh=(await call('run_review',{path:'a.yaml'})).reviewId;
  const {runId}=await call('run_start',{reviewId:fresh,planDigest:plan.planDigest});
  assert.match(s.prompts.at(-1),/"kind":"start"/);
  const scope={runId,planDigest:plan.planDigest};
  const status=await call('run_status',scope);
  assert.deepEqual([status.actor.target,status.actor.completed,status.actor.failed,status.remainingChanges],[1,4,1,16]);
  await no('run_status',{...scope,planDigest:'sha256:'+zero},/outside the approved/);
  const binding={...scope,actorId:'cohort',registrationId:'r1',expectedRevision:0};
  await no('run_control',{...binding,target:3},/approved worker limit/);
  await s.declined('run_control',{...version,...binding,target:2});
  assert.equal((await call('run_control',{...binding,target:2})).receipt.revision,1);
  await no('run_cancel',binding,/no longer current/);
  assert.equal((await call('run_cancel',{...binding,expectedRevision:1})).receipt.kind,'stop');
  assert.deepEqual(commands,[['concurrency',2],['stop','graceful']]);
});

// feature: mcpTools/journey_debug mcpTools/journey_http_ai_debug
test('GET debug tools put the exact targets and limits to the person before any traffic',posix,async t=>{
  const get={request:{url:origin+'/order',status:200,retry:{attempts:3,'delay-ms':10,statuses:[503]}}};
  const check={ai:{mode:'runtime',action:'assert',instruction:'Is the order ready?'}};
  const project=(...steps)=>({scenarios:{shop:{steps}}});
  const s=await connect(t,{'get.yaml':project(get),'post.yaml':project({request:{url:origin+'/order',method:'POST'}}),
    'ai.yaml':{version:1,execution:[{scenario:'shop',executor:'http',concurrency:1,iterations:1}],...project({request:{method:'GET',url:origin+'/order',status:200}},check)}},
  {allowLocalRun:origin,httpAi:{origin:model,model:'fixture'}});
  assert.match(await s.declined('journey_debug',{...version,path:'get.yaml'}),/"maxRequests":3,"targets":\[\{"url":"http:\/\/127\.0\.0\.1:9\/order"/);
  await s.refused('journey_debug',{...version,path:'post.yaml'},/literal GET/);
  const prompt=await s.declined('journey_http_ai_debug',{...version,path:'ai.yaml'});
  assert.match(prompt,/"instructions":\["Is the order ready\?"\],"maxDecisions":1/);
  assert.match(prompt,/127\.0\.0\.1:10\/v1\/chat\/completions \(model fixture\)/);
  await s.refused('journey_http_ai_debug',{...version,path:'get.yaml'},/plan unavailable/);
  assert.equal(s.prompts.length,2);
});

for(const [prefix,options] of [['journey_debug_',{}],['journey_ai_debug_',{debugAI:{origin:model,model:'fixture'}}]])
// feature: mcpTools/journey_debug_start mcpTools/journey_debug_status mcpTools/journey_debug_control
// feature: mcpTools/journey_ai_debug_start mcpTools/journey_ai_debug_status mcpTools/journey_ai_debug_control
test(prefix+'* pauses before the first step and accepts only the latest revision',async t=>{
  const ai={ai:{mode:'runtime',action:'assert',instruction:'Is it paid?'}};
  const steps=[{request:{url:origin+'/a',status:200}},...options.debugAI?[{go:origin+'/b'},ai]:[]];
  const s=await connect(t,{'a.yaml':{scenarios:{shop:{steps}}},'bad.yaml':{scenarios:{shop:{steps:[{go:'http://127.0.0.1:1/'}]}}}},
    {allowBrowserDebug:origin,...options});
  const call=(name,args)=>s.ok(prefix+name,{...version,...args}),no=(name,args,why)=>s.refused(prefix+name,{...version,...args},why);
  await no('start',{path:'bad.yaml'},/approved fixture GET/);
  await s.declined(prefix+'start',{...version,path:'a.yaml'});
  const started=await call('start',{path:'a.yaml'});
  assert.deepEqual([started.state,started.step,started.total,started.action],['paused',1,steps.length,'request']);
  assert.equal('receipts' in started,!!options.debugAI);
  const {sessionId,revision}=started;
  assert.deepEqual(await call('status',{sessionId}),started);
  await no('status',{sessionId:'11111111-1111-4111-8111-111111111111'},/Unknown session/);
  await no('control',{sessionId,revision:revision+1,command:'cancel'},/\S/);
  await no('control',{sessionId,revision,command:'restart'});
  assert.equal((await call('control',{sessionId,revision,command:'cancel'})).state,'cancelled');
});

// feature: mcpTools/journey_debug_snapshot
test('journey_debug_snapshot needs a page and its result has no place for text',async t=>{
  const s=await connect(t,{'a.yaml':{scenarios:{shop:{steps:[{request:{url:origin+'/a'}}]}}}},{allowBrowserDebug:origin});
  const {sessionId,revision}=await s.ok('journey_debug_start',{...version,path:'a.yaml'});
  await s.refused('journey_debug_snapshot',{...version,sessionId,revision},/after a go step/);
  const {output}=debugSchemas.journey_debug_snapshot;
  const node={tag:'button',depth:1,visible:true,disabled:false,target:true};
  const page={...version,sessionId,revision,step:2,truncated:false,nodes:[node]};
  assert.deepEqual(output.parse(page),page);
  for(const nodes of [[{...node,text:'private'}],[{...node,tag:'script'}],Array(129).fill(node)])
    assert.equal(output.safeParse({...page,nodes}).success,false);
});

// feature: mcpTools/browser_session
test('browser_session controls a remote session only after approval',async t=>{
  const names=['URL','RUN_ID','TOKEN','ALLOW_MCP'].map(name=>'MINIPERF_THIRD_PARTY_SESSIONS_'+name);
  names.forEach((name,i)=>{process.env[name]=['https://sessions.example/v1','run-1','token','1'][i];});
  t.after(()=>{for(const name of names)delete process.env[name];});
  const row={id:'s1',runId:'run-1',browser:'chrome',protocols:{playwright:true,cdp:false,webdriver:false},state:'running',version:1,actions:['pause']};
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    calls.push(init.method+' '+String(url).slice('https://sessions.example/v1'.length));
    return json(init.method==='POST'?{...row,state:'paused',version:2}:{sessions:[{...row,cookie:'private'}]});
  });
  const s=await connect(t,{},{allowBrowserDebug:origin,allowWrites:true});
  const remote={provider:'third-party'};
  assert.deepEqual((await s.ok('browser_session',{...remote,action:'list'})).sessions,[row]);
  await s.refused('browser_session',{...remote,action:'reboot'});
  await s.refused('browser_session',{...remote,action:'open',browser:'chrome'},/cannot be launched/);
  await s.refused('browser_session',{action:'open'},/needs a browser/);
  await s.declined('browser_session',{...remote,action:'pause',session:'s1'});
  assert.equal(calls.some(call=>call.startsWith('POST')),false);
  assert.equal((await s.ok('browser_session',{...remote,action:'pause',session:'s1'})).state,'paused');
  assert.equal(calls.at(-1),'POST /s1/pause');
});
