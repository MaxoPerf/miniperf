// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {stringify} from 'yaml';
import {runJourney} from '@maxoperf/miniperf';
import {loadPlugins} from '../dist/plugins.js';
import {PluginHookRunner} from '../dist/plugin-hooks.js';

// The fixture plugins are unsigned and these tests are not about signing. Each test file runs in its own process.
process.env.MINIPERF_ALLOW_UNSIGNED_PLUGINS='1';

const never=new AbortController().signal;
const hook=(events,run,extra={})=>({events,run,...extra});
const runner=(entries,timeout)=>new PluginHookRunner(new Map(Object.entries(entries)),timeout);

test('hooks run in priority then id order for the subscribed event only',async()=>{
  const seen=[];
  const r=runner({
    'p:b':hook(['beforeRun'],()=>{seen.push('b');}),
    'p:a':hook(['beforeRun'],()=>{seen.push('a');}),
    'p:first':hook(['beforeRun'],()=>{seen.push('first');},{priority:-1}),
    'p:other':hook(['afterRun'],()=>{seen.push('other');})});
  await r.emit('beforeRun',never);
  assert.deepEqual(seen,['first','a','b']);
  assert.equal(r.has('afterRun'),true);
  assert.equal(r.has('beforeStep'),false);
});

test('a failing hook ends a before phase, retries first and passes the attempt number',async()=>{
  const attempts=[];
  const r=runner({'p:flaky':hook(['beforeRun'],c=>{attempts.push(c.attempt);if(c.attempt<3)throw new Error('again');},{retries:2}),
    'p:later':hook(['beforeRun'],()=>{attempts.push('later');},{priority:1})});
  await r.emit('beforeRun',never);
  assert.deepEqual(attempts,[1,2,3,'later']);
  const bad=runner({'p:x':hook(['beforeRun'],()=>{throw new Error('boom');},{retries:1}),'p:y':hook(['beforeRun'],()=>{assert.fail('must not run');},{priority:1})});
  await assert.rejects(bad.emit('beforeRun',never),/boom/);
});

test('onFailure skip records the failure and continues',async()=>{
  const seen=[];
  const r=runner({'p:a':hook(['beforeRun'],()=>{throw new Error('soft');},{onFailure:'skip'}),'p:b':hook(['beforeRun'],()=>{seen.push('b');},{priority:1})});
  await r.emit('beforeRun',never);
  assert.deepEqual(seen,['b']);
  assert.match(String(r.skipped[0].error),/soft/);
  assert.equal(r.skipped[0].hook,'p:a');
});

test('a hook that never settles times out with its own limit and aborts its signal',async()=>{
  let aborted=false;
  const r=runner({'p:hang':hook(['beforeRun'],c=>new Promise(()=>c.signal.addEventListener('abort',()=>{aborted=true;})),{timeoutMs:30})},60_000);
  await assert.rejects(r.emit('beforeRun',never),/did not finish within 30 ms/);
  assert.equal(aborted,true);
});

test('cancellation stops before phases but cleanup events still run on a fresh signal',async()=>{
  const stop=new AbortController();stop.abort(new Error('cancelled'));
  const seen=[];
  const r=runner({'p:a':hook(['beforeRun','onCancel','teardown','afterRun'],c=>{seen.push([c.event,c.draining,c.signal.aborted]);})});
  await assert.rejects(r.emit('beforeRun',stop.signal),/cancelled/);
  await r.emit('onCancel',stop.signal);await r.emit('teardown',stop.signal);await r.emit('afterRun',stop.signal);
  assert.deepEqual(seen,[['onCancel',true,false],['teardown',true,false],['afterRun',true,false]]);
});

test('teardown runs every hook even when an earlier one fails, then reports the first failure',async()=>{
  const seen=[];
  const r=runner({'p:a':hook(['teardown'],()=>{throw new Error('first');}),'p:b':hook(['teardown'],()=>{seen.push('b');},{priority:1})});
  await assert.rejects(r.emit('teardown',never),/first/);
  assert.deepEqual(seen,['b']);
});

test('scope is a copy so a hook cannot change the host state',async()=>{
  const scope={run:{id:'r1'}};
  await runner({'p:a':hook(['beforeRun'],c=>{c.scope.run.id='changed';})}).emit('beforeRun',never,scope);
  assert.equal(scope.run.id,'r1');
});

