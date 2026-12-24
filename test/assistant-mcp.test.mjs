// tier: e2e
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { link, mkdir, mkdtemp, readdir, writeFile, readFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from './mcp-client.mjs';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { reader, readerEnv } from './helpers-reader.mjs';

async function setup(t, approval = true, allowDetails = false) {
  const dir = await mkdtemp(join(tmpdir(), 'miniperf-mcp-'));
  const outside = await mkdtemp(join(tmpdir(), 'miniperf-outside-'));
  await writeFile(join(dir,'test.yml'), 'execution:\n  - executor: jmeter\n    scenario: {requests: ["http://example.test"]}\n');
  await writeFile(join(outside,'secret.yml'), 'secret: private\n');
  await symlink(outside, join(dir,'escape'));
  const code = `import {runMcpServer} from ${JSON.stringify(new URL('../dist/mcp.js', import.meta.url).href)}; await runMcpServer({workspace:process.argv[1],allowWrites:true,allowEvidenceDetails:${allowDetails}});`;
  const {env} = await readerEnv(t);
  const transport = new StdioClientTransport({command:process.execPath,args:['--input-type=module','-e',code,dir],env,stderr:'pipe'});
  const client = new Client({name:'fixture-client',version:'1.0.0'},{capabilities:{elicitation:{form:{}}}});
  client.setRequestHandler(ElicitRequestSchema, async () => approval ? ({action:'accept',content:{confirm:true}}) : ({action:'decline'}));
  await client.connect(transport);
  t.after(async () => { await client.close(); await rm(dir,{recursive:true,force:true}); await rm(outside,{recursive:true,force:true}); });
  return {dir, client, env};
}
const body = result => JSON.parse(result.content[0].text);

// integration feature: mcpTools/project_validate
test('real stdio MCP client discovers tools, resources and prompt and validates safely', async t => {
  const {client} = await setup(t);
  const tools = await client.listTools();
  assert.ok(tools.tools.some(tool => tool.name === 'project_validate'));
  assert.ok((await client.listResources()).resources.some(r => r.uri === 'miniperf://capabilities'));
  assert.ok((await client.listPrompts()).prompts.some(p => p.name === 'explain_results'));
  assert.match((await client.readResource({uri:'miniperf://capabilities'})).contents[0].text, /1\.0\.0/);
  const valid = body(await client.callTool({name:'project_validate',arguments:{path:'test.yml'}}));
  assert.equal(valid.valid,true);
  const outside = await client.callTool({name:'project_validate',arguments:{path:'escape/secret.yml'}});
  assert.equal(outside.isError,true);
  const traversal = await client.callTool({name:'project_validate',arguments:{path:'../secret.yml'}});
  assert.equal(traversal.isError,true);
});

test('preview and explicitly confirmed apply protect stale base and validation', async t => {
  const {dir,client} = await setup(t);
  const proposed = 'execution:\n  - executor: jmeter\n    concurrency: 2\n    scenario: {requests: ["http://example.test/next"]}\n';
  const preview = body(await client.callTool({name:'project_preview',arguments:{path:'test.yml',content:proposed}}));
  assert.equal(preview.valid,true);
  assert.match(preview.diff,/concurrency: 2/);
  const denied = await client.callTool({name:'project_apply',arguments:{path:'test.yml',content:proposed,baseDigest:preview.baseDigest,previewId:preview.previewId,confirmed:false}});
  assert.equal(denied.isError,true);
  await writeFile(join(dir,'test.yml'),'changed: true\n');
  const stale = await client.callTool({name:'project_apply',arguments:{path:'test.yml',content:proposed,baseDigest:preview.baseDigest,previewId:preview.previewId,confirmed:true}});
  assert.equal(stale.isError,true);
  assert.equal(await readFile(join(dir,'test.yml'),'utf8'),'changed: true\n');
});

// integration feature: mcpTools/results_explain
test('reports selected result cohort using real aggregation', async t => {
  const {dir,client} = await setup(t);
  const {LdjsonWriter} = await import('../dist/ldjson.js');
  const writer = await LdjsonWriter.create({directory:dir,flushIntervalMs:0});
  const base = {timestampMs:1000,scenarioId:'scenario',scenarioRef:'ref',executor:'jmeter',label:'checkout',sampleKind:'transaction'};
  const data = [...Array.from({length:19},()=>({...base,outcome:'passed',elapsedMs:10})),{...base,outcome:'failed_error_code',elapsedMs:1000}];
  for (const sample of data) await writer.add(sample);
  await writer.finalize();
  const all = body(await client.callTool({name:'results_explain',arguments:{path:'maxoperf-kpis.ldjson',filter:{outcome:'all'}}}));
  const passed = body(await client.callTool({name:'results_explain',arguments:{path:'maxoperf-kpis.ldjson',filter:{outcome:'passed'}}}));
  assert.deepEqual(all.summary.outcomes,{passed:19,failed_error_code:1,failed_assertion:0});
  assert.deepEqual(all.summary.knownOutcomes,all.summary.outcomes);
  assert.deepEqual(all.explanation.all,{count:20,p95Ms:10});
  assert.deepEqual(passed.explanation.passed,{count:19,p95Ms:10});
  assert.deepEqual(all.explanation.failures,{assertion:0,errorCode:1,unclassified:0});
  assert.equal(all.summary.p99Ms,1000); assert.equal(passed.summary.p95Ms,10); assert.equal(passed.summary.count,19);
});

// integration feature: mcpTools/evidence_list
test('reads explicitly selected failed-exchange metadata without exposing raw bodies', async t => {
  const {dir,client} = await setup(t);
  const side = {headers:{Authorization:'secret'},body_text:'private raw body',body_truncated:false,body_bytes:16,body_encoding:'utf-8',body_content_type:'text/plain',body_availability:'captured'};
  const item = {schema_version:1,scenario_id:'s',scenario_ref:'ref',executor:'jmeter',label_id:'label-id',sample_label:'checkout',role:'first',role_index:0,timestamp:1000,duration_ms:10,response_code:'503',response_message:'fail',error_key:'e',capture_source:'jmeter',request:{...side,method:'GET',url:'http://example.test'},response:{...side,status:503}};
  await writeFile(join(dir,'evidence.json'),JSON.stringify([item]));
  const result = await client.callTool({name:'evidence_list',arguments:{path:'evidence.json',scenarioId:'s'}});
  const value = body(result); assert.equal(value.items.length,1);
  assert.doesNotMatch(JSON.stringify(value),/private raw body|Authorization|secret/);
  const scoped={path:'evidence.json',scenarioId:'s',sampleKind:'request',stepLabel:'Pay'};
  await writeFile(join(dir,'evidence.json'),JSON.stringify([
    item,{...item,sample_kind:'request',step_label:'View'},{...item,sample_kind:'request',step_label:'Pay'},
    {...item,sample_kind:'request',step_label:'Bearer secret'}
  ]));
  const call=(name,args)=>client.callTool({name,arguments:args});
  const list=body(await call('evidence_list',scoped));
  assert.equal(list.total,1);
  assert.equal(list.items[0].index,2);
  assert.equal(list.items[0].stepLabel,'Pay');
  const detail=body(await call('evidence_detail',{...scoped,index:2}));
  assert.deepEqual(detail.item,list.items[0]);
  assert.equal((await call('evidence_detail',{...scoped,index:1})).isError,true);
  assert.equal((await call('evidence_list',{...scoped,sampleKind:undefined})).isError,true);
  const all=body(await call('evidence_list',{path:scoped.path,scenarioId:'s'}));
  assert.equal(all.total,4);
  assert.equal(all.items[0].sampleKind,'transaction');
  assert.equal(all.items[0].stepLabel,'');
  assert.doesNotMatch(JSON.stringify(all),/private raw body|Authorization|secret/);

});

// integration feature: mcpTools/project_apply mcpTools/project_preview
test('approved edit applies once and unsafe includes never execute', async t => {
  const {dir,client} = await setup(t);
  const proposed = 'execution:\n  - executor: jmeter\n    concurrency: 3\n    scenario: {requests: ["http://example.test"]}\n';
  const preview = body(await client.callTool({name:'project_preview',arguments:{path:'test.yml',content:proposed}}));
  const args = {path:'test.yml',content:proposed,baseDigest:preview.baseDigest,previewId:preview.previewId,confirmed:true};
  assert.equal(body(await client.callTool({name:'project_apply',arguments:args})).applied,true);
  assert.equal(await readFile(join(dir,'test.yml'),'utf8'),proposed);
  assert.equal((await client.callTool({name:'project_apply',arguments:args})).isError,true);
  await writeFile(join(dir,'unsafe.yml'),'included-configs: ["http://127.0.0.1:1/secret"]\n');
  const unsafe = body(await client.callTool({name:'project_validate',arguments:{path:'unsafe.yml'}}));
  assert.equal(unsafe.valid,false); assert.match(JSON.stringify(unsafe.diagnostics),/not permitted/);
});

test('declined user elicitation cannot modify a workspace file', async t => {
  const {dir,client} = await setup(t,false);
  const original = await readFile(join(dir,'test.yml'),'utf8');
  const content = 'execution:\n  - executor: jmeter\n    concurrency: 2\n    scenario: {requests: ["http://example.test"]}\n';
  const preview=body(await client.callTool({name:'project_preview',arguments:{path:'test.yml',content}}));
  const result=await client.callTool({name:'project_apply',arguments:{path:'test.yml',content,baseDigest:preview.baseDigest,previewId:preview.previewId,confirmed:true}});
  assert.equal(result.isError,true);
  assert.equal(await readFile(join(dir,'test.yml'),'utf8'),original);
});

test('body detail is denied by default even if the caller requests it', async t => {
  const {dir,client} = await setup(t);
  const side = {headers:{},body_text:'secret: known',body_truncated:false,body_bytes:13,body_encoding:'utf-8',body_content_type:'text/plain',body_availability:'captured'};
  const item = {schema_version:1,scenario_id:'s',scenario_ref:'ref',executor:'jmeter',label_id:'label-id',sample_label:'checkout',role:'first',role_index:0,timestamp:1000,duration_ms:10,response_code:'503',response_message:'fail',error_key:'e',capture_source:'jmeter',request:{...side,method:'GET',url:null},response:{...side,status:503}};
  await writeFile(join(dir,'evidence.json'),JSON.stringify([item]));
  const denied=await client.callTool({name:'evidence_detail',arguments:{path:'evidence.json',scenarioId:'s',index:0,includeBody:true}});
  assert.equal(denied.isError,true); assert.doesNotMatch(JSON.stringify(denied),/secret: known/);
});

// integration feature: mcpTools/evidence_detail cliFlags/allow-evidence-details
test('explicitly enabled evidence detail returns only a bounded redacted snippet', async t => {
  const {dir,client} = await setup(t,true,true);
  const side = {headers:{Authorization:'secret'},body_text:'token: known\n'+'x'.repeat(3000),body_truncated:false,body_bytes:3013,body_encoding:'utf-8',body_content_type:'text/plain',body_availability:'captured'};
  const item = {schema_version:1,scenario_id:'s',scenario_ref:'ref',executor:'jmeter',label_id:'label-id',sample_label:'checkout',role:'first',role_index:0,timestamp:1000,duration_ms:10,response_code:'503',response_message:'fail',error_key:'e',capture_source:'jmeter',request:{...side,method:'GET',url:null},response:{...side,status:503}};
  await writeFile(join(dir,'evidence.json'),JSON.stringify([item]));
  const result=body(await client.callTool({name:'evidence_detail',arguments:{path:'evidence.json',scenarioId:'s',index:0,includeBody:true}}));
  assert.match(result.item.response.snippet,/REDACTED/); assert.doesNotMatch(JSON.stringify(result),/token: known|Authorization/); assert.ok(result.item.response.snippet.length <= 2048);
});

test('native journeys bind approval to flow contents and expose offline compilation over stdio', async t=>{
  const {client,dir}=await setup(t);
  const path='test.yml';
  const content='version: 1\nscenarios:\n  main:\n    steps:\n      - use: ./shared.yaml\n';
  const flow=join(dir,'shared.yaml');
  const call=(name,args={})=>client.callTool({name,arguments:{path,...args}});
  await writeFile(flow,'steps: [{ai: "Click CSS #private"}]');
  const preview=body(await call('project_preview',{content}));
  assert.equal(preview.plan.format,'journey');
  assert.equal(preview.plan.scenarios[0].steps,1);
  const apply=({baseDigest,previewId})=>call('project_apply',{content,baseDigest,previewId,confirmed:true});
  await writeFile(flow,'steps: [{ai: "Click CSS #changed"}]');
  assert.equal((await apply(preview)).isError,true);
  assert.equal(body(await apply(body(await call('project_preview',{content})))).applied,true);
  assert.equal(body(await call('project_validate')).valid,true);
  const gate=/needs an AI provider to compile\.\nCompile it in a terminal first: miniperf compile test\.yml$/;
  const gated=await call('journey_compile');
  assert.equal(gated.isError,true);
  assert.match(body(gated).error,gate);
  assert.equal((await call('journey_compile',{frozen:true})).isError,true);
  await writeFile(flow,'steps: [{click: {css: "#changed"}}]');
  const summary=body(await call('journey_compile'));
  assert.equal(summary.scenarios[0].steps,1);
  assert.doesNotMatch(JSON.stringify(summary),/changed/);
  await assert.rejects(readFile(join(dir,'test.lock.yaml')),{code:'ENOENT'});
  await writeFile(flow,'steps: [{ai: "find a private thing"}]');
  assert.match(body(await call('journey_compile')).error,gate);
  const unsafe=content.replace('./shared.yaml','./escape/secret.yml');
  assert.equal(body(await call('project_preview',{content:unsafe})).valid,false);
});

test('a journey budget survives MCP validation and library execution', async t=>{
  const {client,dir}=await setup(t);
  const {runJourney}=await import('@maxoperf/miniperf');
  const path='reads.yaml', file=join(dir,path);
  const call=async (name,args={})=>body(await client.callTool({name,arguments:{path,...args}}));
  const content=`version: 1
scenarios:
  reads:
    steps:
      - transaction: Warm up
        steps: [{assert: true}]
      - repeat: 5
        steps:
          - transaction: List
            steps: [{assert: true}]
reporting:
  - module: passfail
    criteria:
      - {subject: hits, label: List, condition: '!=', threshold: 5, stop: false}
`;
  await writeFile(file,content);
  assert.equal((await call('project_validate')).valid,true);
  assert.equal((await call('project_preview',{content:content.replace('hits','unknown')})).valid,false);
  const run=directory=>runJourney(file,{directory:join(dir,directory),signal:t.signal});
  await run('ok');
  const summary=await call('results_export_preview',{path:'ok'});
  assert.equal(summary.transaction.passed,6);
  for (const count of [4,6]) {
    await writeFile(file,content.replace('repeat: 5','repeat: '+count));
    await assert.rejects(run('count-'+count),{exitCode:3});
  }
});

test('preview and validate reject a browser action with empty arguments', async t=>{
  const {client,dir}=await setup(t);
  const content='version: 1\nscenarios:\n  main:\n    steps:\n      - maximizeWindow: {}\n      - click: {}\n';
  const check=async (name,args)=>body(await client.callTool({name,arguments:{path:'test.yml',...args}}));
  const preview=await check('project_preview',{content});
  await writeFile(join(dir,'test.yml'),content);
  for(const result of [preview,await check('project_validate')]){
    assert.equal(result.valid,false);
    assert.deepEqual(result.diagnostics,[{code:'invalid_step_action',message:'Give click its selector or value.'}]);
  }
});

test('preview explains why a journey is invalid', async t=>{
  const {client}=await setup(t);
  const content='version: 1\nscenarios:\n  main:\n    steps: [{go: /}]\nexecution: [{scenario: main, concurrency: 0}]\n';
  const preview=body(await client.callTool({name:'project_preview',arguments:{path:'test.yml',content}}));
  assert.equal(preview.valid,false);
  assert.deepEqual(preview.diagnostics,[{message:'concurrency must be between 1 and 10000'}]);
});

// integration feature: mcpTools/project_create
test('agent creates a new journey with consent and never replaces an existing path',async t=>{
  const {client,dir}=await setup(t);
  const content='scenarios: {smoke: {steps: [{go: "https://example.test/"}]}}';
  const create=(path,connection=client)=>connection.callTool({name:'project_create',arguments:{path,content}});
  const denied=await setup(t,false);
  assert.equal((await create('draft.yaml',denied.client)).isError,true);
  await assert.rejects(readFile(join(denied.dir,'draft.yaml')),{code:'ENOENT'});
  assert.equal(body(await create('draft.yaml')).created,true);
  assert.equal(await readFile(join(dir,'draft.yaml'),'utf8'),content);
  for(const path of ['draft.yaml','../outside.yaml','escape/new.yaml','settings.lock.yaml','new.js','test.yml']){
    assert.equal((await create(path)).isError,true);
  }
  assert.match(await readFile(join(dir,'test.yml'),'utf8'),/executor: jmeter/);
  // An external agent has only this text to correct its YAML.
  const invalid=await client.callTool({name:'project_create',arguments:{path:'wrong.yaml',content:'version: 1\nsteps: []\n'}});
  assert.equal(invalid.isError,true);
  assert.match(invalid.content[0].text,/Shape: version: 1, then scenarios: \{<name>: \{steps: \[\.\.\.\]\}\}/);
});

// integration feature: mcpTools/project_manifest mcpTools/results_export_preview
test('workspace exchange previews omit contents, raw identifiers and evidence even with write access',async t=>{
  const {client,dir}=await setup(t);
  const {runJourney}=await import('@maxoperf/miniperf');
  const file=join(dir,'private.yaml');
  await writeFile(file,'# never-share\nscenarios: { sensitiveName: { steps: [ { assert: true } ] } }');
  const call=(name,path)=>client.callTool({name,arguments:{path}});
  const manifest=body(await call('project_manifest','private.yaml'));
  assert.equal(manifest.fileCount,1);
  assert.match(manifest.revision,/^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(manifest),/sensitiveName|never-share|private/);
  await runJourney(file,{directory:join(dir,'out'),signal:new AbortController().signal});
  const summary=body(await call('results_export_preview','out'));
  assert.equal(summary.trusted,false);
  assert.equal(summary.transaction.passed,1);
  assert.doesNotMatch(JSON.stringify(summary),/buckets|sensitiveName|private|rtHist/);
  for(const name of ['project_manifest','results_export_preview']){
    for(const path of ['escape/secret.yml','../secret.yml','not-a-file']){
      const response=await call(name,path);
      assert.equal(response.isError,true);
      assert.doesNotMatch(JSON.stringify(response),/secret.yml|private|not-a-file/);
    }
  }
});

// integration feature: mcpTools/flow_resolve
test('flow_resolve gives the agent source paths and mode precedence without prompt or directive text',async t=>{
  const {client,dir}=await setup(t);
  await writeFile(join(dir,'shared.yml'),'directives: [Private instruction]\nsteps: [{id: submit, ai: "Choose private product"}]');
  await writeFile(join(dir,'test.yml'),'scenarios: {main: {steps: [{use: ./shared.yml, mode: compiled, id: buy}]}}');
  const resolveFlow=path=>client.callTool({name:'flow_resolve',arguments:{path,scenario:'main'}});
  const result=body(await resolveFlow('test.yml'));
  assert.doesNotMatch(JSON.stringify(result),/private/i);
  const item=result.scenarios[0].resolution[0];
  assert.equal(result.scenarios[0].runtimeAI.runBudget.maxDecisions,0);
  assert.equal(item.source.file,'shared.yml');
  assert.equal(item.id,'buy.submit');
  assert.equal(item.modeSource,'call');
  assert.deepEqual(item.guidance,[{scope:'flow',index:0}]);
  assert.equal((await resolveFlow('escape/secret.yml')).isError,true);
  await assert.rejects(readFile(join(dir,'test.lock.yaml')),{code:'ENOENT'});
});

// integration feature: mcpTools/flow_pin
test('agent compares and pins a scenario only with fresh source and consent',async t=>{
  for(const allow of [false,true]){
    const {client,dir}=await setup(t,allow);
    const file=join(dir,'test.yml'),flow=join(dir,'shared.yml');
    const original='scenarios: {main: {steps: [{use: ./shared.yml}]}}';
    await writeFile(file,original);
    await writeFile(flow,'steps: [{ai: "Click #confidential"}]');
    const call=(name,args={})=>client.callTool({name,arguments:{path:'test.yml',scenario:'main',...args}});
    const preview=body(await call('flow_compare'));
    assert.doesNotMatch(JSON.stringify(preview),/confidential/);
    await writeFile(flow,'steps: [{ai: "Click #changed"}]');
    assert.equal((await call('flow_pin',{revision:preview.revision})).isError,true);
    assert.equal(await readFile(file,'utf8'),original);
    const fresh=body(await call('flow_compare'));
    const result=await call('flow_pin',{revision:fresh.revision});
    if(!allow){
      assert.equal(result.isError,true);
      assert.equal(await readFile(file,'utf8'),original);
    }else{
      assert.equal(body(result).snapshot,fresh.snapshot);
      await writeFile(flow,'steps: [{ai: "Click #reviewed"}]');
      const only='shared.yml';
      const update=body(await call('flow_compare',{only}));
      assert.deepEqual(update.changed,[only]);
      assert.doesNotMatch(JSON.stringify(update),/reviewed/);
      assert.equal((await call('flow_pin',{revision:update.revision})).isError,true);
      assert.equal(body(await call('flow_pin',{only,revision:update.revision})).snapshot,update.snapshot);
      await rm(flow);
      assert.equal(body(await call('flow_resolve')).scenarios[0].flowSnapshot,update.snapshot);
    }
  }
});

// integration feature: mcpTools/flow_suggest mcpTools/flow_rewrite
test('agent suggests a flow call and applies it only with a fresh revision and consent',async t=>{
  for(const allow of [false,true]){
    const {client,dir}=await setup(t,allow);
    const file=join(dir,'test.yml');
    const original='scenarios:\n  main:\n    steps:\n      - ai: "Click #private"\n      - ai: "Click #buy"\n';
    await writeFile(file,original);
    await mkdir(join(dir,'flows'));
    await writeFile(join(dir,'flows/buy.yaml'),'steps: [{ai: "Click #private"}, {ai: "Click #buy"}]');
    const call=(name,args={})=>client.callTool({name,arguments:{path:'test.yml',scenario:'main',...args}});
    const {suggestions:[suggestion]}=body(await call('flow_suggest'));
    assert.equal(suggestion.flow,'buy');
    assert.doesNotMatch(JSON.stringify(suggestion),/private/);
    if(!allow){
      assert.equal(await readFile(file,'utf8'),original);
      continue;
    }
    assert.equal((await call('flow_rewrite',{revision:'0'.repeat(64)})).isError,true);
    assert.equal(await readFile(file,'utf8'),original);
    body(await call('flow_rewrite',{revision:suggestion.revision}));
    assert.match(await readFile(file,'utf8'),/"use":"buy"/);
    const detach='steps[0]';
    const preview=body(await call('flow_suggest',{detach}));
    body(await call('flow_rewrite',{detach,revision:preview.revision}));
    assert.doesNotMatch(await readFile(file,'utf8'),/"use"/);
  }
});

// integration feature: projectKeys/variablesLifetime
test('agent and SDK agree on frozen per-user variable lifetime',async t=>{
  const {client,dir}=await setup(t,false);
  const path='test.yml',file=join(dir,path);
  const project='variablesLifetime: virtualUser\nscenarios: {main: {steps: [{ai: "Click CSS #continue"}]}}';
  await writeFile(file,project);
  const {compileJourney}=await import('@maxoperf/miniperf');
  await compileJourney(file,{signal:AbortSignal.timeout(10000),provider:reader});
  const check=()=>client.callTool({name:'journey_compile',arguments:{path,frozen:true}});
  assert.equal(body(await check()).frozen,true);
  await writeFile(file,project.replace('virtualUser','iteration'));
  assert.equal((await check()).isError,true);
});

// integration feature: mcpTools/flow_compare projectKeys/pages
test('agent refreshes only the reviewed element and sees stamps without locator text',async t=>{
  const {client,dir}=await setup(t,true);
  const page=join(dir,'shop.yaml');
  await writeFile(join(dir,'test.yml'),'pages: {shop: shop.yaml}\nscenarios: {main: {steps: [{click: shop.buy},{click: shop.cancel}]}}');
  await writeFile(page,'elements: {buy: {css: "#private"}, cancel: {css: "#stay"}}');
  const call=(name,args={})=>client.callTool({name,arguments:{path:'test.yml',scenario:'main',...args}});
  const initial=body(await call('flow_compare'));
  assert.equal(body(await call('flow_pin',{revision:initial.revision})).snapshot,initial.snapshot);
  const before=body(await call('flow_resolve')).scenarios[0].pageUses;
  await writeFile(page,'elements: {buy: {css: "#changed"}, cancel: {css: "#unapproved"}}');
  const element='shop.buy';
  const review=body(await call('flow_compare',{element}));
  assert.equal(review.previousStamp,before[0].stamp);
  assert.equal((await call('flow_pin',{revision:review.revision,element:'shop.cancel'})).isError,true);
  assert.equal(body(await call('flow_pin',{revision:review.revision,element})).snapshot,review.snapshot);
  const after=body(await call('flow_resolve')).scenarios[0].pageUses;
  assert.equal(after[0].stamp,review.stamp);
  assert.deepEqual(after[1],before[1]);
  assert.doesNotMatch(JSON.stringify({before,after,review}),/#private|#stay|#changed|#unapproved/);
});

// integration feature: mcpTools/compilation_compare mcpTools/compilation_activate
test('agent activation binds the archive, workspace, client decision and exclusive backup',async t=>{
  const {compileJourney,packJourney,previewJourneyBundle}=await import('@maxoperf/miniperf');
  for(const allow of [false,true]){
    const {dir,client}=await setup(t,allow);
    const file=join(dir,'test.yml'),lock=join(dir,'test.lock.yaml');
    const source='scenarios: {main: {steps: [{id: internal, ai: Pick a private option}]}}';
    await writeFile(file,source);
    const compile=async id=>compileJourney(file,{compileProvider:{compile:async()=>[{click:{css:'#private-'+id}}]},signal:AbortSignal.timeout(10000)});
    await compile('original');
    const expected=previewJourneyBundle(file);
    await packJourney(file,join(dir,'saved.json'),expected.revision);
    await rm(lock);
    await compile('later');
    const before=await readFile(lock,'utf8');
    const call=(name,args={})=>client.callTool({name,arguments:{path:'test.yml',bundle:'saved.json',...args}});
    const preview=body(await call('compilation_compare'));
    assert.equal(preview.changedSteps,1);
    assert.doesNotMatch(JSON.stringify(preview),/private|internal/);
    const activate=(args={})=>call('compilation_activate',{revision:preview.revision,backup:'old.json',...args});
    assert.equal((await activate({backup:'escape/old.json'})).isError,true);
    assert.equal((await activate({bundle:'escape/bundle.json'})).isError,true);
    await writeFile(file,source+'\n');
    assert.equal((await activate()).isError,true);
    await writeFile(file,source);
    const response=await activate();
    if(!allow){
      assert.match(body(response).error,/declined/);
      assert.equal(await readFile(lock,'utf8'),before);
      await assert.rejects(readFile(join(dir,'old.json')),{code:'ENOENT'});
    }else{
      assert.equal(body(response).applied,true);
      assert.deepEqual(previewJourneyBundle(file),expected);
      assert.equal((await activate()).isError,true);
      const rollback=body(await call('compilation_compare',{bundle:'old.json'}));
      assert.equal(body(await activate({bundle:'old.json',backup:'next.json',revision:rollback.revision})).applied,true);
      assert.equal(await readFile(lock,'utf8'),before);
    }
  }
});

// integration feature: mcpTools/project_tools
// feature: toolKeys/inject
test('project_tools exposes offline signatures without importing code or forwarding project details',async t=>{
  const {client,dir,env}=await setup(t);
  const input={version:1,tools:{
    shop:{module:'private.mjs',functions:{buy:{parameters:['sku'],description:'do-not-show',ai:true}}},
    stock:{mcp:'local'},
    warehouse:{mcp:'local',functions:{guide:{resource:'stock://do-not-show/guide'}}},
    widget:{module:'private.mjs',class:'Cart',inject:['page'],functions:{count:{ai:true}}}
  },mcp:{servers:{local:{command:'do-not-show',env:{PRIVATE:'do-not-show'}}}},
    scenarios:{demo:{steps:[{call:'shop.buy',with:{sku:'do-not-show'}}]}}};
  await writeFile(join(dir,'private.mjs'),"import fs from 'node:fs';fs.writeFileSync('called','x');");
  await writeFile(join(dir,'demo.yaml'),JSON.stringify(input));
  const call=path=>client.callTool({name:'project_tools',arguments:{path}});
  const result=await call('demo.yaml');
  assert.equal(result.isError,undefined);
  assert.doesNotMatch(JSON.stringify(result),/do-not-show|private.mjs/);
  const inventory=body(result);
  assert.equal(inventory.connected,false);
  assert.deepEqual(inventory.tools[0].methods,[{name:'shop.buy',parameters:['sku'],ai:true,aiPhases:['compile','runtime']}]);
  assert.equal(inventory.tools[1].source,'mcp-stdio');
  assert.equal(inventory.tools[1].dynamic,true);
  assert.deepEqual(inventory.tools[2].methods,[{name:'warehouse.guide',parameters:[],resource:true,ai:false,aiPhases:[]}]);
  assert.deepEqual(inventory.tools[3].methods[0].aiPhases,['runtime']);
  const {inspectJourneyTools}=await import('@maxoperf/miniperf');
  assert.deepEqual(inventory,inspectJourneyTools(JSON.stringify(input)));
  const cli=(...flags)=>promisify(execFile)(process.execPath,['dist/cli.js','project','tools',join(dir,'demo.yaml'),...flags],{timeout:15000,env});
  assert.deepEqual(JSON.parse((await cli('--json')).stdout),inventory);
  assert.match((await cli()).stdout,/widget.count.*AI eligible \(runtime\)/);
  await assert.rejects(readFile(join(dir,'called')),{code:'ENOENT'});
  assert.equal((await call('escape/secret.yml')).isError,true);
  await writeFile(join(dir,'tunnel.yaml'),await readFile('examples/api/journey/mcp-tunnel.yaml'));
  const bound=body(await call('tunnel.yaml'));
  assert.equal(bound.connected,false);
  assert.equal(bound.tools[0].source,'mcp-tunnel');
  assert.doesNotMatch(JSON.stringify(bound),/warehouse|\/mcp/);
  input.tools.shop.module=42;
  await writeFile(join(dir,'invalid.yaml'),JSON.stringify(input));
  const bad=await call('invalid.yaml');
  assert.equal(bad.isError,true);
  assert.doesNotMatch(JSON.stringify(bad),/do-not-show|private.mjs/);
});

test('agent previews future calls without starting the server or publishing a lock',async t=>{
  const {client,dir}=await setup(t);
  const path='inventory.yaml';
  const example=join(process.cwd(),'examples','api','journey');
  await writeFile(join(dir,path),await readFile(join(example,path)));
  await writeFile(join(dir,'warehouse.mjs'),"import fs from 'node:fs'; fs.writeFileSync(new URL('started',import.meta.url),'yes');");
  const reply=await client.callTool({name:'journey_compile',arguments:{path}});
  assert.equal(reply.isError,undefined);
  assert.equal(body(reply).scenarios[0].steps,4);
  assert.doesNotMatch(JSON.stringify(reply),/book|lookup/);
  for(const name of ['started','inventory.lock.yaml'])
    await assert.rejects(readFile(join(dir,name)),{code:'ENOENT'});
});

test('validation and previews expose both action coordinates without paths or payloads',async t=>{
  const {client,dir}=await setup(t);
  const path='test.yml';
  const content='scenarios:\n  main:\n    steps:\n      - use: ./private.yaml\n';
  await writeFile(join(dir,path),content);
  await writeFile(join(dir,'private.yaml'),'steps:\n  - go: PRIVATE\n    click: SECRET\n');
  const validate=body(await client.callTool({name:'project_validate',arguments:{path}}));
  const preview=body(await client.callTool({name:'project_preview',arguments:{path,content:
    content.replace('use: ./private.yaml','go: PRIVATE\n        click: SECRET')}}));
  for (const [result,source,line,column] of [[validate,'flow',3,5],[preview,'project',5,9]]) {
    assert.equal(result.valid,false);
    assert.equal(result.previewId,undefined);
    assert.deepEqual(result.diagnostics,[{code:'conflicting_actions',source,line,column,
      first:{line:line-1,column},message:'click conflicts with go. Write each action as a separate step.'}]);
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE|SECRET|test.yml|miniperf-mcp/i);
  }
});

test('guidance corrections point to the owning YAML key without disclosing file or prompt data',async t=>{
  const {client,dir}=await setup(t);
  const path='test.yml';
  const content='scenarios:\n  main:\n    steps:\n      - use: ./private.yaml\n';
  await writeFile(join(dir,path),content);
  await writeFile(join(dir,'private.yaml'),'steps:\n  - ai:\n      instructions: SECRET\n');
  const validate=body(await client.callTool({name:'project_validate',arguments:{path}}));
  const preview=body(await client.callTool({name:'project_preview',arguments:{path,content:
    content.replace('use: ./private.yaml','ai: PRIVATE\n        directive: SECRET')}}));
  for (const [result,source,line,column] of [[validate,'flow',3,7],[preview,'project',5,9]]) {
    assert.equal(result.valid,false);
    assert.equal(result.previewId,undefined);
    const [diagnostic]=result.diagnostics;
    assert.equal(diagnostic.code,'invalid_guidance');
    assert.deepEqual([diagnostic.source,diagnostic.line,diagnostic.column],[source,line,column]);
    assert.match(diagnostic.message,source==='flow'?/instruction.*goal/:/directives.*list/);
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE|SECRET|test.yml|miniperf-mcp/i);
  }
});

