// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm,access} from 'node:fs/promises';
import {join} from 'node:path';
import {parse,stringify} from 'yaml';
import {compileJourney,freezeJourney,previewJourneyFreeze,previewJourneyBundle,planJourney,runJourney} from '@maxoperf/miniperf';

async function fixture(t){
  const dir=await mkdtemp(join(process.cwd(),'.freeze-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'shop.yaml'),flow=join(dir,'check.yaml'),lock=join(dir,'shop.lock.yaml'),output=join(dir,'reviewed');
  const signal=AbortSignal.timeout(30000);
  const steps=[{id:'one',use:'./check.yaml'},{id:'two',use:'./check.yaml'}];
  await writeFile(file,stringify({directives:['Use receipt'],scenarios:{shop:{steps}}}));
  await writeFile(flow,stringify({steps:[{id:'line',ai:{mode:'compile-on-run',action:['assertText','assert-text'],instruction:'Review private totals'}}]}));
  let n=0;
  const compileProvider={compile:async()=>[
    {assertText:{css:'#total'+(++n),expected:'First'}},
    {assertText:{locators:[{by:'id',value:'old'},{by:'css',value:'.amount'}],expected:'Second'}}
  ]};
  await compileJourney(file,{signal,compileProvider});
  return {file,output,flow,lock,signal,compileProvider};
}

test('freeze binds the reviewed lock per flow invocation without changing the editable original',async t=>{
  const {file,output,signal}=await fixture(t);
  const before=previewJourneyBundle(file);
  const preview=await previewJourneyFreeze(file);
  assert.equal(preview.revision,before.revision);
  assert.equal(preview.instructions,2);
  assert.equal(preview.actions,4);
  assert.doesNotMatch(JSON.stringify(preview),/private totals|#total/);
  assert.deepEqual(await freezeJourney(file,output,preview.revision),preview);
  const pinned=join(output,preview.entry);
  assert.equal(previewJourneyBundle(pinned).revision,preview.frozenRevision);
  const steps=parse(await readFile(pinned,'utf8')).scenarios.shop.steps;
  assert.deepEqual(steps.map(s=>s.ai.compiled[0].assertText.css),['#total1','#total2']);
  for(const step of steps){
    assert.equal(step.ai.mode,'frozen');
    assert.equal(step.ai.compiled[1].assertText.locators.length,2);
    assert.deepEqual(step.ai.directives,['Use receipt']);
  }
  assert.equal(planJourney(pinned,{explain:true})[0].resolution[0].compiled,'active');
  await compileJourney(pinned,{signal,frozen:true});
  await assert.rejects(compileJourney(file,{signal,frozen:true}),/fresh compilation/);
  assert.deepEqual(previewJourneyBundle(file),before);
  await assert.rejects(freezeJourney(file,output,preview.revision),/exists/);
});

test('rejects stale approvals, dependency drift and incomplete or damaged locks before writing',async t=>{
  const {file,flow,output,signal,lock,compileProvider}=await fixture(t);
  const {revision}=await previewJourneyFreeze(file);
  await compileJourney(file,{signal,compileProvider});
  await assert.rejects(freezeJourney(file,output,revision),/revision/i);
  const source=await readFile(flow,'utf8');
  await writeFile(flow,source+'\n# edited');
  await assert.rejects(previewJourneyFreeze(file),/drift|stale/);
  await writeFile(flow,source);
  await writeFile(lock,(await readFile(lock,'utf8')).replace('First','Changed'));
  await assert.rejects(previewJourneyFreeze(file),/lock/);
  await rm(lock);
  await assert.rejects(previewJourneyFreeze(file),/missing|lock/);
  await assert.rejects(access(output),{code:'ENOENT'});
});

test('a pinned copy passes archive inspection and Chrome replays both checks without inference',
  {skip:!process.env.MINIPERF_TEST_CHROME,timeout:45000},async t=>{
  const {createServer}=await import('node:http');
  const {libraryRequest}=await import('../examples/api/journey/server.mjs');
  const {packJourney,inspectFrozenJourneyBundle}=await import('@maxoperf/miniperf');
  let traffic=0,calls=0;
  const server=createServer((req,res)=>{if(req.url==='/record')traffic++;libraryRequest(req,res);});
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>{server.closeAllConnections();server.close();});
  const dir=await mkdtemp(join(process.cwd(),'.freeze-live-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'miniperf.yaml'),output=join(dir,'copy'),archive=join(dir,'review.json');
  const project=parse(await readFile(new URL('../examples/api/journey/compile-on-run.yaml',import.meta.url),'utf8'));
  project.scenarios.reserve.steps[0].go='http://127.0.0.1:'+server.address().port+'/record';
  project.browser={executablePath:process.env.MINIPERF_TEST_CHROME};
  await writeFile(file,stringify(project));
  const signal=t.signal;
  await compileJourney(file,{signal,compileProvider:{async compile(){
    calls++;
    return [{click:{css:'#reserve'}},{assertText:{locators:[{by:'id',value:'previous'},{by:'css',value:'#status'}],expected:'Reserved'}},
      {assertText:{css:'button#reserve',expected:'Reserve book'}}];
  }}});
  const preview=await previewJourneyFreeze(file);
  const {entry,frozenRevision}=await freezeJourney(file,output,preview.revision);
  const copy=join(output,entry);
  await packJourney(copy,archive,frozenRevision);
  const checked=await inspectFrozenJourneyBundle(archive,frozenRevision);
  assert.equal(checked.plan.users,1);
  assert.equal(traffic,0);
  const labels=[];
  await assert.rejects(runJourney(copy,{signal,frozen:true,directory:join(dir,'denied')}),/trust-tools/);
  assert.equal(traffic,0);
  const result=await runJourney(copy,{signal,projectRevision:frozenRevision,frozen:true,trustTools:true,
    sample:event=>labels.push(event.stepLabel),directory:join(dir,'result')});
  assert.equal(result.failed,0);
  assert.equal(result.completed,1);
  assert.deepEqual(labels.filter(label=>label?.startsWith('receipt.')),['receipt.1','receipt.2','receipt.3']);
  assert.equal(traffic,1);
  assert.equal(calls,1);
});

test('retains runtime guidance and the inactive alternative without running it',async t=>{
  const {file,output,signal,compileProvider}=await fixture(t);
  const doc=parse(await readFile(file,'utf8'));
  const twin=[{click:{css:'#saved'}}];
  doc.scenarios.shop.steps.push({id:'later',ai:{mode:'runtime',action:'act',
    instruction:'Review the page',directives:['Stay here'],compiled:twin}});
  await writeFile(file,stringify(doc));
  await compileJourney(file,{signal,compileProvider});
  const {revision}=await previewJourneyFreeze(file);
  const {entry}=await freezeJourney(file,output,revision);
  const pinned=join(output,entry);
  const step=parse(await readFile(pinned,'utf8')).scenarios.shop.steps.at(-1);
  assert.equal(step.ai.mode,'runtime');
  assert.deepEqual(step.ai.directives,['Use receipt','Stay here']);
  assert.deepEqual(step.ai.compiled,twin);
  assert.equal(planJourney(pinned,{explain:true})[0].resolution.at(-1).compiled,'inactive');
});

test('rejects partial compilation and out-of-order lock entries even with matching counts',async t=>{
  const {file,signal,compileProvider,lock}=await fixture(t);
  const data=parse(await readFile(lock,'utf8'));
  data.scenarios.shop.steps.reverse();
  await writeFile(lock,stringify(data));
  await assert.rejects(previewJourneyFreeze(file),/stale/);
  await rm(lock);
  await compileJourney(file,{signal,compileProvider,until:'one.line'});
  await assert.rejects(previewJourneyFreeze(file),/stale|missing/);
});

test('freeze leaves compiler-only MCP grants and server code on the author machine',async t=>{
  const {file,output,signal,flow}=await fixture(t);
  const {packJourney,inspectFrozenJourneyBundle}=await import('@maxoperf/miniperf');
  const root=join(file,'..');
  const doc=parse(await readFile(file,'utf8'));
  doc.mcp={servers:{warehouse:{command:'node',args:['warehouse.mjs']}}};
  doc.tools={stock:{mcp:'warehouse',functions:{policy:{ai:true,resource:'warehouse://books/policy'}}}};
  const shared=parse(await readFile(flow,'utf8'));
  shared.steps[0].ai.tools=['stock.policy'];
  await writeFile(flow,stringify(shared));
  await writeFile(join(root,'warehouse.mjs'),await readFile('examples/api/journey/warehouse.mjs'));
  await writeFile(file,stringify(doc));
  let calls=0;
  const compiler={async compile(_,access){
    assert.equal(await access.call('stock.policy',{}),'Reserve only books in stock.');
    calls++;
    return [{assertText:{css:'h1',expected:'Books'}},{assertText:{css:'h2',expected:'Available'}}];
  }};
  await compileJourney(file,{signal,trustTools:true,compileProvider:compiler});
  const original=previewJourneyBundle(file);
  assert.ok(original.assets.some(entry=>entry.path==='warehouse.mjs'));
  const preview=await previewJourneyFreeze(file);
  assert.equal(preview.compilerToolsOmitted,true);
  assert.deepEqual(await freezeJourney(file,output,preview.revision),preview);
  const copy=join(output,preview.entry);
  assert.doesNotMatch(await readFile(copy,'utf8'),/warehouse|stock\.policy|tools:|mcp:/);
  await assert.rejects(access(join(output,'warehouse.mjs')),{code:'ENOENT'});
  const archive=join(root,'frozen.json');
  await packJourney(copy,archive,preview.frozenRevision);
  const {plan}=await inspectFrozenJourneyBundle(archive,preview.frozenRevision);
  assert.deepEqual(plan.permissions,[]);
  assert.equal(calls,2);
  assert.deepEqual(previewJourneyBundle(file),original);
  await writeFile(join(root,'warehouse.mjs'),'throw Error("changed")');
  await assert.rejects(freezeJourney(file,join(root,'stale'),preview.revision),/revision/i);
});

for(const dependency of ['nested runtime lookup','project hook','another scenario']){
  test('freeze retains the registry required by '+dependency,async t=>{
    const {file,flow,signal,output,compileProvider}=await fixture(t);
    const doc=parse(await readFile(file,'utf8'));
    doc.tools={shop:{module:'local.mjs',functions:{policy:{ai:true}}}};
    await writeFile(join(file,'..','local.mjs'),'throw Error("must stay offline")');
    const shared=parse(await readFile(flow,'utf8'));
    shared.steps[0].ai.tools=['shop.policy'];
    await writeFile(flow,stringify(shared));
    if(dependency==='nested runtime lookup')
      doc.scenarios.shop.steps.push({if:true,then:[{ai:{mode:'runtime',instruction:'Check stock',tools:[{call:'shop.policy'}]}}]});
    else if(dependency==='project hook')doc.hooks={beforeRun:[{call:'shop.policy'}]};
    else doc.scenarios.other={steps:[{call:'shop.policy'}]};
    await writeFile(file,stringify(doc));
    await compileJourney(file,{signal,trustTools:true,compileProvider});
    const preview=await previewJourneyFreeze(file);
    assert.equal(preview.compilerToolsOmitted,undefined);
    await freezeJourney(file,output,preview.revision);
    const copy=parse(await readFile(join(output,preview.entry),'utf8'));
    assert.deepEqual(copy.tools,doc.tools);
    assert.deepEqual(copy.scenarios.shop.steps[0].ai.tools,['shop.policy']);
    if(dependency==='nested runtime lookup')
      assert.deepEqual(copy.scenarios.shop.steps.at(-1).then[0].ai.tools,[{call:'shop.policy'}]);
    else if(dependency==='project hook')assert.deepEqual(copy.hooks,doc.hooks);
    else assert.deepEqual(copy.scenarios.other.steps,[{call:'shop.policy'}]);
    await access(join(output,'local.mjs'));
  });
}

test('mixed freeze removes compiler-only declarations and keeps a shared MCP server and scheduled call',async t=>{
  const {file,output,flow,signal,compileProvider}=await fixture(t);
  const root=join(file,'..');
  const doc=parse(await readFile(file,'utf8'));
  const stock=parse(await readFile('examples/api/journey/mcp-tunnel.yaml','utf8'));
  doc.tools={...stock.tools,local:{module:'private.mjs',functions:{find:{ai:true}}},
    author:{mcp:'warehouse',functions:{select:{ai:true}}},
    helper:{mcp:'private',functions:{pick:{ai:true}}}};
  doc.mcp=stock.mcp;
  doc.mcp.servers.private={command:'node',args:['author.mjs']};
  for(const name of ['private.mjs','author.mjs'])await writeFile(join(root,name),'throw Error("offline")');
  const shared=parse(await readFile(flow,'utf8'));
  shared.steps[0].ai.tools=['local.find','author.select','helper.pick'];
  await writeFile(flow,stringify(shared));
  doc.scenarios.policy=stock.scenarios.policy;
  await writeFile(file,stringify(doc));
  await compileJourney(file,{signal,compileProvider,trustTools:true});
  const original=previewJourneyBundle(file);
  const preview=await previewJourneyFreeze(file);
  assert.equal(preview.scheduledCalls,1);
  assert.equal(preview.compilerNamespacesOmitted,3);
  assert.equal(preview.compilerToolsOmitted,undefined);
  assert.doesNotMatch(JSON.stringify(preview),/private|author|helper|warehouse/);
  assert.deepEqual(await freezeJourney(file,output,preview.revision),preview);
  const copy=parse(await readFile(join(output,preview.entry),'utf8'));
  assert.deepEqual(copy.tools,stock.tools);
  assert.deepEqual(Object.keys(copy.mcp.servers),['warehouse']);
  assert.equal(copy.scenarios.shop.steps[0].ai.tools,undefined);
  assert.deepEqual(copy.scenarios.policy.steps[2].ai.tools,['inventory.policy']);
  assert.deepEqual(planJourney(join(output,preview.entry),{explain:true}).map(s=>s.tunnels),[[],['stock']]);
  for(const name of ['private.mjs','author.mjs'])await assert.rejects(access(join(output,name)),{code:'ENOENT'});
  assert.deepEqual(previewJourneyBundle(file),original);
});

test('frozen review binds exact MCP reads and separates provider evidence from worker reads',async t=>{
  const {inspectFrozenPlan}=await import('../dist/journey/api.js');
  const {file,signal}=await fixture(t);
  const doc=parse(await readFile('examples/api/journey/mcp-tunnel.yaml','utf8'));
  const inspect=async input=>{
    await writeFile(file,stringify(input));
    await compileJourney(file,{signal});
    return inspectFrozenPlan(file,signal);
  };
  const initial=await inspect(doc);
  assert.deepEqual(initial.permissions,['tools']);
  assert.deepEqual(initial.mcpResources.reads,[{name:'inventory.policy',tunnel:'stock',version:'1.0.0',worker:2,evidence:0}]);
  assert.match(initial.mcpResources.sha256,/^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(initial.mcpResources),/warehouse|books|\/mcp/);
  const change=async mutate=>{
    const alt=structuredClone(doc);
    mutate(alt);
    return (await inspect(alt)).mcpResources;
  };
  const evidence=await change(d=>d.scenarios.policy.steps.push({if:true,then:[
    {ai:{instruction:'Check stock',mode:'runtime',tools:[{call:'inventory.policy'}]}}
  ]}));
  assert.equal(evidence.reads[0].evidence,1);
  assert.notEqual(evidence.sha256,initial.mcpResources.sha256);
  for(const alter of [
    d=>d.mcp.servers.warehouse.path='/changed',
    d=>d.tools.inventory.functions.policy.resource='warehouse://books/updated',
    d=>d.mcp.servers.warehouse.expectedVersion='1.0.1'
  ])assert.notEqual((await change(alter)).sha256,initial.mcpResources.sha256);
  for(const alter of [
    d=>delete d.mcp.servers.warehouse.expectedVersion,
    d=>d.tools.inventory.functions.write={ai:true},
    d=>d.mcp.servers.unused={command:'node'},
    d=>d.scenarios.policy.steps[0].with={uri:'alternate'},
    d=>d.scenarios.policy.steps.push({ai:{instruction:'Check',mode:'runtime',tools:['inventory.policy']}}),
    d=>d.hooks={beforeRun:[{call:'inventory.policy'}]}
  ])assert.equal(await change(alter),undefined);
});

for(const mode of ['compiled','compile-on-run']) test('freeze preserves a '+mode+' provider-reviewed predicate alongside pinned HTTP actions',async t=>{
  const dir=await mkdtemp(join(process.cwd(),'.freeze-predicate-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'shop.yaml'),output=join(dir,'copy'),signal=AbortSignal.timeout(30000);
  const origin='https://shop.example';
  await writeFile(file,stringify({directives:['Compare the current order status with confirmed'],execution:[{scenario:'shop',executor:'http'}],scenarios:{shop:{steps:[
    {ai:{instruction:'Fetch the order and expect 200',allow:{methods:['GET'],origins:[origin]}}},
    {request:{url:origin+'/status'}},
    {if:{ai:'Is the order confirmed?',mode},then:[{request:{url:origin+'/yes'}}],else:[{request:{url:origin+'/no'}}]}
  ]}}}));
  const predicate={version:1,domain:'http',cases:[{test:{kind:'json',path:'$.status',equals:'confirmed'},value:true}]};
  await compileJourney(file,{signal,compileProvider:{compile:async()=>[{request:{method:'GET',url:origin+'/order',status:200}}],compilePredicate:async()=>({kind:'compiled',predicate})}});
  const preview=await previewJourneyFreeze(file);
  assert.equal(preview.runtimeAI,undefined);
  const result=await freezeJourney(file,output,preview.revision);
  const frozen=join(output,result.entry);
  const steps=parse(await readFile(frozen,'utf8')).scenarios.shop.steps;
  assert.equal(steps[0].request.url,origin+'/order');
  await compileJourney(frozen,{signal,frozen:true});
});

test('freeze pins an authorized auto runtime control without another provider call',async t=>{
  const dir=await mkdtemp(join(process.cwd(),'.freeze-auto-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'shop.yaml'),output=join(dir,'copy'),signal=AbortSignal.timeout(30000);
  await writeFile(file,stringify({execution:[{scenario:'shop',executor:'http'}],scenarios:{shop:{steps:[
    {request:{url:'https://shop.example/status'}},
    {if:{ai:'Ready?',mode:'auto'},then:[],else:[]}
  ]}}}));
  let calls=0;
  await compileJourney(file,{signal,authorizeRuntimeControl:()=>true,compileProvider:{compile:async()=>{throw Error('unexpected action')},compilePredicate:async()=>{calls++;return {kind:'needs-runtime'};}}});
  const preview=await previewJourneyFreeze(file);
  assert.equal(preview.runtimeAI.mode,'decide');
  const result=await freezeJourney(file,output,preview.revision);
  const frozen=join(output,result.entry);
  assert.equal(parse(await readFile(frozen,'utf8')).scenarios.shop.steps[1].if.mode,'runtime');
  await compileJourney(frozen,{signal,frozen:true});
  assert.equal(calls,1);
});
