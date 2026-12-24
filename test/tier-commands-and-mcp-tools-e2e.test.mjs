// tier: e2e
// One `miniperf mcp` process serves every test in this file.
import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {ElicitRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {parse} from 'yaml';
import {compileJourney,packJourney,previewJourneyBundle,writeCapture} from '../dist/index.js';
import {Client} from './mcp-client.mjs';

let dir,client,peer,approve=true,modelCalls=0;
const prompts=[];
const file=name=>join(dir,name);
const write=(name,value)=>writeFile(file(name),typeof value==='string'?value:JSON.stringify(value));
async function ok(name,args){
  const reply=await client.callTool({name,arguments:args});
  assert.ok(!reply.isError,JSON.stringify(reply.content));
  return JSON.parse(reply.content[0].text);
}
async function refused(name,args,reason){
  const reply=await client.callTool({name,arguments:args});
  assert.equal(reply.isError,true,JSON.stringify(reply.content));
  assert.match(reply.content[0].text,reason);
}
/** The client answers no: the tool must refuse and must have asked exactly once. */
async function declined(name,args){
  approve=false;
  const asked=prompts.length;
  try{await refused(name,args,/approved|declined|confirm|cancelled/i);}finally{approve=true;}
  assert.equal(prompts.length,asked+1);
}
const compile=(name,css)=>compileJourney(file(name),{signal:AbortSignal.timeout(10000),
  compileProvider:{compile:async()=>[{click:{css}}]}});

before(async()=>{
  dir=await mkdtemp(join(tmpdir(),'miniperf-mcp-tools-'));
  peer=createServer(async(req,res)=>{
    for await(const _ of req);
    modelCalls++;
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({steps:[{click:{css:'#buy'}}],left:[]})},finish_reason:'stop'}]}));
  });
  peer.listen(0,'127.0.0.1');
  await once(peer,'listening');
  const origin='http://127.0.0.1:'+peer.address().port;
  client=new Client({name:'tools-e2e',version:'1'},{capabilities:{elicitation:{form:{}}}});
  client.setRequestHandler(ElicitRequestSchema,async({params})=>{
    prompts.push(params.message);
    return approve?{action:'accept',content:{confirm:true}}:{action:'decline'};
  });
  await client.connect(new StdioClientTransport({command:process.execPath,args:[resolve('dist/cli.js'),'mcp','--workspace',dir,
    '--allow-writes','--allow-evidence-details','--allow-local-run','http://127.0.0.1:9','--allow-http-ai',origin,'fixture'],cwd:dir,
    env:{PATH:process.env.PATH,HOME:dir},stderr:'pipe'}));
});
after(async()=>{
  await client?.close();
  peer?.closeAllConnections();peer?.close();
  await rm(dir,{recursive:true,force:true});
});

// feature: mcpTools/project_create mcpTools/project_validate mcpTools/project_tools mcpTools/project_manifest
test('an agent creates one project and reads its validity, tools and revision',async()=>{
  const content=JSON.stringify({version:1,tools:{shop:{module:'./shop.mjs',functions:{buy:{parameters:['sku'],ai:true}}}},
    scenarios:{main:{steps:[{call:'shop.buy',with:{sku:'red'}}]}}});
  await write('shop.mjs','throw Error("imported");');
  await declined('project_create',{path:'made.yaml',content});
  assert.equal(existsSync(file('made.yaml')),false);
  assert.equal((await ok('project_create',{path:'made.yaml',content})).created,true);
  assert.equal(await readFile(file('made.yaml'),'utf8'),content);
  await refused('project_create',{path:'made.yaml',content:content+'\n'},/exist/i);
  assert.equal((await ok('project_validate',{path:'made.yaml'})).valid,true);
  await write('broken.yaml','version: 1\nscenarios: {main: {steps: [{shove: 1}]}}');
  const broken=await ok('project_validate',{path:'broken.yaml'});
  assert.equal(broken.valid,false);
  assert.ok(broken.diagnostics.length);
  const inventory=await ok('project_tools',{path:'made.yaml'});
  assert.equal(inventory.connected,false);
  assert.deepEqual(inventory.tools[0].methods.map(m=>[m.name,m.parameters,m.ai]),[['shop.buy',['sku'],true]]);
  await refused('project_tools',{path:'../made.yaml'},/\S/);
  const manifest=await ok('project_manifest',{path:'made.yaml'});
  assert.equal(manifest.revision,previewJourneyBundle(file('made.yaml')).revision);
  assert.equal(manifest.fileCount,2);
  await refused('project_manifest',{path:'missing.yaml'},/\S/);
});