// feature: errorCodes/invalid_step_action
test('planning and authoring reject unknown journey actions before approval without compiling AI',async t=>{
  const {planJourney}=await import('../dist/index.js');
  const {client,dir,env}=await setup(t);
  const path='test.yml', file=join(dir,path), flow=join(dir,'private.yaml');
  const call=(name,args={})=>client.callTool({name,arguments:{path,...args}});
  const content='scenarios:\n  main:\n    steps:\n      - ai: Decide what to click\n      - use: ./private.yaml\n';
  const actions=step=>'steps:\n  - repeat: 1\n    do:\n      - '+step+'\n';
  await writeFile(file,content);
  await writeFile(flow,actions('action: PRIVATE'));
  const invalid=body(await call('project_validate'));
  assert.equal(invalid.valid,false);
  assert.equal(invalid.diagnostics[0].code,'invalid_step_action');
  assert.doesNotMatch(JSON.stringify(invalid),/PRIVATE|test.yml|miniperf-mcp/i);
  assert.throws(()=>planJourney(file),/Expected exactly one step action/);
  const cli=(...args)=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),...args],{cwd:dir,env});
  await assert.rejects(cli('assistant','author','--file',path),error=>{
    assert.equal(error.code,1);
    assert.deepEqual(JSON.parse(error.stdout).validation,invalid);
    return true;
  });
  const previewStep=step=>call('project_preview',{content:content.replace('use: ./private.yaml',step)}).then(body);
  // The same expanded control path must reject a malformed call before granting approval.
  await writeFile(flow,actions('call: {name: PRIVATE}'));
  const malformed=body(await call('project_validate'));
  assert.equal(malformed.diagnostics[0].code,'invalid_step_action');
  assert.match(malformed.diagnostics[0].message,/namespace.method/);
  assert.doesNotMatch(JSON.stringify(malformed),/PRIVATE|test.yml|miniperf-mcp/i);
  assert.deepEqual(await previewStep('call: [PRIVATE]'),malformed);
  assert.throws(()=>planJourney(file),/call requires/);
  await assert.rejects(cli('plan',path,'--json'),/call requires/);
  await writeFile(flow,actions('action: PRIVATE'));
  const conflict=await previewStep('{repeat: 2, action: click, do: [{pauseFor: 1s}]}');
  assert.equal(conflict.valid,false);
  assert.equal(conflict.diagnostics[0].code,'conflicting_actions');
  assert.equal(conflict.previewId,undefined);
  const payload=await previewStep('request: {url: "http://127.0.0.1/", json: {steps: [{action: custom, click: true}]}}');
  assert.equal(payload.valid,true);
  const typo=content.replace('use: ./private.yaml','clik: SECRET');
  const rejected=body(await call('project_preview',{content:typo}));
  assert.deepEqual(rejected,invalid);
  assert.equal((await call('project_create',{path:'new.yaml',content:typo})).isError,true);
  await assert.rejects(readFile(join(dir,'new.yaml')),{code:'ENOENT'});
  await assert.rejects(cli('plan',path,'--json'),/Expected exactly one step action/);

  const draft=content+'      - pause-for: 1s\n';
  await writeFile(flow,actions('action: click'));
  const review=body(await call('project_preview',{content:draft}));
  assert.equal(review.valid,true);
  const apply=({baseDigest,previewId})=>call('project_apply',{content:draft,baseDigest,previewId,confirmed:true});
  await writeFile(flow,actions('clik: SECRET'));
  assert.equal((await apply(review)).isError,true);
  assert.equal(await readFile(file,'utf8'),content);
  await writeFile(flow,actions('pauseFor: 1s'));
  assert.equal(body(await apply(body(await call('project_preview',{content:draft})))).applied,true);
  assert.equal(await readFile(file,'utf8'),draft);
  assert.equal(body(await call('project_validate')).valid,true);
  assert.equal(planJourney(file)[0].steps,3);
  const authored=await cli('assistant','author','--file',path);
  assert.equal(JSON.parse(authored.stdout).validation.valid,true);
  assert.equal((await readdir(dir)).some(name=>name.includes('.lock.')),false);
});

