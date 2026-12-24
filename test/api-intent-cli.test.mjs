// tier: e2e
import {validate} from '../dist/schemas/index.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {parse} from 'yaml';

// feature: cliFlags/portable
// feature: cliFlags/executor
test('documented HTTP intent compiles once and travels to all four exports offline',async t=>{
  const yamlOnly=['jmeter','locust','gatling'];
  const engines=['k6',...yamlOnly];
  const dir=await mkdtemp(join(tmpdir(),'api-cli-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const guide=await readFile('site/guides/native-api.md','utf8');
  const yaml=guide.split('## Compile an HTTP instruction once')[1].split('```yaml\n')[1].split('```')[0];
  await writeFile(join(dir,'intent.yaml'),yaml);
  const request={method:'GET',url:'https://example.org/items',status:200,followRedirects:false};
  let calls=0;
  const server=createServer(async(req,res)=>{
    for await(const chunk of req)void chunk;
    calls++;
    const content=JSON.stringify({steps:[{request}]});
    res.end(JSON.stringify({choices:[{message:{content},finish_reason:'stop'}]}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const run=(...args)=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),...args],{cwd:dir,timeout:15000});
  const {stdout}=await run('plan','intent.yaml','--executor','k6','--json');
  const budget=JSON.parse(stdout);
  assert.deepEqual(validate('journey-native-summary','1.0.0',budget),[]);
  assert.equal(budget.compileCalls,1);
  assert.equal(budget.requests,1);
  assert.equal(budget.runtimeCalls,0);
  assert.ok(budget.files.includes('reviewed.yaml'));
  assert.doesNotMatch(stdout,/example\.org/);
  for(const executor of yamlOnly){
    const offline=await run('plan','intent.yaml','--executor',executor,'--portable','--json');
    const summary=JSON.parse(offline.stdout);
    assert.equal(summary.executor,executor);
    assert.equal(summary.compileCalls,1);
    assert.deepEqual(summary.files,['load.yaml','reviewed.yaml']);
    assert.doesNotMatch(offline.stdout,/example\.org/);
  }
  assert.equal(calls,0);
  await run('compile','intent.yaml','--executor','k6','--output','generated','--compile-provider','local',
    '--compile-model','local-model','--compile-endpoint','http://127.0.0.1:'+server.address().port+'/v1');
  assert.equal(calls,1);
  await writeFile(join(dir,'mixed.yaml'),yaml.trimEnd()+'\n      - id: check\n        mode: runtime\n        ai: Is it available?\n');
  for(const engine of engines){
    const output='invalid-'+engine;
    await assert.rejects(run('compile','mixed.yaml','--executor',engine,'--portable','--output',output,'--compile-provider','local',
      '--compile-model','local-model','--compile-endpoint','http://127.0.0.1:'+server.address().port+'/v1'),engine==='k6'?/runtime AI/:/runtime/i);
    assert.equal(calls,1,'portable runtime rejection must precede inference');
    await assert.rejects(readdir(join(dir,output)),{code:'ENOENT'});
  }
  const file='generated/reviewed.yaml';
  assert.deepEqual(parse(await readFile(join(dir,file),'utf8')).scenarios.catalog.steps[0].request,request);
  for(const engine of engines){
    const {stdout}=await run('compile',file,'--executor',engine,'--output',engine,'--json',...(engine==='k6'?['-portable']:[]));
    const summary=JSON.parse(stdout);
    assert.deepEqual(validate('journey-native-summary','1.0.0',summary),[]);
    assert.equal(summary.requests,1);
    assert.equal(summary.runtimeCalls,0);
    if(engine==='k6')assert.deepEqual(summary.files,['load.yaml','main.js']);
  }
  for(const executor of yamlOnly){
    const portable=[file,'--executor',executor,'--portable','--json'];
    const plan=JSON.parse((await run('plan',...portable)).stdout);
    assert.deepEqual(plan,{schemaVersion:'1.0.0',executor,scenario:'catalog',users:1,iterations:1,requests:1,runtimeCalls:0,files:['load.yaml']});
    const output='portable-'+executor;
    const exported=JSON.parse((await run('compile',...portable,'--output',output)).stdout);
    assert.deepEqual(exported,plan);
    const target=join(dir,output);
    assert.deepEqual(await readdir(target),['load.yaml']);
    const load=parse(await readFile(join(target,'load.yaml'),'utf8'));
    assert.equal(load.execution[0].executor,executor);
    assert.equal(load.scenarios.catalog.script,undefined);
    assert.equal(load.scenarios.catalog.steps[0].request.url,request.url);
  }
  await assert.rejects(run('plan',file,'--portable'),/portable.*executor/i);
  assert.equal(calls,1);
});

test('reference counts separate provider work from repeated HTTP traffic without launching an engine',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'intent-reference-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const guide=await readFile('site/ref/intent.md','utf8');
  const yaml=guide.split('## HTTP intent and cost estimates')[1].split('```yaml\n')[1].split('```')[0];
  await writeFile(join(dir,'books.yaml'),yaml);
  const {stdout}=await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'plan','books.yaml','--executor','k6','--json'],{cwd:dir,timeout:15000});
  const {compileCalls,requests,runtimeCalls}=JSON.parse(stdout);
  assert.deepEqual({compileCalls,requests,runtimeCalls},{compileCalls:1,requests:6,runtimeCalls:6});
  assert.doesNotMatch(stdout,/example\.org|catalog available/);
});
