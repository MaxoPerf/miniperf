// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdirSync,mkdtempSync,readdirSync,renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';

const dist=resolve('dist/cli.js');

/** The command of the packed archive, beside the dependencies of this checkout. Nothing is installed. */
function packed(t){
  const work=mkdtempSync(join(tmpdir(),'mp-usage-pack-'));
  t.after(()=>rmSync(work,{recursive:true,force:true}));
  const name=execFileSync('npm',['pack','--silent','--ignore-scripts','--pack-destination',work],{encoding:'utf8',shell:process.platform==='win32'}).trim();
  execFileSync('tar',['-xzf',name],{cwd:work});
  const modules=join(work,'node_modules');mkdirSync(join(modules,'@maxoperf'),{recursive:true});
  const link=(name)=>symlinkSync(resolve('node_modules',name),join(modules,name),'junction');
  for(const entry of readdirSync('node_modules',{withFileTypes:true}))if(entry.name!=='@maxoperf'&&!entry.name.startsWith('.')&&!entry.isFile())link(entry.name);
  link('@maxoperf/miniperf-sdk');
  renameSync(join(work,'package'),join(modules,'@maxoperf','miniperf'));
  return join(modules,'@maxoperf','miniperf','dist','cli.js');
}

/** The real command against a local target and a local collector. A run that cannot start its engine still tells which engine the plan named. */
async function rig(t,cli=dist){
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

test('M13 a URL run of the packed command: the built-in engine, the user count and a passed result',async t=>{
  const r=await rig(t,packed(t));
  const {event,status}=await r.one(['run',r.base+'/','--users','2','--duration','2s']);
  assert.equal(status,0);
  assert.deepEqual([event.command,event.script,event.executors,event.browsers,event.users,event.result,event.error,event.ai],['run','journey',['http'],[],'2-10','passed',null,'none']);
  assert.deepEqual([event.firstRun,event.firstThisMonth,event.ci,event.source],[true,true,false,'local']);
  // The second command of the same machine is no longer first.
  assert.deepEqual(Object.values(Object.fromEntries(Object.entries((await r.one(['run',r.base+'/','--users','1','--duration','1s'])).event).filter(([k])=>['firstRun','firstThisMonth'].includes(k)))),[false,false]);
});

test('M13 M14 a script of each kind names its engine, before the engine starts',async t=>{
  const row=(executor,scenario)=>JSON.stringify({execution:[{executor,scenario:'s',concurrency:3,'hold-for':'1s'}],scenarios:{s:scenario}});
  const jmx='<jmeterTestPlan/>';
  const cases=[
    ['plan.jmx','jmx','jmeter',jmx],
    ['load.js','k6','k6',"import http from 'k6/http';\nthrow new Error('stop');\nexport default function(){http.get('http://127.0.0.1:1/');}\n"],
    ['gatling.json','yaml','gatling',row('gatling',{script:'Simulation.scala'})],
    ['locust.json','yaml','locust',row('locust',{script:'locustfile.py'})],
    ['selenium.json','yaml','selenium',row('selenium',{script:'test_page.py'})],
    ['playwright.json','yaml','playwright',row('playwright',{script:'page.spec.js'})],
    ['jmeter.json','yaml','jmeter',row('jmeter',{script:'plan.jmx'})],
  ];
  // Each case has its own machine and collector, so they run four at a time.
  const check=async([file,script,executor,text])=>{
    const r=await rig(t);
    writeFileSync(join(r.dir,'plan.jmx'),jmx);
    writeFileSync(join(r.dir,file),text);
    const {event}=await r.one([file]);
    assert.deepEqual([event.command,event.script,event.executors],['run',script,[executor]],file);
    assert.equal(event.result,'error',file+' has no engine here or a script that cannot start, so it ends in an error');
    assert.equal(event.error,null);
  };
  for(let at=0;at<cases.length;at+=4)await Promise.all(cases.slice(at,at+4).map(check));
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
  // The other browser drivers only run projects that ask the AI something. The provider here refuses, after the plan is known.
  for(const driver of ['k6-browser','selenium']){
    writeFileSync(join(r.dir,driver+'.yaml'),JSON.stringify({version:1,scenarios:{s:{steps:[...steps,{decide:{ai:'Ready?'},save:'ready'}]}},execution:[{scenario:'s',executor:'browser',driver}]}));
    const {event}=await r.one(['run',driver+'.yaml','--allow-generated','--compile-provider','local','--compile-endpoint',r.base+'/v1','--compile-model','none']);
    assert.deepEqual([event.executors,event.browsers,event.ai,event.result],[[driver],['chrome'],'compile','error'],driver);
  }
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