// integration feature: errorCodes/invalid_runtime_action
test('agent rejects an invalid action in inherited runtime mode before granting a preview',async t=>{
  const {client,dir}=await setup(t);
  const path='test.yml';
  const content='scenarios:\n  main:\n    ai: {mode: runtime}\n    steps:\n      - ai: {instruction: PRIVATE, action: invalid}\n';
  await writeFile(join(dir,path),content);
  for(const [name,args] of [['project_validate',{path}],['project_preview',{path,content}]]){
    const result=body(await client.callTool({name,arguments:args}));
    assert.equal(result.valid,false);
    assert.equal(result.previewId,undefined);
    assert.equal(result.diagnostics[0].code,'invalid_runtime_action');
    assert.match(result.diagnostics[0].message,/act, assert, type or read/);
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE|test.yml|miniperf-mcp/i);
  }
});

test('native HTTP export through stdio exposes counts and filenames without disclosing project data',async t=>{
  const yamlOnly=['jmeter','locust','gatling'];
  const engines=['k6',...yamlOnly];
  const {client,dir}=await setup(t);
  const path='api.yaml';
  const yaml=(await readFile('site/guides/native-api.md','utf8')).split('```yaml\n')[1].split('```')[0];
  await writeFile(join(dir,path),yaml);
  const preview=(executor,extra={})=>client.callTool({name:'journey_compile',arguments:{path,executor,...extra}});
  for(const name of engines){
    const result=body(await preview(name));
    assert.equal(result.executor,name);
    assert.equal(result.requests,6);
    assert.equal(result.runtimeCalls,6);
    assert.ok(result.files.length>=2);
    assert.doesNotMatch(JSON.stringify(result),/books|atlas|delivery|127\.0\.0\.1/);
  }
  for(const args of [{scenario:'books'},{frozen:true},{path:'../api.yaml'}])
    assert.equal((await preview('k6',args)).isError,true);
  for(const engine of engines){
    const rejected=await preview(engine,{portable:true});
    assert.equal(rejected.isError,true);
    assert.doesNotMatch(JSON.stringify(rejected),/books|atlas|delivery|127\.0\.0\.1/);
  }
  await writeFile(join(dir,path),yaml.split('      - id: available')[0]);
  assert.deepEqual(body(await preview('k6',{portable:true})).files,['load.yaml','main.js']);
  for(const executor of yamlOnly){
    assert.deepEqual(body(await preview(executor,{portable:true})),{
      preview:true,executor,users:2,iterations:3,requests:6,runtimeCalls:0,files:['load.yaml']
    });
  }
  const missing=await preview(undefined,{portable:true});
  assert.equal(missing.isError,true);
  assert.equal(body(missing).error,'Use portable with executor k6, jmeter, locust or gatling.');
  await assert.rejects(readFile(join(dir,'load.yaml')),{code:'ENOENT'});
  await writeFile(join(dir,path),JSON.stringify({version:1,execution:[{executor:'http',scenario:'books',iterations:5}],
    scenarios:{books:{steps:[{ai:'GET https://example.org/items and expect 200'}]}}}));
  const planned=body(await preview('k6'));
  assert.equal(planned.compileCalls,1);
  assert.equal(planned.requests,5);
  assert.equal(planned.runtimeCalls,0);
  assert.ok(planned.files.includes('reviewed.yaml'));
  assert.doesNotMatch(JSON.stringify(planned),/example\.org|items|books/);
  for(const executor of yamlOnly){
    assert.deepEqual(body(await preview(executor,{portable:true})),{
      preview:true,executor,users:1,iterations:5,requests:5,runtimeCalls:0,compileCalls:1,
      files:['load.yaml','reviewed.yaml']
    });
  }
  await writeFile(join(dir,path),yaml.replace('status: 200','privateInput: 200'));
  const failed=await preview('jmeter');
  assert.equal(failed.isError,true);
  assert.doesNotMatch(JSON.stringify(failed),/privateInput/);
});

