// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';

const cli=resolve('dist/cli.js');

/** The real command against a local target and a local collector. A run that cannot start its engine still tells which engine the plan named. */
async function rig(t){
  const dir=mkdtempSync(join(tmpdir(),'mp-usage-e2e-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const listen=async handler=>{const server=createServer(handler);server.listen(0,'127.0.0.1');await once(server,'listening');
    t.after(()=>{server.closeAllConnections();server.close();});return server;};
  const target=await listen((_,res)=>res.end('ok'));
  const events=[];
  const collector=await listen((req,res)=>{let body='';req.on('data',d=>body+=d);req.on('end',()=>{events.push(JSON.parse(body));res.statusCode=204;res.end();});});
  const home=join(dir,'home');mkdirSync(home);
  const base=`http://127.0.0.1:${target.address().port}`;
  const run=(args,env={})=>{
    const child=spawn(process.execPath,[cli,...args],{cwd:dir,stdio:['ignore','pipe','pipe'],
      env:{PATH:process.env.PATH,HOME:home,XDG_CONFIG_HOME:join(home,'.config'),MINIPERF_DISABLE_DOWNLOADS:'1',
        MINIPERF_TELEMETRY_URL:`http://127.0.0.1:${collector.address().port}/v1/miniperf/usage`,...env}});
    let stderr='';child.stderr.on('data',d=>stderr+=d);child.stdout.resume();
    return once(child,'close').then(([status])=>({status,stderr}));
  };
  // One run at a time, one event for it.
  const one=async(args,env)=>{events.length=0;const out=await run(args,env);assert.equal(events.length,1,args.join(' ')+' '+out.stderr);return {event:events[0],...out};};
  return {dir,home,base,events,run,one};
}

test('M13 a URL run: the built-in engine, the user count and a passed result',async t=>{
  const r=await rig(t);
  const {event,status}=await r.one(['run',r.base+'/','--users','2','--duration','2s']);
  assert.equal(status,0);
  assert.deepEqual([event.command,event.script,event.executors,event.browsers,event.users,event.result,event.error,event.ai],['run','journey',['http'],[],'2-10','passed',null,'none']);
  assert.deepEqual([event.firstRun,event.firstThisMonth,event.ci,event.source],[true,true,false,'local']);
  // The second command of the same machine is no longer first.
  assert.deepEqual(Object.values(Object.fromEntries(Object.entries((await r.one(['run',r.base+'/','--users','1','--duration','1s'])).event).filter(([k])=>['firstRun','firstThisMonth'].includes(k)))),[false,false]);
});

test('M13 M14 a script of each kind names its engine, before the engine starts',async t=>{
  const r=await rig(t);
  writeFileSync(join(r.dir,'plan.jmx'),'<jmeterTestPlan/>');
  writeFileSync(join(r.dir,'load.js'),"import http from 'k6/http';\nexport default function(){http.get('http://127.0.0.1:1/');}\n");
  const row=(executor,scenario)=>({execution:[{executor,scenario:'s',concurrency:3,'hold-for':'30s'}],scenarios:{s:scenario}});
  const configs={
    gatling:row('gatling',{script:'Simulation.scala'}),
    locust:row('locust',{script:'locustfile.py'}),
    selenium:row('selenium',{script:'test_page.py'}),
    playwright:row('playwright',{script:'page.spec.js'}),
    jmeter:row('jmeter',{script:'plan.jmx'}),
  };
  for(const [name,config] of Object.entries(configs))writeFileSync(join(r.dir,name+'.json'),JSON.stringify(config));
  const cases=[[['plan.jmx'],'jmx','jmeter'],[['load.js'],'k6','k6'],...Object.keys(configs).map(name=>[[name+'.json'],'yaml',name])];
  for(const [args,script,executor] of cases){
    const {event}=await r.one(args);
    assert.deepEqual([event.command,event.script,event.executors],['run',script,[executor]],args.join(' '));
    assert.equal(event.result,'error',args.join(' ')+' has no engine here, so it ends in an error');
    assert.equal(event.error,null);
  }
});

test('M14 a journey names its engine and browsers from the plan',async t=>{
  const r=await rig(t);
  const journey=(execution,scenario)=>JSON.stringify({version:1,scenarios:{s:scenario},execution:[{scenario:'s',...execution}]});
  const steps=[{go:r.base+'/'}];
  const files={
    'browser.yaml':journey({concurrency:2,iterations:1},{steps,browsers:['chromium','webkit']}),
    'api.yaml':journey({executor:'http',driver:'k6',concurrency:1,iterations:1},{steps:[{request:{url:r.base+'/',method:'GET'}}]}),
  };
  for(const [name,text] of Object.entries(files))writeFileSync(join(r.dir,name),text);
  const seen={};
  for(const name of Object.keys(files)){
    const {event}=await r.one(['run',name]);
    seen[name]=[event.script,event.executors,event.browsers];
    assert.equal(event.command,'run');assert.equal(event.script,'journey');
  }
  assert.deepEqual(seen['api.yaml'],['journey',['k6'],[]]);
  assert.deepEqual(seen['browser.yaml'],['journey',['journey'],['chromium','webkit']]);
});

// feature: workloadKeys/telemetry
test('telemetry: false in the personal file sends nothing; in a project file it is accepted and changes nothing',async t=>{
  const r=await rig(t);
  const execution=[{executor:'external-results-loader','data-file':'data.jtl'}];
  const lint=(name,extra)=>{writeFileSync(join(r.dir,name),JSON.stringify({execution,cli:{linter:{'lint-and-exit':true}},...extra}));return r.one([name]);};
  const known=await lint('known.json',{telemetry:false});
  assert.equal(known.status,0,known.stderr);
  assert.equal(known.event.command,'run','a project file cannot turn it off, only ~/.miniperf-rc');
  assert.notEqual((await lint('typo.json',{telemetri:false})).status,0);
  writeFileSync(join(r.home,'.miniperf-rc'),'telemetry: false\n');
  r.events.length=0;
  const off=await r.run(['known.json']);
  assert.equal(off.status,0,off.stderr);
  assert.deepEqual(r.events,[]);
});
