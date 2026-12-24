// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm,stat} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

async function workspace(t){
  const dir=await mkdtemp(join(process.cwd(),'.exchange-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const cli=async(...args)=>JSON.parse((await promisify(execFile)(process.execPath,
    [resolve('dist/cli.js'),...args,'--json'],{cwd:dir,env:{...process.env,PASS:'never-export-this'},timeout:20000})).stdout);
  const source='# keep me\nversion: 1\nscenarios:\n  browse:\n    steps:\n      - use: ./shop.yaml\n';
  await writeFile(join(dir,'miniperf.yaml'),source);
  await writeFile(join(dir,'shop.yaml'),'steps:\n  - request: { url: "http://127.0.0.1:1", headers: { X-Auth: "${secret.PASS}" } }\n');
  await writeFile(join(dir,'ignored.txt'),'private');
  await cli('compile');
  return {dir,cli,source};
}
test('local project exchange preserves source and lock, shows file changes and never runs a test',async t=>{
  const {dir,cli,source}=await workspace(t);
  const preview=await cli('project','pack');
  assert.match(preview.revision,/^[0-9a-f]{64}$/);
  assert.deepEqual(preview.bindings.secret,['PASS']);
  assert.deepEqual(preview.assets.map(item=>item.path),['miniperf.lock.yaml','miniperf.yaml','shop.yaml']);
  const packed=await cli('project','pack','--output','bundle.json','--revision',preview.revision);
  assert.equal(packed.revision,preview.revision);
  assert.doesNotMatch(JSON.stringify(packed),/never-export-this|keep me/);
  const show=await cli('project','inspect','bundle.json');
  assert.equal(show.revision,preview.revision);
  await cli('project','unpack','bundle.json','--output','copy','--revision',show.revision);
  assert.equal(await readFile(join(dir,'copy/miniperf.yaml'),'utf8'),source);
  await cli('compile','copy/miniperf.yaml','--frozen');
  await assert.rejects(cli('project','unpack','bundle.json','--output','copy','--revision',show.revision),/exists/);
  await writeFile(join(dir,'miniperf.yaml'),source+'# edited\n');
  const diff=await cli('project','diff','bundle.json');
  assert.deepEqual(diff.changed,['miniperf.yaml']);
  await assert.rejects(cli('project','pack','--output','next.json','--revision',show.revision),/revision/);
  await assert.rejects(stat(join(dir,'next.json')),{code:'ENOENT'});
});
test('unpack rejects corrupt bytes, unsafe names and wrong review identity without publishing files',async t=>{
  const {dir,cli}=await workspace(t);
  const {revision}=await cli('project','pack');
  await cli('project','pack','--output','bundle.json','--revision',revision);
  const original=JSON.parse(await readFile(join(dir,'bundle.json'),'utf8'));
  await assert.rejects(cli('project','unpack','bundle.json','--output','copy','--revision','0'.repeat(64)),/revision/);
  for(const name of ['../leak','C:\\bad','.git/config','shop.yaml','SHOP.yaml','node_modules/pkg/run.js']){
    const altered=structuredClone(original);
    altered.files[name]='Zm9v';
    await writeFile(join(dir,'bad.json'),JSON.stringify(altered));
    await assert.rejects(cli('project','unpack','bad.json','--output','copy','--revision',revision),/bundle|path|revision/);
  }
  await assert.rejects(stat(join(dir,'copy')),{code:'ENOENT'});
  await assert.rejects(stat(join(dir,'leak')),{code:'ENOENT'});
});

