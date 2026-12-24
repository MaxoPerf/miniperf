// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {runSession} from '../dist/session.js';
import {compilePlan} from '../dist/plan.js';
import {ActiveControlRegistry} from '../dist/controls/registry.js';
import {defaults} from '../dist/defaults.js';

// The fixture plugins are unsigned and these tests are not about signing. Each test file runs in its own process.
process.env.MINIPERF_ALLOW_UNSIGNED_PLUGINS='1';

async function fixture(t) {
  const dir=await mkdtemp(join(tmpdir(),'miniperf-builtins-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const plugin=join(dir,'node_modules','scope-fixture');await mkdir(plugin,{recursive:true});
  await writeFile(join(plugin,'package.json'),JSON.stringify({name:'scope-fixture',version:'1.0.0',type:'module',exports:'./index.js'}));
  await writeFile(join(plugin,'index.js'),`import {writeFileSync} from 'node:fs'; import {join} from 'node:path'; export default {manifest:{id:'scope-fixture',packageVersion:'1.0.0',sdkVersion:'^0.1.0',configSchema:{type:'object'},hooks:[],sampleKinds:[],controls:[],capabilities:[]},contributions:{executors:{worker:{create(config,ctx){writeFileSync(join(config.projectDir,'scope.json'),JSON.stringify({runId:config.runId,sessionId:config.sessionId,runnerId:config.runnerId,scenarioId:config.scenarioId,registered:!!ctx.registerControl}));return {async prepare(){if(config.register)ctx.registerControl({capabilities:[],apply:async()=>({status:'rejected',observed:{}})});},async check(){if(config.delayMs) await new Promise(resolve=>setTimeout(resolve,config.delayMs));return true;}};}}}}};`);
  return dir;
}
test('session sends real control scope to plugin before prepare',async t=>{
  const dir=await fixture(t), config={settings:{plugins:['scope-fixture']},execution:[{executor:'scope-fixture:worker',scenario:{requests:[]}}]};
  const controls=new ActiveControlRegistry({runId:'run-1',sessionId:'session-1'});
  await runSession(compilePlan(config),config,{projectDir:dir,controls,runId:'run-1',sessionId:'session-1',runnerId:'runner-1'});
  const {readFile}=await import('node:fs/promises');
  assert.deepEqual(JSON.parse(await readFile(join(dir,'scope.json'),'utf8')),{runId:'run-1',sessionId:'session-1',runnerId:'runner-1',scenarioId:'execution-1',registered:true});
  await assert.rejects(runSession(compilePlan(config),config,{projectDir:dir,controls,runnerId:'runner-1'}),/require runId/);
});
test('normal CLI resolves built-in class aliases and rejects unknown legacy classes',async t=>{
  const dir=await fixture(t),bin=resolve('dist/cli.js');
  await writeFile(join(dir,'input.jtl'),'timeStamp,elapsed,label,responseCode,responseMessage,success\n1000,25,cart,200,OK,true\n');
  const config={settings:{'artifacts-dir':join(dir,'artifacts')},modules:{reader:{class:'vendor.modules.external.ExternalResultsLoader'}},execution:[{executor:'reader','data-file':'input.jtl'}]};
  const file=join(dir,'config.json');await writeFile(file,JSON.stringify(config));
  async function run(){const p=spawn(process.execPath,[bin,'-n',file],{cwd:dir});let output='';p.stdout.on('data',v=>output+=v);p.stderr.on('data',v=>output+=v);const [code]=await once(p,'close');return {code,output};}
  const success=await run();assert.equal(success.code,0,success.output);assert.match(success.output,/Completed/);
  config.modules.reader.class='vendor.custom.UnknownExecutor';await writeFile(file,JSON.stringify(config));
  const fail=await run();assert.equal(fail.code,1,fail.output);assert.match(fail.output,/Unsupported legacy module class.*TypeScript plugin/);
});
test('default service and reporter configuration is present',()=>{
  assert.deepEqual(defaults.reporting,['final-stats','console']);assert.equal(defaults.services[0].module,'monitoring');
});

test('normal CLI runs defaults and emits final statistics for real replay input',async t=>{
  const dir=await fixture(t);await writeFile(join(dir,'input.jtl'),'timeStamp,elapsed,label,responseCode,responseMessage,success\n1000,25,cart,200,OK,true\n');
  const config={settings:{'artifacts-dir':join(dir,'artifacts')},execution:[{executor:'external-results-loader','data-file':'input.jtl'}]};
  const file=join(dir,'config.json');await writeFile(file,JSON.stringify(config));
  const child=spawn(process.execPath,[resolve('dist/cli.js'),file],{cwd:dir,env:{...process.env,HOME:dir}});let output='';child.stdout.on('data',v=>output+=v);child.stderr.on('data',v=>output+=v);const [code]=await once(child,'close');
  assert.equal(code,0,output);assert.match(output,/Samples count: 1/);assert.match(output,/Completed/);
});


test('default monitoring samples real event-loop utilization during a run',async t=>{
  const dir=await fixture(t), captured=[];
  const config={...defaults, settings:{plugins:['scope-fixture'],'check-interval':'100ms'},execution:[{executor:'scope-fixture:worker',delayMs:350,scenario:{requests:[]}}]};
  const result=await runSession(compilePlan(config),config,{projectDir:dir,artifactsDir:dir,onMonitoring:s=>captured.push(s)});
  assert.ok(captured.length>0);assert.ok(result.monitoring.length>0);
  const loop=captured.find(s=>s.metric==='engine-loop');assert.ok(loop && loop.unit==='ratio' && loop.value>=0 && loop.value<=1);
});


test('completed adapter is removed from active controls',async t=>{
  const dir=await fixture(t), controls=new ActiveControlRegistry({runId:'r',sessionId:'s'});
  const config={settings:{plugins:['scope-fixture']},execution:[{executor:'scope-fixture:worker',register:true,scenario:{requests:[]}}]};
  await runSession(compilePlan(config),config,{projectDir:dir,controls,runId:'r',sessionId:'s',runnerId:'n'});
  assert.deepEqual(controls.targets(),[]);
});

test('normal CLI sends selected detached cloud test to its configured peer',async t=>{
  const {createServer}=await import('node:http');const requests=[];
  const server=createServer((req,res)=>{requests.push({path:req.url,method:req.method,key:req.headers.authorization});res.setHeader('content-type','application/json');
    if(req.url==='/v1/projects')res.end(JSON.stringify({projects:[{id:'prj-0000000001',name:'Shop',workspaceId:'ws-0000000001'}]}));
    else if(req.url==='/v1/tests/tst-0000000001')res.end(JSON.stringify({testId:'tst-0000000001',name:'Saved'}));
    else if(req.url==='/v1/runs')res.end(JSON.stringify({runId:'run-0000000001'}));
    else {res.statusCode=404;res.end('{}');}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
  const dir=await fixture(t), config={provisioning:'cloud',settings:{'artifacts-dir':join(dir,'artifacts')},modules:{cloud:{account:'acn-0000000001',token:'mpak_fixture_secret','test-id':'tst-0000000001',detach:true}}};
  const file=join(dir,'cloud.json');await writeFile(file,JSON.stringify(config));
  const env={...process.env,HOME:dir,MAXOPERF_API_URL:`http://127.0.0.1:${server.address().port}`};delete env.MAXOPERF_API_KEY;
  const child=spawn(process.execPath,[resolve('dist/cli.js'),'-n',file],{cwd:dir,env});let output='';child.stdout.on('data',v=>output+=v);child.stderr.on('data',v=>output+=v);const [code]=await once(child,'close');
  assert.equal(code,0,output);assert.deepEqual(requests.map(r=>[r.method,r.path]),[['GET','/v1/projects'],['GET','/v1/tests/tst-0000000001'],['POST','/v1/runs']]);
  assert.ok(requests.every(r=>r.key==='Bearer mpak_fixture_secret'));assert.equal(output.includes('mpak_fixture_secret'),false);
});

test('aliased pass-fail class drives criteria and process status through normal CLI',async t=>{
  const dir=await fixture(t); await writeFile(join(dir,'input.jtl'),'timeStamp,elapsed,label,responseCode,responseMessage,success\n1000,25,cart,503,unavailable,false\n');
  const config={settings:{'artifacts-dir':join(dir,'artifacts')},modules:{gate:{class:'vendor.modules.passfail.PassFailStatus'}},execution:[{executor:'external-results-loader','data-file':'input.jtl'}],reporting:[{module:'gate',criteria:['fail>0']}]};
  const file=join(dir,'config.json');await writeFile(file,JSON.stringify(config));
  const child=spawn(process.execPath,[resolve('dist/cli.js'),'-n',file],{cwd:dir});let output='';child.stdout.on('data',v=>output+=v);child.stderr.on('data',v=>output+=v);const [code]=await once(child,'close');
  assert.equal(code,3,output);assert.match(output,/fail/);
});