test('native MCP preview counts hosted assertions without disclosing their instructions',async t=>{
  const {client,dir}=await setup(t);
  const path='api.yaml';
  const content=`version: 1
execution:
  - executor: http
    scenario: orders
scenarios:
  orders:
    steps:
      - request: {url: 'https://example.org/orders', status: 200}
      - ai:
          mode: compiled
          action: assert
          instruction: Is this order confirmed?
          directives: ["Compare the JSON field $.status to the string confirmed."]
`;
  await writeFile(join(dir,path),content);
  const check=()=>client.callTool({name:'journey_compile',arguments:{path,executor:'k6'}});
  // An English check is not compiled for another executor; the explicit status check on the request still exports.
  const refused=await check();
  assert.equal(refused.isError,true);
  assert.match(body(refused).error,/^Cannot export HTTP plan\./);
  assert.match(body(refused).error,/cannot be compiled for --executor\. Write it as an explicit check/);
  assert.doesNotMatch(body(refused).error,/confirmed|example\.org|orders/);
  await writeFile(join(dir,path),content.slice(0,content.indexOf('      - ai:'))
    );
  const result=await check();
  assert.equal(result.isError,undefined);
  const preview=body(result);
  assert.equal(preview.requests,1);
  assert.equal(preview.runtimeCalls,0);
  assert.doesNotMatch(JSON.stringify(preview),/confirmed|example\.org|orders/);
});