test('report reads an existing directory and leaves execution counts untouched',async t=>{
  const {dir,cli}=await workspace(t);
  await writeFile(join(dir,'tiny.yaml'),'scenarios: { private: { steps: [ { assert: true } ] } }');
  await cli('run','tiny.yaml','--output','results');
  const metrics=join(dir,'results','maxoperf-kpis.ldjson');
  const before=await readFile(metrics);
  const report=await cli('project','report','results','--output','report.json');
  assert.equal(report.trusted,false);
  assert.equal(report.provenance,'external');
  assert.equal(report.transaction.passed,1);
  assert.doesNotMatch(JSON.stringify(report),/private/);
  assert.deepEqual(JSON.parse(await readFile(join(dir,'report.json'),'utf8')),report);
  assert.deepEqual(await readFile(metrics),before);
});

test('frozen inspection binds the exact archive, accounts for all users and rejects dependency drift',async t=>{
  const {dir,cli}=await workspace(t);
  const {inspectFrozenJourneyBundle}=await import('../dist/index.js');
  const source={execution:[
    {scenario:'api',executor:'http',concurrency:4,iterations:2},
    {scenario:'ui',executor:'journey',concurrency:3,duration:'4s'}
  ],scenarios:{
    api:{steps:[{use:'./shop.yaml'}]},
    ui:{browsers:['firefox','chrome'],steps:[{if:true,then:[{go:'http://127.0.0.1:1/private'}]}]}
  }};
  await writeFile(join(dir,'miniperf.yaml'),JSON.stringify(source));
  await cli('compile');
  const pack=async name=>{
    const {revision}=await cli('project','pack');
    await cli('project','pack','--output',name,'--revision',revision);
    return revision;
  };
  const revision=await pack('bundle.json');
  const path=join(dir,'bundle.json');
  const before=await readFile(path);
  const inspected=await cli('project','inspect','bundle.json','--frozen','--revision',revision);
  assert.deepEqual(inspected,await inspectFrozenJourneyBundle(path,revision));
  assert.deepEqual(inspected.bindings.secret,['PASS']);
  assert.equal(inspected.plan.users,10);
  assert.equal(inspected.plan.maxWorkers,4);
  assert.deepEqual(inspected.plan.executions.map(e=>[e.name,e.executor,e.users,e.browser,e.durationMs,e.iterations]),
    [['api','http',4,false,null,2],['ui','journey',6,true,4000,null]]);
  assert.doesNotMatch(JSON.stringify(inspected),/never-export-this|127\.0\.0\.1|private/);
  assert.deepEqual(await readFile(path),before);
  await assert.rejects(inspectFrozenJourneyBundle(path,'0'.repeat(64)),/revision/);
  await writeFile(join(dir,'shop.yaml'),'steps: [{assert: true}]');
  await pack('stale.json');
  await assert.rejects(cli('project','inspect','stale.json','--frozen'),/drift|stale/);
  assert.deepEqual(await inspectFrozenJourneyBundle(path),inspected);
});

test('frozen inspection lists runtime, tool and tunnel requirements without invoking them',async t=>{
  const {dir,cli}=await workspace(t);
  const source={execution:[{scenario:'cart',concurrency:3}],tools:{local:{module:'./never.mjs'}},
    scenarios:{cart:{steps:[{go:'${tunnel.shop}/cart'},{call:'local.check'},
      {ai:{action:'assert',mode:'runtime',instruction:'Private assertion'}}]}}};
  await writeFile(join(dir,'never.mjs'),"throw Error('Do not load me');");
  await writeFile(join(dir,'miniperf.yaml'),JSON.stringify(source));
  await cli('compile');
  const {revision}=await cli('project','pack');
  await cli('project','pack','--output','bundle.json','--revision',revision);
  const {plan}=await cli('project','inspect','bundle.json','--frozen');
  assert.deepEqual(plan.permissions,['tools']);
  assert.equal(plan.executions[0].runtime,true);
  assert.deepEqual(plan.executions[0].tunnels,['shop']);
  assert.equal(plan.executions[0].decisions.initialDecisions,3);
  assert.equal(plan.maxWorkers,1);
  assert.doesNotMatch(JSON.stringify(plan),/Private assertion/);
});

