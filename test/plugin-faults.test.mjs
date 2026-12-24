// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {compilePlan} from '../dist/plan.js';
import {runSession} from '../dist/session.js';

// The fixture plugins are unsigned and these tests are not about signing. Each test file runs in its own process.
process.env.MINIPERF_ALLOW_UNSIGNED_PLUGINS='1';

// One packed plugin supplies every role with lifecycle hooks and a panel. FAULT picks the hook that misbehaves.
const source=`
import {appendFileSync} from 'node:fs';
const fault=()=>globalThis.pluginFault??{};
const call=(role,phase,value)=>{
  appendFileSync(fault().log,role+' '+phase+'\\n');
  if(fault().at!==role+' '+phase) return value;
  if(fault().kind==='hang') return new Promise(()=>{});
  if(fault().kind==='slow') return new Promise(resolve=>setTimeout(()=>resolve(value),300));
  throw Error('broken '+role+' '+phase);
};
const lifecycle=(role,check)=>Object.fromEntries(['prepare','startup','check','shutdown','postProcess']
  .map(phase=>[phase,async ctx=>phase==='check'?check(ctx):call(role,phase)]));
export default {
  manifest:{id:'fault',packageVersion:'1.0.0',get sdkVersion(){return fault().sdk??'^0.1.0'},configSchema:{type:'object'},hooks:[],sampleKinds:['case'],controls:[],capabilities:[]},
  contributions:{
    executors:{case:{create:()=>lifecycle('executor',async ctx=>{await ctx.emit({kind:'case',timestamp:Date.now(),label:'a'});
      // Keeps the run open long enough for the other roles to be checked.
      if(fault().busy) await new Promise(resolve=>setTimeout(resolve,300));
      return call('executor','check',true);})}},
    services:{svc:{create:()=>lifecycle('service',()=>call('service','check',fault().complete===true))}},
    listeners:{tap:{create:()=>({...lifecycle('listener',()=>call('listener','check',false)),onSample:()=>call('listener','onSample')})}},
    aggregators:{sum:{create:()=>({...lifecycle('aggregator',()=>call('aggregator','check',false)),onSample:()=>call('aggregator','onSample')})}},
    provisioners:{host:{create:()=>lifecycle('provisioner',async ctx=>{
      await ctx.emit({kind:'observation',timestamp:1000,timestampMs:1000,scenarioId:'s',executor:'fault:host',label:'hosted',sampleKind:'transaction',outcome:'passed',elapsedMs:2});
      return call('provisioner','check',true);})}},
    readers:{lines:{create:()=>lifecycle('reader',async ctx=>{
      await ctx.emit({kind:'observation',timestamp:Date.now(),label:'a',sampleKind:'transaction',outcome:'passed',elapsedMs:1});
      return call('reader','check',true);})}},
    reporters:{out:{onSample:()=>call('reporter','onSample'),flush:()=>call('reporter','flush'),shutdown:()=>call('reporter','shutdown')}},
    panels:{view:{render:()=>'panel'}},
  },
};`;