// feature: mcpTools/flow_compare mcpTools/flow_pin mcpTools/flow_resolve
test('an agent pins a reviewed flow and the later edit no longer reaches the scenario',async()=>{
  const args={path:'pinned.yaml',scenario:'main'};
  const original='scenarios: {main: {steps: [{use: ./shared.yml, id: buy}]}}';
  await write('pinned.yaml',original);
  await write('shared.yml','steps: [{id: submit, ai: "Click #first"}]');
  const review=await ok('flow_compare',args);
  assert.deepEqual(review.added,['shared.yml']);
  await refused('flow_pin',{...args,revision:'0'.repeat(64)},/\S/);
  await declined('flow_pin',{...args,revision:review.revision});
  assert.equal(await readFile(file('pinned.yaml'),'utf8'),original);
  assert.equal((await ok('flow_pin',{...args,revision:review.revision})).snapshot,review.snapshot);
  await rm(file('shared.yml'));
  const {scenarios:[main]}=await ok('flow_resolve',args);
  assert.equal(main.flowSnapshot,review.snapshot);
  assert.equal(main.resolution[0].id,'buy.submit');
  await refused('flow_compare',{...args,scenario:'other'},/\S/);
  await refused('flow_resolve',{...args,scenario:'other'},/\S/);
});

// feature: mcpTools/flow_suggest mcpTools/flow_rewrite
test('an agent replaces authored steps with the matching flow call after approval',async()=>{
  const args={path:'authored.yaml',scenario:'main'};
  const original='scenarios:\n  main:\n    steps:\n      - ai: "Click #a"\n      - ai: "Click #b"\n';
  await write('authored.yaml',original);
  await mkdir(file('flows'),{recursive:true});
  await write('flows/pay.yaml','steps: [{ai: "Click #a"}, {ai: "Click #b"}]');
  const {suggestions:[suggestion]}=await ok('flow_suggest',args);
  assert.equal(suggestion.flow,'pay');
  await refused('flow_suggest',{...args,detach:'steps[9]'},/\S/);
  await refused('flow_rewrite',{...args,revision:'0'.repeat(64)},/\S/);
  await declined('flow_rewrite',{...args,revision:suggestion.revision});
  assert.equal(await readFile(file('authored.yaml'),'utf8'),original);
  await ok('flow_rewrite',{...args,revision:suggestion.revision});
  assert.deepEqual(parse(await readFile(file('authored.yaml'),'utf8')).scenarios.main.steps,[{use:'pay'}]);
});

// feature: mcpTools/compilation_compare mcpTools/compilation_activate
test('an agent restores a saved compilation and keeps a backup of the replaced one',async()=>{
  await write('lockable.yaml','scenarios: {main: {steps: [{id: pick, ai: Pick an option}]}}');
  const lock=file('lockable.lock.yaml');
  await compile('lockable.yaml','#one');
  const saved=await readFile(lock,'utf8');
  await packJourney(file('lockable.yaml'),file('saved.json'),previewJourneyBundle(file('lockable.yaml')).revision);
  await rm(lock);
  await compile('lockable.yaml','#two');
  const later=await readFile(lock,'utf8');
  const args={path:'lockable.yaml',bundle:'saved.json'};
  const review=await ok('compilation_compare',args);
  assert.equal(review.changedSteps,1);
  await refused('compilation_compare',{...args,bundle:'missing.json'},/\S/);
  const activate={...args,revision:review.revision,backup:'backup.json'};
  await refused('compilation_activate',{...activate,revision:'0'.repeat(64)},/\S/);
  await declined('compilation_activate',activate);
  assert.equal(await readFile(lock,'utf8'),later);
  assert.equal((await ok('compilation_activate',activate)).applied,true);
  assert.equal(await readFile(lock,'utf8'),saved);
  assert.ok(existsSync(file('backup.json')));
});