test('frozen catalog distinguishes reused flows and keeps source paths across provider expansion',async t=>{
  const {dir}=await workspace(t);
  const {compileJourney,inspectFrozenJourneyBundle,packJourney,previewJourneyBundle}=await import('@maxoperf/miniperf');
  const file=join(dir,'miniperf.yaml');
  await writeFile(file,`scenarios:
  browse:
    steps:
      - ai: Navigate to catalog
      - use: ./shop.yaml
      - use: ./shop.yaml
  checkout:
    steps:
      - go: https://shop.invalid
      - use: ./shop.yaml
`);
  await writeFile(join(dir,'shop.yaml'),`steps:
  - ai: {mode: runtime, action: assert, instruction: private-prompt}
`);
  await compileJourney(file,{signal:AbortSignal.timeout(10000),compileProvider:{compile:async()=>[
    {click:{css:'#enter'}},{click:{css:'#catalog'}}
  ]}});
  const archive=join(dir,'frozen.json');
  const {revision}=previewJourneyBundle(file);
  await packJourney(file,archive,revision);
  const {plan}=await inspectFrozenJourneyBundle(archive,revision);
  const nodes=plan.executions.flatMap(e=>e.runtimeSteps);
  assert.deepEqual(nodes.map(n=>n.path),['steps[1]','steps[2]','steps[1]']);
  assert.equal(new Set(nodes.map(n=>n.stepId)).size,3);
  assert.doesNotMatch(JSON.stringify(plan),/private-prompt|shop.invalid|catalog/);
  const {inspectForRuntimeBroker}=await import('../dist/journey/exchange.js');
  const reviewed=await inspectForRuntimeBroker(archive,revision);
  assert.deepEqual(reviewed.plan,plan);
  assert.deepEqual(reviewed.runtimeNodes,nodes.map(({stepId:id,mode})=>({id,mode,refs:[],instruction:'private-prompt'})));
  await assert.rejects(inspectForRuntimeBroker(archive,'0'.repeat(64)));
  assert.equal(plan.maxWorkers,1);
});

test('broker inspection retains directives but keeps typed inputs and read destinations local',async t=>{
  const {dir}=await workspace(t);
  const sdk=await import('@maxoperf/miniperf');
  assert.equal(sdk.inspectForRuntimeBroker,undefined);
  const {inspectForRuntimeBroker}=await import('../dist/journey/exchange.js');
  const file=join(dir,'miniperf.yaml'),archive=join(dir,'review.json');
  await writeFile(file,`execution: [{scenario: cart, concurrency: 2}]
scenarios:
  cart:
    steps:
      - go: https://shop.invalid
      - ai: {mode: runtime, action: type, instruction: Fill field, input: private-value}
        directives: [Use delivery form]
      - ai: {mode: runtime, action: read, instruction: Read city}
        save: privateDestination
`);
  await sdk.compileJourney(file,{signal:AbortSignal.timeout(10000)});
  const {revision}=sdk.previewJourneyBundle(file);
  await sdk.packJourney(file,archive,revision);
  const report=await inspectForRuntimeBroker(archive,revision);
  assert.equal(report.plan.maxWorkers,2);
  assert.deepEqual(report.runtimeNodes.map(n=>n.instruction),['Use delivery form\nFill field','Read city']);
  assert.equal(report.runtimeNodes[0].input,'worker');
  assert.equal(report.runtimeNodes[1].variable,'worker');
  assert.doesNotMatch(JSON.stringify(report),/private-value|privateDestination/);
  assert.doesNotMatch(JSON.stringify(await sdk.inspectFrozenJourneyBundle(archive)),/Fill field|Read city|delivery form/);
});