// feature: pluginContributions/executors pluginContributions/provisioners pluginContributions/services pluginContributions/readers pluginContributions/listeners pluginContributions/aggregators pluginContributions/reporters
test('a packed plugin tears down every role after a fault or a hung hook',{timeout:120000},async t=>{
  const root=await mkdtemp(join(tmpdir(),'plugin-faults-'));
  t.after(()=>{delete globalThis.pluginFault;return rm(root,{recursive:true,force:true});});
  const plugin=join(root,'plugin'),project=join(root,'project');
  await mkdir(plugin);await mkdir(project);
  await writeFile(join(plugin,'package.json'),JSON.stringify({name:'fault-plugin',version:'1.0.0',type:'module',exports:'./index.js'}));
  await writeFile(join(plugin,'index.js'),source);
  await writeFile(join(project,'package.json'),JSON.stringify({name:'p',version:'1.0.0',private:true}));
  execFileSync('npm',['pack','--silent','--pack-destination',root],{cwd:plugin,stdio:'pipe'});
  execFileSync('npm',['install','--ignore-scripts','--no-audit','--no-fund','--offline',join(root,'fault-plugin-1.0.0.tgz')],{cwd:project,stdio:'pipe'});

  await writeFile(join(project,'data.txt'),'a\n');

  async function run(name,fault,{plugins=['fault-plugin'],config:over={},signal,...options}={pluginTimeoutMs:100}) {
    const log=join(root,name);
    await writeFile(log,'');
    globalThis.pluginFault={log,...fault};
    const config={settings:{plugins,'check-interval':'5ms'},execution:[{executor:'fault:case',scenario:{label:'a'}}],
      services:[{module:'fault:svc'}],reporting:['fault:out']};
    for(const [key,value] of Object.entries(over))
      config[key]=key==='settings'?{...config.settings,...value}:value;
    let error;
    let panels;
    await runSession(compilePlan(config),config,{projectDir:project,artifactsDir:join(root,name+'-artifacts'),
      signal,...options,onPanels:list=>{panels=list.map(p=>p.id);}}).catch(e=>{error=e;});
    return {error,panels,calls:(await readFile(log,'utf8')).trim().split('\n')};
  }
  const once=(result,calls,name)=>{for(const call of calls)
    assert.equal(result.calls.filter(line=>line===call).length,1,`${name}: ${call} in ${result.calls}`);};
  const timedOut=phase=>new RegExp(`${phase}\\(\\) did not finish within 100 ms`);
  const healthy=await run('healthy',{});
  assert.equal(healthy.error,undefined);
  assert.deepEqual(healthy.panels,['fault:view']);

  const teardown=['executor shutdown','service shutdown','reporter shutdown','reporter flush','executor postProcess','service postProcess'];
  for(const [at,kind] of [['executor check','throw'],['service check','hang'],['service shutdown','hang'],
    ['service postProcess','hang'],['reporter flush','hang'],['reporter shutdown','throw']]) {
    const result=await run(at.replace(' ','-')+'-'+kind,{at,kind,busy:at==='service check'});
    assert.match(String(result.error?.message),kind==='hang'?timedOut(at.split(' ')[1]):new RegExp('broken '+at),at+' '+kind);
    once(result,teardown,at+' '+kind);
  }

  const consumers={settings:{aggregator:'fault:sum','sample-listeners':['fault:tap']},modules:{'fault:sum':{},'fault:tap':{}}};
  for(const role of ['listener','aggregator']) for(const phase of ['onSample','check','shutdown','postProcess']) {
    const name=role+' '+phase,result=await run(name.replace(' ','-'),{at:name,kind:'hang',busy:phase==='check'},{config:consumers,pluginTimeoutMs:100});
    assert.match(String(result.error?.message),timedOut(phase),name);
    once(result,[...teardown,'listener shutdown','aggregator shutdown','listener postProcess','aggregator postProcess'],name);
  }

  // A workload may run all of its load inside one check() call.
  const reader={config:{execution:[{executor:'external-results-loader','data-format':'fault:lines','data-file':'data.txt'}]}};
  const hosted={config:{provisioning:'fault:host'}};
  for(const [role,{config},sample] of [['reader',reader,['a','passed',1]],['provisioner',hosted,['hosted','passed',2]]]) {
    const samples=[];
    const loaded=await run(role+'-samples',{},{config:{...consumers,...config},onSample:s=>{samples.push([s.label,s.outcome,s.elapsedMs]);}});
    assert.equal(loaded.error,undefined);
    assert.deepEqual(samples,[sample],'the sample of the '+role);
    once(loaded,[role+' check','listener onSample','aggregator onSample','reporter onSample'],role+' samples');
    assert.ok(!loaded.calls.some(line=>line.startsWith('executor')),role+' replaces the executor: '+loaded.calls);
  }
  for(const [role,extra] of [['executor',{}],['reader',reader],['provisioner',hosted]]) {
    const name=role+' check';
    const slow=await run(role+'-slow',{at:name,kind:'slow'},{...extra,pluginTimeoutMs:100});
    assert.equal(slow.error,undefined,role+' slow check');
    // A ref'd timer: AbortSignal.timeout() would let the idle test process exit first.
    const stop=new AbortController(),timer=setTimeout(()=>stop.abort(),400);
    const stopped=await run(role+'-stopped',{at:name,kind:'hang'},{...extra,pluginTimeoutMs:100,signal:stop.signal});
    clearTimeout(timer);
    assert.ok(stopped.error,role+' stopped');
    once(stopped,[role+' shutdown',role+' postProcess','service shutdown'],role+' stopped');
    for(const phase of ['shutdown','postProcess']) {
      const result=await run(role+'-'+phase,{at:role+' '+phase,kind:'hang'},{...extra,pluginTimeoutMs:100});
      assert.match(String(result.error?.message),timedOut(phase),role+' '+phase);
    }
  }
  // A service that completes the run is no failure, so the stuck check is what fails it.
  const stuck=await run('stuck',{at:'executor check',kind:'hang',complete:true});
  assert.match(String(stuck.error?.message),timedOut('check'));
  once(stuck,teardown,'stuck');

  const set=await run('setting',{at:'service shutdown',kind:'hang'},{config:{settings:{'plugin-timeout':'100ms'}}});
  assert.match(String(set.error?.message),timedOut('shutdown'));
  const raised=await run('raised',{at:'service shutdown',kind:'slow'},{config:{settings:{'plugin-timeout':'5s'}}});
  assert.equal(raised.error,undefined);
  const invalid=await run('invalid',{},{config:{settings:{'plugin-timeout':0}}});
  assert.match(String(invalid.error?.message),/plugin-timeout/);

  const incompatible=await run('abi',{sdk:'^9.0.0'});
  assert.match(String(incompatible.error?.message),/requires SDK \^9\.0\.0/);
  assert.deepEqual(incompatible.calls,[''],'rejected before any hook');

  const disabled=await run('disabled',{},{plugins:[]});
  assert.match(String(disabled.error?.message),/fault:/);
  assert.deepEqual(disabled.calls,['']);
});