// feature: mcpTools/project_compile mcpTools/journey_compile mcpTools/project_freeze_preview mcpTools/project_freeze
test('an agent compiles a project with the local model, checks the lock and freezes a copy',async()=>{
  const path='english.yaml';
  await write(path,{scenarios:{shop:{steps:[{id:'pick',ai:'Choose the buy button'}]}}});
  const {revision}=await ok('project_manifest',{path});
  await refused('journey_compile',{path,frozen:true},/\S/);
  await refused('project_freeze_preview',{path},/\S/);
  await refused('project_compile',{path,revision:'0'.repeat(64)},/\S/);
  await declined('project_compile',{path,revision});
  assert.equal(modelCalls,0);
  assert.equal((await ok('project_compile',{path,revision})).revision,revision);
  assert.ok(modelCalls>0);
  assert.match(await readFile(file('english.lock.yaml'),'utf8'),/#buy/);
  assert.equal((await ok('journey_compile',{path,frozen:true})).frozen,true);
  const review=await ok('project_freeze_preview',{path});
  assert.deepEqual([review.instructions,review.actions],[1,1]);
  const freeze={path,revision:review.revision,output:'release'};
  await declined('project_freeze',freeze);
  assert.equal(existsSync(file('release')),false);
  assert.equal((await ok('project_freeze',freeze)).frozenRevision,review.frozenRevision);
  const copy=parse(await readFile(file('release/'+review.entry),'utf8'));
  assert.equal(copy.scenarios.shop.steps[0].ai.compiled[0].click.css,'#buy');
  await refused('project_freeze',freeze,/\S/);
});

// feature: mcpTools/project_inspect
test('an agent splits a packed load plan over workers and refuses an impossible split',async()=>{
  await write('load.yaml',{execution:[{executor:'k6',scenario:'cart',concurrency:5,iterations:2}],scenarios:{cart:{script:'cart.js'}}});
  await write('cart.js','export default function(){}');
  const {revision}=previewJourneyBundle(file('load.yaml'));
  await packJourney(file('load.yaml'),file('load.json'),revision);
  const plan=await ok('project_inspect',{path:'load.json',revision,workers:2});
  assert.equal(plan.users,5);
  assert.deepEqual(plan.workers.map(w=>w.users),[3,2]);
  await refused('project_inspect',{path:'load.json',workers:6},/\S/);
  await refused('project_inspect',{path:'load.json',revision:'0'.repeat(64)},/\S/);
});

// feature: mcpTools/inspect_policy mcpTools/inspect_heal
test('an agent reads the effective step policy and the heal events of a saved run',async()=>{
  await write('policy.yaml',{scenarios:{shop:{steps:[{ai:{instruction:'Click Buy',ai_fallback:false,heal:{max_attempts:2,confidence:0.95}}}]}}});
  const [row]=await ok('inspect_policy',{project:'policy.yaml'});
  assert.equal(row.aiFallback,false);
  assert.deepEqual([row.heal.maxAttempts,row.heal.confidence],[2,0.95]);
  await refused('inspect_policy',{project:'../policy.yaml'},/workspace/);
  await mkdir(file('healed'));
  await write('healed/run.ai.ldjson',[{stepId:'pay',scenario:'shop',iteration:1,heal:{axis:'deterministic',attempt:1,confidence:0.91}},
    {stepId:'other',scenario:'shop',iteration:1}].map(JSON.stringify).join('\n')+'\n');
  assert.deepEqual(await ok('inspect_heal',{runId:'healed'}),
    [{stepId:'pay',scenario:'shop',iteration:1,axis:'deterministic',attempt:1,confidence:0.91}]);
  await refused('inspect_heal',{runId:'../healed'},/workspace/);
});

// feature: mcpTools/evidence_list mcpTools/evidence_detail
test('an agent lists a failed exchange and opens one redacted body',async()=>{
  const side={headers:{Authorization:'hidden-header'},body_text:'token: hidden-body\nOrder rejected',body_truncated:false,body_bytes:33,
    body_encoding:'utf-8',body_content_type:'text/plain',body_availability:'captured'};
  await write('evidence.json',[{schema_version:1,scenario_id:'s',scenario_ref:'ref',executor:'jmeter',label_id:'id',sample_label:'checkout',
    role:'first',role_index:0,timestamp:1000,duration_ms:10,response_code:'503',response_message:'fail',error_key:'e',
    capture_source:'jmeter',request:{...side,method:'GET',url:'http://example.test'},response:{...side,status:503}}]);
  const list=await ok('evidence_list',{path:'evidence.json',scenarioId:'s'});
  assert.equal(list.total,1);
  assert.doesNotMatch(JSON.stringify(list),/hidden|Order rejected/);
  assert.equal((await ok('evidence_list',{path:'evidence.json',scenarioId:'other'})).total,0);
  const {item}=await ok('evidence_detail',{path:'evidence.json',scenarioId:'s',index:0,includeBody:true});
  assert.match(item.response.snippet,/REDACTED[\s\S]*Order rejected/);
  assert.doesNotMatch(JSON.stringify(item),/hidden/);
  await refused('evidence_detail',{path:'evidence.json',scenarioId:'s',index:4},/\S/);
});

// feature: mcpTools/results_import_preview mcpTools/results_export_preview mcpTools/monitor_replay
test('an agent summarizes a capture, a finished run and a monitor recording',async()=>{
  const row=(i,outcome)=>({timestamp:1760000000000+i*1000,sampleKind:'transaction',label:'checkout',outcome,elapsedMs:10});
  await write('capture.ndjson',writeCapture([row(0,'passed'),row(1,'failed_assertion')]));
  const capture=await ok('results_import_preview',{path:'capture.ndjson',format:'miniperf-capture'});
  assert.equal(capture.events,2);
  assert.equal(capture.outcomes.failed_assertion,1);
  await refused('results_import_preview',{path:'capture.ndjson',format:'miniperf-capture',formatVersion:99},/version/i);

  const {runJourney}=await import('../dist/index.js');
  await write('quick.yaml',{scenarios:{main:{steps:[{assert:true}]}}});
  await runJourney(file('quick.yaml'),{directory:file('finished'),signal:AbortSignal.timeout(20000)});
  const report=await ok('results_export_preview',{path:'finished'});
  assert.deepEqual([report.transaction.count,report.transaction.passed],[1,1]);
  await refused('results_export_preview',{path:'flows'},/\S/);

  const scope={source:'queue',metric:'lag'};
  const recording=value=>({version:1,endMs:2000,services:[{module:'monitoring',criteria:[{...scope,above:'1s'}]}],
    events:[{service:0,sample:{...scope,ts:1,value,unit:'milliseconds'}}]});
  await write('monitor.json',recording(1000));
  assert.equal((await ok('monitor_replay',{path:'monitor.json'})).exitCode,0);
  await write('monitor.json',recording(1001));
  const breach=await ok('monitor_replay',{path:'monitor.json'});
  assert.deepEqual([breach.exitCode,breach.failed],[3,1]);
  await refused('monitor_replay',{path:'missing.json'},/\S/);
});