test('mixed load exchange preserves YAML and k6 source without executing the script or adding adjacent files',async t=>{
  const {dir,cli}=await workspace(t);
  const source=`# source
execution:
  - {scenario: catalog, concurrency: 1, iterations: 2}
  - {executor: k6, scenario: purchase, concurrency: 1, iterations: 2}
scenarios:
  catalog: {requests: ['http://127.0.0.1:1/catalog']}
  purchase: {script: purchase.js}
`;
  const script="throw new Error('must never execute while packing')";
  await writeFile(join(dir,'load.yaml'),source);
  await writeFile(join(dir,'purchase.js'),script);
  const {assets,revision}=await cli('project','pack','load.yaml');
  assert.deepEqual(assets.map(a=>a.path),['load.yaml','purchase.js']);
  await cli('project','pack','load.yaml','--revision',revision,'--output','load.json');
  const {plan}=await cli('project','inspect','load.json','--revision',revision,'--frozen');
  assert.equal(plan.version,2);
  assert.equal(plan.users,2);
  assert.equal(plan.maxWorkers,1);
  assert.deepEqual(plan.executions.map(e=>[e.name,e.executor,e.users,e.iterations]),[['catalog','jmeter',1,2],['purchase','k6',1,2]]);
  assert.doesNotMatch(JSON.stringify(plan),/127\.0|must never execute/);
  await cli('project','unpack','load.json','--revision',revision,'--output','restored');
  assert.equal(await readFile(join(dir,'restored/load.yaml'),'utf8'),source);
  assert.equal(await readFile(join(dir,'restored/purchase.js'),'utf8'),script);
  for(const bad of [
    source.replace('catalog,','catalog, duration: 4,'),
    source.replace('executor: k6','executor: k6, env: {PATH: bad}'),
    source.replace('concurrency: 1','concurrency: 10000'),
    source.replace('/catalog','/${secret.PASS}'),
    source.replace("['http://127.0.0.1:1/catalog']", "[{url: /, headers: {Cookie: 'secret'}}]"),
  ]){
    await writeFile(join(dir,'load.yaml'),bad);
    await assert.rejects(cli('project','pack','load.yaml'));
  }
  await writeFile(join(dir,'load.yaml'),source);
  await writeFile(join(dir,'load.yaml'),source.replace('concurrency: 1','concurrency: 5').replace('concurrency: 1','concurrency: 3'));
  const {revision:distributed}=await cli('project','pack','load.yaml');
  await cli('project','pack','load.yaml','--revision',distributed,'--output','distributed.json');
  const group=await cli('project','inspect','distributed.json','--revision',distributed,'--frozen');
  assert.equal(group.plan.users,8);
  assert.equal(group.plan.maxWorkers,3);
  const split=await cli('project','inspect','distributed.json','--revision',distributed,'--frozen','--workers','3');
  const {previewLoadWorkers}=await import('../dist/index.js');
  assert.deepEqual(split.workers,previewLoadWorkers(group.plan,3));
  assert.deepEqual(split.workers.map(w=>[w.index,w.users,w.executions.map(e=>e.totalIterations)]),[[0,3,[4,2]],[1,3,[4,2]],[2,2,[2,2]]]);
  for(const n of [0,-1,1.5,4])assert.throws(()=>previewLoadWorkers(group.plan,n));
  await assert.rejects(cli('project','inspect','distributed.json','--workers','2'));
  await assert.rejects(cli('project','inspect','distributed.json','--frozen','--workers','4'),/workers/);
  await writeFile(join(dir,'load.yaml'),source);
  await writeFile(join(dir,'purchase.js'),'changed');
  await assert.rejects(cli('project','pack','load.yaml','--revision',revision,'--output','changed.json'),/revision/);
  await writeFile(join(dir,'purchase.js'),"const password = 'private'");
  await assert.rejects(cli('project','pack','load.yaml'),/private material/);
  for(const name of ['../purchase.js','ignored.txt','/purchase.js']){
    await writeFile(join(dir,'load.yaml'),source.replace('purchase.js',name));
    await assert.rejects(cli('project','pack','load.yaml'));
  }
});