test('agent compares local correlation metadata without exposing recordings or following links',async t=>{
  const {client,dir}=await setup(t);
  const {replayFormats}=await import('@maxoperf/miniperf');
  const caps=JSON.parse((await client.readResource({uri:'miniperf://capabilities'})).contents[0].text);
  assert.deepEqual(caps.replayFormats,replayFormats());
  const path='lookup.yaml',correlate='visits.json';
  await writeFile(join(dir,path),`version: 1
execution: [{executor: http, scenario: books}]
scenarios:
  books:
    steps:
      - {id: first, request: {url: 'https://books.test/new', status: 303}}
      - {id: second, request: {url: 'https://books.test/lookup', status: 200}}
`);
  const visits=['captureOne','captureTwo'].map(book=>[
    {id:'first',url:'https://books.test/new',status:303,body:JSON.stringify({book}),
      responseHeaders:{Location:'/privatePath?ref=order-'+book,'X-Receipt-Id':'receipt-'+book,'Set-Cookie':'user=privateCookie'}},
    {id:'second',url:'https://books.test/lookup?item='+book+'&ref=receipt-'+book+'&order=order-'+book,status:200,body:'{}'}
  ]);
  await writeFile(join(dir,correlate),JSON.stringify(visits));
  const call=extra=>client.callTool({name:'journey_compile',arguments:{path,correlate,...extra}});
  const report=body(await call({}));
  assert.deepEqual(report.candidates.map(c=>c.path),['$.book','header:x-receipt-id','location:ref']);
  assert.doesNotMatch(JSON.stringify(report),/books\.test|captureOne|captureTwo|privateCookie|Set-Cookie|privatePath/i);
  for(const [format,type] of [['form','application/x-www-form-urlencoded'],['text','text/plain']]){
    const rows=visits.map(([first,second])=>[
      {...first,body:'book='+JSON.parse(first.body).book,responseHeaders:{'Content-Type':type}},second,
    ]);
    await writeFile(join(dir,correlate),JSON.stringify(rows));
    const typed=body(await call({}));
    assert.deepEqual(typed.candidates.map(c=>c.path),[format+':book']);
    assert.doesNotMatch(JSON.stringify(typed),/books\.test|captureOne|captureTwo/);
  }
  await writeFile(join(dir,correlate),JSON.stringify(visits));
  for(const extra of [{executor:'k6'},{correlate:'escape/secret.yml'},{frozen:true}])
    assert.equal((await call(extra)).isError,true);
  await writeFile(join(dir,correlate),JSON.stringify(visits).replace('"id":"first"','"id":"wrong","id":"first"'));
  assert.equal((await call({})).isError,true);
});