async function installed(t,contributions,manifest={}) {
  const dir=await mkdtemp(join(tmpdir(),'miniperf-hooks-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const plugin=join(dir,'plugin'),project=join(dir,'project');
  await mkdir(plugin);await mkdir(project);
  await writeFile(join(plugin,'package.json'),JSON.stringify({name:'hook-plugin',version:'1.0.0',type:'module',exports:'./index.js'}));
  await writeFile(join(plugin,'index.js'),`import {appendFileSync} from 'node:fs';
const log=name=>appendFileSync(${JSON.stringify(join(dir,'events'))},name+' ');
export default {manifest:${JSON.stringify({id:'hp',packageVersion:'1.0.0',sdkVersion:'^0.1.0',configSchema:{type:'object'},hooks:[],sampleKinds:[],controls:[],capabilities:[],...manifest})},
contributions:{hooks:${contributions}}};`);
  execFileSync('npm',['pack','--silent','--pack-destination',dir],{cwd:plugin,stdio:'pipe'});
  await writeFile(join(project,'package.json'),JSON.stringify({name:'p',version:'1.0.0',private:true,type:'module'}));
  execFileSync('npm',['install','--ignore-scripts','--no-audit','--no-fund',join(dir,'hook-plugin-1.0.0.tgz')],{cwd:project,stdio:'pipe'});
  return {project,events:async()=>(await readFile(join(dir,'events'),'utf8').catch(()=>'')).trim().split(' ').filter(Boolean)};
}

test('load rejects hooks with unknown events, bad options or undeclared permissions',async t=>{
  for(const [body,manifest,expected] of [
    [`{x:{events:['beforeRnu'],run(){}}}`,{},/known project events/],
    [`{x:{events:['beforeRun']}}`,{},/requires run/],
    [`{x:{events:['beforeRun'],run(){},retries:9}}`,{},/retries/],
    [`{x:{events:['beforeRun'],run(){},permissions:['net']}}`,{},/permissions/]]) {
    const {project}=await installed(t,body,manifest);
    await assert.rejects(loadPlugins({projectDir:project,packages:['hook-plugin'],capabilities:[]}),expected);
  }
  const ok=await installed(t,`{x:{events:['beforeRun'],run(){},permissions:['net']}}`,{capabilities:['net']});
  const loaded=await loadPlugins({projectDir:ok.project,packages:['hook-plugin'],capabilities:['net']});
  assert.ok(loaded.registry.hooks.has('hp:x'));
});

async function journey(t,{steps,body,hooks}) {
  const {project,events}=await installed(t,body);
  await writeFile(join(project,'log.mjs'),`export function action(){return 1}`);
  const file=join(project,'miniperf.yaml');
  await writeFile(file,stringify({tools:{log:'./log.mjs'},...(hooks?{hooks}:{}),scenarios:{cart:{steps}}}));
  const run=(signal=new AbortController().signal)=>runJourney(file,{signal,trustTools:true,directory:join(project,'out'),plugins:['hook-plugin'],pluginDir:project,capabilities:undefined});
  return {run,events};
}

// feature: pluginContributions/hooks
test('an installed plugin hook surrounds the journey phases in order',async t=>{
  const {run,events}=await journey(t,{steps:[{call:'log.action'}],
    body:`{all:{events:['beforeRun','beforeUser','beforeStep','afterStep','afterUser','afterRun','teardown'],run:c=>log(c.event)}}`});
  await run();
  assert.deepEqual(await events(),['beforeRun','beforeUser','beforeStep','afterStep','afterUser','afterRun','teardown']);
});

test('a failing step still runs plugin onFailure and teardown hooks',async t=>{
  const {run,events}=await journey(t,{steps:[{assert:false}],
    body:`{all:{events:['onFailure','teardown'],run:c=>log(c.event)}}`});
  await assert.rejects(run(),/Assertion failed/);
  assert.deepEqual(await events(),['onFailure','teardown']);
});

test('a plugin hook failure fails the run before the workload',async t=>{
  const {run,events}=await journey(t,{steps:[{call:'log.action'}],
    body:`{all:{events:['beforeRun','beforeStep','teardown'],run:c=>{log(c.event);if(c.event==='beforeRun')throw new Error('gate closed');}}}`});
  await assert.rejects(run(),/gate closed/);
  assert.deepEqual(await events(),['beforeRun','teardown']);
});

test('managed assignments refuse plugin hooks',async t=>{
  const {project}=await installed(t,`{x:{events:['beforeRun'],run(){}}}`);
  await assert.rejects(runJourney(join(project,'none.yaml'),{plugins:['hook-plugin'],assignment:{}}),/Plugin hooks cannot run in managed workers/);
});

// feature: pluginContributions/hooks
test('a packed hook that hangs times out on the plugin timeout and teardown still runs',async t=>{
  const {project,events}=await installed(t,`{all:{events:['beforeRun','teardown'],run:c=>{log(c.event);if(c.event==='beforeRun')return new Promise(()=>{});}}}`);
  await writeFile(join(project,'miniperf.yaml'),stringify({scenarios:{cart:{steps:[{assert:true}]}}}));
  await assert.rejects(runJourney(join(project,'miniperf.yaml'),{signal:never,directory:join(project,'out'),plugins:['hook-plugin'],pluginDir:project,pluginTimeoutMs:150}),/did not finish within 150 ms/);
  assert.deepEqual(await events(),['beforeRun','teardown']);
});

test('a packed plugin with an incompatible SDK range is rejected and a plugin that is not enabled runs no hooks',async t=>{
  const abi=await installed(t,`{x:{events:['beforeRun'],run:c=>log(c.event)}}`,{sdkVersion:'^9.0.0'});
  await assert.rejects(loadPlugins({projectDir:abi.project,packages:['hook-plugin'],capabilities:[]}),/requires SDK \^9\.0\.0/);
  const off=await installed(t,`{x:{events:['beforeRun','teardown'],run:c=>log(c.event)}}`);
  await writeFile(join(off.project,'miniperf.yaml'),stringify({scenarios:{cart:{steps:[{assert:true}]}}}));
  await runJourney(join(off.project,'miniperf.yaml'),{signal:never,directory:join(off.project,'out'),pluginDir:off.project});
  assert.deepEqual(await off.events(),[]);
});