// integration feature: mcpTools/journey_compile
test('journey_compile expands shared HTTP steps for native export and recording review without exposing dependencies',async t=>{
  const {client,dir}=await setup(t);
  const root=join(dir,'private-suite');
  await mkdir(root);
  const path='private-suite/orders.yaml',correlate='private-suite/recordings.json';
  const project=`version: 1
execution: [{executor: http, scenario: confidential, concurrency: 2, iterations: 3}]
scenarios:
  confidential:
    steps:
      - {id: order, use: ./internal-flow.yaml, with: {site: 'https://private.test'}}
      - {id: lookup, request: {url: 'https://private.test/lookup', status: 200}}
`;
  const flow=`parameters: {site: string}
directives: [Internal guidance]
steps:
  - {id: create, request: {method: POST, url: '\${site}/new', status: 201}}
  - {id: verify, ai: {mode: runtime, action: assert, instruction: 'Internal decision'}}
`;
  const visits=['captureOne','captureTwo'].map(item=>[
    {id:'order.create',url:'https://private.test/new',status:201,body:JSON.stringify({item})},
    {id:'lookup',url:'https://private.test/lookup?ref='+item,status:200,body:'{}'}
  ]);
  const dependency=join(root,'internal-flow.yaml');
  await writeFile(join(dir,path),project);
  await writeFile(dependency,flow);
  await writeFile(join(dir,correlate),JSON.stringify(visits));
  const preview=async args=>{
    const reply=await client.callTool({name:'journey_compile',arguments:{path,...args}});
    const wire=JSON.stringify(reply);
    assert.doesNotMatch(wire,/miniperf-mcp-|miniperf-outside-/);
    assert.doesNotMatch(wire,/private-suite|internal-flow|private\.test|captureOne|captureTwo|confidential|internal guidance|internal decision|\.ya?ml:[0-9]/i);
    return reply;
  };
  assert.deepEqual(body(await preview({executor:'k6'})),{
    preview:true,executor:'k6',users:2,iterations:3,requests:12,runtimeCalls:6,
    files:['main.js','runtime.js','reviewed.yaml']
  });
  const report=body(await preview({correlate}));
  assert.match(report.digest,/^[0-9a-f]{64}$/);
  assert.equal(report.candidates.length,1);
  const [{id}]=report.candidates;
  assert.match(id,/^c-[0-9a-f]{64}$/);
  assert.deepEqual(report,{preview:true,version:1,digest:report.digest,candidates:[
    {id,producer:'order.create',path:'$.item',consumer:'lookup',parameter:'ref',ambiguous:false,evidence:report.candidates[0].evidence,alternatives:[]}
  ]});
  assert.deepEqual((await readdir(root)).sort(),['internal-flow.yaml','orders.yaml','recordings.json']);
  assert.equal(await readFile(join(dir,path),'utf8'),project);
  assert.equal(await readFile(dependency,'utf8'),flow);

  assert.equal((await preview({executor:'k6',portable:true})).isError,true);
  await writeFile(dependency,flow.split('  - {id: verify')[0]);
  assert.deepEqual(body(await preview({executor:'k6',portable:true})),{
    preview:true,executor:'k6',users:2,iterations:3,requests:12,runtimeCalls:0,
    files:['load.yaml','main.js','reviewed.yaml']
  });
  assert.equal(await readFile(join(dir,correlate),'utf8'),JSON.stringify(visits));

  // Neither preview may reuse a previous expansion or disclose a failed dependency path.
  for(const broken of ['steps: [{use: ./internal-flow.yaml}]','steps: [{use: ../escape/secret.yml}]','steps: [']){
    await writeFile(dependency,broken);
    for(const args of [{executor:'k6'},{correlate}])assert.equal((await preview(args)).isError,true);
  }
  await rm(dependency);
  await writeFile(join(root,'other.yaml'),flow);
  await symlink('other.yaml',dependency);
  for(const args of [{executor:'k6'},{correlate}])assert.equal((await preview(args)).isError,true);
  await rm(dependency);
  for(const args of [{executor:'k6'},{correlate}])assert.equal((await preview(args)).isError,true);
  await writeFile(dependency,flow);
  assert.equal((await preview({executor:'k6',path:'private-suite/missing.yaml'})).isError,true);
  assert.equal((await preview({correlate:'private-suite/missing.json'})).isError,true);
});

// feature: cliFlags/accept-correlation cliFlags/approve-correlation
test('indexed correlation metadata from stdio can be approved by CLI without exposing recorded orders',async t=>{
  const {client,dir,env}=await setup(t);
  const path='orders.yaml',correlate='visits.json';
  await writeFile(join(dir,path),`version: 1
execution: [{executor: http, scenario: shop}]
scenarios:
  shop:
    steps:
      - {id: list, request: {url: 'https://orders.test/list', status: 200}}
      - {id: lookup, request: {url: 'https://orders.test/lookup', status: 200}}
`);
  const visits=['recordedFirst','recordedSecond'].map(id=>[
    {id:'list',url:'https://orders.test/list',status:200,body:JSON.stringify({orders:[{id},{id:'ignoredValue'}]})},
    {id:'lookup',url:'https://orders.test/lookup?ref='+id,status:200,body:'{}'}
  ]);
  await writeFile(join(dir,correlate),JSON.stringify(visits));
  const result=await client.callTool({name:'journey_compile',arguments:{path,correlate}});
  const captures=/recordedFirst|recordedSecond|ignoredValue/;
  assert.doesNotMatch(JSON.stringify(result),captures);
  assert.doesNotMatch(JSON.stringify(result),/orders\.test|miniperf-mcp-/);
  const {digest,candidates}=body(result);
  assert.equal(candidates.length,1);
  const [{id}]=candidates;
  assert.match(candidates[0].evidence,/^[0-9a-f]{64}$/);
  assert.deepEqual(candidates,[{id,producer:'list',path:'$.orders[0].id',consumer:'lookup',parameter:'ref',ambiguous:false,evidence:candidates[0].evidence,alternatives:[]}]);
  const {stdout,stderr}=await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'compile',path,
    '--correlate',correlate,'--approve-correlation',digest,'--accept-correlation',id,'--output','approved','--json'],
    {cwd:dir,timeout:15000,env});
  assert.doesNotMatch(stdout+stderr,captures);
  assert.deepEqual(JSON.parse(stdout).ids,[id]);
  const approved=await readFile(join(dir,'approved/api.yaml'),'utf8');
  assert.doesNotMatch(approved,captures);
  assert.ok(approved.includes('$.orders[0].id'));
});

// integration feature: mcpTools/monitor_replay
test('monitor_replay returns aggregate verdicts only from one local workspace recording', async t => {
  const {client,dir}=await setup(t);
  const tool=(await client.listTools()).tools.find(tool=>tool.name==='monitor_replay');
  assert.equal(tool?.annotations?.readOnlyHint,true);
  assert.equal(tool.annotations.openWorldHint,false);
  const call=(path,extra={})=>client.callTool({name:'monitor_replay',arguments:{path,...extra}});
  const path='PRIVATE-recording.json';
  const file=join(dir,path);
  const scope={source:'PRIVATE-queue',metric:'PRIVATE-lag'};
  const record=async (events,criteria,other={})=>{
    const data={version:1,endMs:2000,services:[{module:'monitoring',criteria,...other}],events};
    await writeFile(file,JSON.stringify(data));
  };
  const criterion={...scope,above:'1s'};
  const warning={...criterion,policy:'warn'};
  const sample=value=>({service:0,sample:{...scope,ts:1,value,unit:'milliseconds'}});
  const summary=async expected=>{
    const before=await readFile(file,'utf8');
    const reply=await call(path);
    assert.ok(!reply.isError);
    assert.deepEqual(body(reply),{exitCode:0,observations:1,gaps:0,checks:1,failed:0,warnings:0,unavailable:0,...expected});
    assert.equal(await readFile(file,'utf8'),before);
  };
  await record([sample(1000)],[criterion]);
  await summary({});
  await record([sample(1001)],[warning]);
  await summary({warnings:1});
  await record([sample(1001)],[criterion,warning]);
  await summary({exitCode:3,checks:2,failed:1,warnings:1});
  await record([{service:0,gap:scope}],[criterion]);
  await summary({exitCode:3,observations:0,gaps:1,failed:1,unavailable:1});

  await symlink(file,join(dir,'link.json'));
  await symlink(dir,join(dir,'internal'));
  for(const name of ['.',file,'link.json','internal/'+path,'escape/secret.yml','../'+path,'PRIVATE-missing']){
    const result=await call(name);
    assert.equal(result.isError,true);
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE|secret\.yml/);
  }
  assert.equal((await call(path,{includeDetails:true})).isError,true);
  await link(file,join(dir,'hardlink.json'));
  assert.equal((await call('hardlink.json')).isError,true);
  await rm(join(dir,'hardlink.json'));
  await record([sample(1001)],[criterion],{command:[{command:[process.execPath,'-e','process.exit(1)']}]});
  assert.equal((await call(path)).isError,true);
  await writeFile(file,'PRIVATE-malformed');
  const malformed=await call(path);
  assert.equal(malformed.isError,true);
  assert.doesNotMatch(JSON.stringify(malformed),/PRIVATE/);
});

test('offline CLI, SDK and MCP report trust and transport effects without running project code',async t=>{
  const {client,dir,env}=await setup(t);
  const {inspectJourneyTools}=await import('@maxoperf/miniperf');
  const marker=join(dir,'opened');
  await writeFile(join(dir,'private.mjs'),"import fs from 'node:fs';fs.writeFileSync(new URL('opened',import.meta.url),'yes');");
  const resource={resource:'stock://hidden/guide'};
  const headers={'X-Private-Header':'hidden-header-value'};
  const input={tools:{
    direct:'./private.mjs',
    page:{package:'hidden-package',class:'Cart',inject:['page']},
    cli:{command:process.execPath,args:['private.mjs']},
    script:{python:'hidden.py'},
    api:{http:'https://hidden.invalid',headers},
    child:{mcp:'local'},
    remote:{mcp:'web',functions:{lookup:resource}},
    route:{mcp:'bound',functions:{lookup:resource}}
  },mcp:{servers:{
    local:{command:process.execPath,args:['private.mjs'],env:{HIDDEN:'hidden-value'}},
    web:{url:'https://hidden.invalid/mcp',headers,expectedVersion:'1'},
    bound:{tunnel:'hiddenAlias',path:'/hidden','expected-version':'1'}
  }},scenarios:{demo:{steps:[{call:'route.lookup'}]}}};
  const text=JSON.stringify(input);
  const file=join(dir,'tools.yaml');
  await writeFile(file,text);
  const inventory=inspectJourneyTools(text);
  const agent=body(await client.callTool({name:'project_tools',arguments:{path:'tools.yaml'}}));
  const {stdout,stderr}=await promisify(execFile)(process.execPath,['dist/cli.js','project','tools',file,'-json'],{timeout:15000,env});
  assert.deepEqual(JSON.parse(stdout),inventory);
  assert.deepEqual(agent,inventory);
  assert.doesNotMatch(stdout+stderr,/hidden|private|\.mjs|\/mcp/i);
  await assert.rejects(readFile(marker),{code:'ENOENT'});
  assert.equal(inventory.connected,false);
  const expected={
    direct:['module','load-module'],
    page:['package','load-module','page-access'],
    cli:['command','start-process'],
    script:['python','start-process'],
    api:['http','http-request','configured-headers'],
    child:['mcp-stdio','start-process','configured-env'],
    remote:['mcp-http','http-request','configured-headers'],
    route:['mcp-tunnel','http-request','tunnel-binding']
  };
  assert.equal(inventory.tools.length,Object.keys(expected).length);
  for(const {namespace,source,effects,permissions} of inventory.tools){
    assert.deepEqual([source,...effects],expected[namespace]);
    assert.deepEqual(permissions,{
      localExecution:'trust-tools',
      connectedDiscovery:source.startsWith('mcp-')?'trust-tools':'unsupported',
      managedExecution:namespace==='route'?'resource-review-required':'unsupported'
    });
  }
});

test('MCP preview preserves explicit per-browser concurrency on a repeated scenario',async t=>{
  const {client}=await setup(t);
  const content=`execution:
  - {scenario: books, browser: chrome, concurrency: 3}
  - {scenario: books, browser: firefox}
scenarios:
  books:
    steps: [{go: "https://books.example/"}]
`;
  const result=body(await client.callTool({name:'project_preview',arguments:{path:'test.yml',content}}));
  assert.deepEqual(result.plan.scenarios.map(s=>[s.browsers,s.concurrency]),[[['chrome'],3],[['firefox'],1]]);
});

for (const [prefix,mode] of [['@auto ','auto'],['@compiled ','compiled'],['@onrun ','compile-on-run'],['@runtime ','runtime'],['',undefined]]) {
  test(`MCP validates imported condition with ${mode ?? 'default'} mode`,async t=>{
    const {dir,client}=await setup(t);
    const {importAIInstructions}=await import('@maxoperf/miniperf');
    const {parse}=await import('yaml');
    const source=prefix+'If the order is confirmed:\n  Click continue';
    const yaml=importAIInstructions(source).yaml;
    await writeFile(join(dir,'condition.yaml'),yaml);
    const response=await client.callTool({name:'project_validate',arguments:{path:'condition.yaml'}});
    assert.equal(response.isError,undefined);
    assert.equal(body(response).valid,true);
    const condition=parse(await readFile(join(dir,'condition.yaml'),'utf8')).scenarios.main.steps[0].steps[0].if;
    assert.equal(condition.ai,'the order is confirmed');
    assert.equal(condition.mode,mode);
  });
}

test('MCP frozen compilation accepts a typed rule and rejects stale source',async t=>{
  const {dir,client}=await setup(t);
  const {compileJourney}=await import('@maxoperf/miniperf');
  const file=join(dir,'shop.yaml');
  const write=question=>writeFile(file,JSON.stringify({execution:[{scenario:'shop',executor:'http'}],scenarios:{shop:{steps:[
    {request:{url:'https://shop.example/status'}},{if:{ai:question,mode:'compiled'},then:[]}
  ]}}}));
  await write('Is the order confirmed?');
  const predicate={version:1,domain:'http',cases:[{test:{kind:'status',equals:200},value:true}]};
  await compileJourney(file,{signal:t.signal,compileProvider:{compilePredicate:async()=>({kind:'compiled',predicate})}});
  assert.match(await readFile(join(dir,'shop.lock.yaml'),'utf8'),/status/);
  const check=()=>client.callTool({name:'journey_compile',arguments:{path:'shop.yaml',frozen:true}});
  const fresh=await check();
  assert.equal(fresh.isError,undefined,JSON.stringify(fresh));
  assert.equal(body(fresh).frozen,true);
  await write('Is the order shipped?');
  const stale=await check();
  assert.equal(stale.isError,true);
  assert.match(JSON.stringify(stale),/stale/i);
});
