// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, writeFile, readdir} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {join, resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {stringify} from 'yaml';
// The registry reads this once, when first imported below.
process.env.PLAYWRIGHT_BROWSERS_PATH=resolve('.doctor-no-browsers');
const {launchBrowser}=await import('../dist/journey/browser.js');

async function fixture(t) {
  const cwd=await mkdtemp(resolve('.doctor-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const env={...process.env,PATH:cwd,PLAYWRIGHT_BROWSERS_PATH:cwd,PRIVATE_TOKEN:'do-not-log-this'};
  const put=(name,body)=>writeFile(join(cwd,name),typeof body==='string'?body:stringify(body),{mode:0o700});
  const run=async (...args)=>{
    try {
      const {stdout}=await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),...args],{cwd,env,timeout:15000});
      return {code:0,stdout};
    } catch (e) {
      assert.equal(e.code,1,e.stderr);
      return {code:e.code,stdout:e.stdout};
    }
  };
  return {cwd,put,run,env};
}

test('discovery identifies executable tools without running them or reporting login status',async t=>{
  const {cwd,put,run}=await fixture(t);
  await put(process.platform==='win32'?'codex.exe':'codex','#!/bin/sh\necho called > invocation\n');
  const {stdout,code}=await run('ai','discover','--json');
  const {providers}=JSON.parse(stdout);
  assert.equal(code,0);
  assert.equal(providers.find(p=>p.name==='codex').installed,true);
  assert.equal(providers.find(p=>p.name==='claude').installed,false);
  for(const name of ['agy','cursor']){
    const provider=providers.find(p=>p.name===name);
    assert.equal(provider.installed,false);
    assert.equal(provider.visual,true);
    assert.match(provider.detail,/ACP image input/);
  }
  const human=await run('ai','discover');
  for(const name of ['agy','cursor'])
    assert.ok(human.stdout.includes('--provider '+name+' (compile and conditional visual runtime)'));
  assert.ok(providers.some(p=>p.name==='local'));
  assert.doesNotMatch(stdout,/do-not-log-this/);
  assert.ok(!(await readdir(cwd)).includes('invocation'));
});

test('API-only project checks neither contact endpoints nor import project code',async t=>{
  const {cwd,put,run}=await fixture(t);
  await put('module.mjs','import {writeFileSync} from "node:fs"; writeFileSync("invocation","called");');
  await put('miniperf.yaml',{
    tools:{shop:'./module.mjs'},
    scenarios:{api:{steps:[{call:'shop.seed'},{request:{url:'https://example.invalid/${secret.PRIVATE_TOKEN}'}}]}}
  });
  const result=await run('doctor','--secret','PRIVATE_TOKEN','--json');
  assert.equal(result.code,0,result.stdout);
  assert.equal(JSON.parse(result.stdout).ok,true);
  assert.doesNotMatch(result.stdout,/do-not-log-this|example.invalid/);
  assert.deepEqual((await readdir(cwd)).sort(),['miniperf.yaml','module.mjs']);
  assert.match((await run('doctor','--secret','PRIVATE_TOKEN')).stdout,/trust-tools/);
});

// feature: commands/doctor
test('doctor says how the engines get onto the machine',async t=>{
  const {put,run,env}=await fixture(t);
  await put('api.yaml',{apiVersion:'miniperf.io/v1',kind:'Project',name:'Engines',scenarios:[{name:'One',steps:[{http:{method:'GET',url:'https://example.com/'}}]}]});
  assert.match((await run('doctor','api.yaml')).stdout,/^Engines: MiniPerf installs what a test needs at its first run\. .*miniperf --install-tools CONFIG$/m);
  env.MINIPERF_DISABLE_DOWNLOADS='1';
  assert.match((await run('doctor','api.yaml')).stdout,/^Engines: downloads are off/m);
});

test('doctor catches nested browser, provider and credential requirements before traffic',async t=>{
  const {put,run}=await fixture(t);
  await put('shop.yaml',{browser:{name:'chromium',executablePath:'missing-executable'},scenarios:{
    shop:{steps:[{if:true,then:[{ai:{mode:'runtime',action:'assert',instruction:'Verify red dress'}}]},
      {type:{css:'#email',value:'${secret.USER_EMAIL}'}}]}
  }});
  const {code,stdout}=await run('doctor','shop.yaml','--json');
  assert.equal(code,1);
  assert.equal(JSON.parse(stdout).ok,false);
  assert.match(stdout,/secret set USER_EMAIL/);
  assert.match(stdout,/--provider/);
  assert.match(stdout,/executablePath/);
});

test('explicit missing, empty and invalid projects produce machine-readable failure',async t=>{
  const {put,run}=await fixture(t);
  await put('broken.yaml','scenarios: bad');
  await put('empty.yaml',{scenarios:{draft:{steps:[]}}});
  for (const project of ['broken.yaml','empty.yaml','missing.yaml']) {
    const {stdout,code}=await run('doctor',project,'--json');
    assert.equal(code,1);
    assert.equal(JSON.parse(stdout).ok,false);
  }
  assert.equal((await run('doctor')).code,0);
});

test('offline diagnostics validate provider settings and remote sessions without launching or connecting',async t=>{
  const {cwd,put,run,env}=await fixture(t);
  await put('guard.cjs',`
    const block=()=>{require('node:fs').writeFileSync('invocation','called'); process.exit(77)};
    const cp=require('node:child_process');
    for (const key of ['exec','execSync','spawn','spawnSync','execFile','execFileSync','fork']) cp[key]=block;
    require('node:net').Socket.prototype.connect=block;
    global.fetch=block;
    require('node:module').syncBuiltinESMExports();
  `);
  env.NODE_OPTIONS='--require ./guard.cjs';
  await put('miniperf.yaml',{
    browser:{name:'chromium',cdp:'http://localhost:9222'},
    scenarios:{visual:{steps:[{ai:{mode:'runtime',action:'assert',instruction:'Verify visual'}}]}}
  });
  const result=await run('doctor','--json','--provider','local','--model','vision','--endpoint','http://127.0.0.1:9888/v1');
  assert.equal(result.code,0,result.stdout);
  assert.match(result.stdout,/connectivity separately/);
  for(const [name,command] of [['agy','agy'],['cursor','cursor-agent']]){
    const absent=await run('doctor','--json','--provider',name);
    assert.equal(absent.code,1);
    assert.ok(JSON.parse(absent.stdout).checks.some(c=>c.name==='provider'&&c.status==='error'&&c.detail.includes('Install '+command)));
    await put(command+(process.platform==='win32'?'.exe':''),'#!/bin/sh\necho called > invocation\n');
    const present=await run('doctor','--json','--provider',name);
    assert.equal(present.code,0,present.stdout);
    const {checks,providers}=JSON.parse(present.stdout);
    assert.equal(providers.find(p=>p.name===name).installed,true);
    assert.ok(checks.some(c=>c.name==='provider'&&c.status==='warning'&&/ACP image input/.test(c.detail)));
  }
  const missing=await run('doctor','--json','--provider','local');
  assert.equal(missing.code,1);
  assert.match(missing.stdout,/--endpoint/);
  assert.ok(!(await readdir(cwd)).includes('invocation'));
});

test('browser incompatibility diagnostics omit source keys and remote credentials',async t=>{
  const {put,run}=await fixture(t);
  for (const [options,reason] of [
    [{device:'iPhone 13'},/Firefox.*mobile/],
    [{cdp:'https://example.invalid/do-not-log-this'},/CDP/],
    [{'do-not-log-this':true},/browser compatibility/],
  ]) {
    await put('miniperf.yaml',{browser:'firefox',scenarios:{
      demo:{browser:options,steps:[{go:'https://example.invalid/'}]}
    }});
    const result=await run('doctor','--json');
    assert.equal(result.code,1);
    assert.match(result.stdout,reason);
    assert.doesNotMatch(result.stdout,/do-not-log-this|example.invalid/);
  }
});

test('doctor reports implicit browser dependencies and runtime decisions in do blocks',async t=>{
  const {put,run}=await fixture(t);
  for(const step of [
    {request:{url:'https://example.invalid/',cookieTransfer:'both'}},
    {assert:{css:'#total',expected:'100'}},
    {'for-each':{elements:'#line'},do:[{request:{url:'https://example.invalid/'}}]},
    {repeat:2,do:[{ai:{mode:'runtime',action:'assert',instruction:'Check total'}}]}
  ]){
    await put('miniperf.yaml',{browser:{executablePath:'missing-executable'},scenarios:{demo:{steps:[step]}}});
    const result=await run('doctor','--json');
    assert.equal(result.code,1);
    assert.match(result.stdout,/executablePath/);
    if(step.repeat) assert.match(result.stdout,/--provider NAME/);
  }
});

test('doctor checks total fixed iteration demand before workers start',async t=>{
  const {put,run}=await fixture(t);
  const project={execution:[{scenario:'shop',concurrency:3,iterations:2}],
    scenarios:{shop:{steps:[{request:{url:'https://example.test'}}]}},
    datasets:{orders:{rows:Array.from({length:5},(_,id)=>({id})),allocation:'unique-per-iteration'}}};
  await put('shop.yaml',project);
  const short=await run('doctor','shop.yaml','--json');
  assert.equal(short.code,1);
  assert.match(short.stdout,/6 rows, found 5/);
  project.datasets.orders.rows.push({id:5});
  await put('shop.yaml',project);
  assert.equal((await run('doctor','shop.yaml','--json')).code,0);
});

// feature: cliFlags/model
// feature: cliFlags/provider
test('HTTP runtime checks require a model without requiring any browser installation',async t=>{
  const {put,run}=await fixture(t);
  await put('api.yaml',{
    execution:[{scenario:'stock',executor:'http'}],
    scenarios:{stock:{steps:[
      {request:{url:'https://example.invalid/books'}},
      {mode:'runtime',ai:'Is this book available today?'}
    ]}}
  });
  const missing=await run('doctor','api.yaml','--json');
  assert.equal(missing.code,1);
  assert.deepEqual(JSON.parse(missing.stdout).checks.filter(c=>c.status==='error').map(c=>c.name),['provider']);
  const ready=await run('doctor','api.yaml','--provider','local','--model','local','--endpoint','http://127.0.0.1:8080/v1','--json');
  assert.equal(ready.code,0,ready.stdout);
  const plan=await run('plan','api.yaml','--explain');
  assert.match(plan.stdout,/HTTP journey/);
  assert.match(plan.stdout,/1 decision at peak demand/);
});

// feature: cliFlags/cost-per-request
test('doctor bounds runtime requests and cost, warns about agent capacity and validates plugin selection',async t=>{
  const {put,run}=await fixture(t);
  await put('miniperf.yaml',{execution:[{scenario:'main',executor:'http',concurrency:6,iterations:2}],scenarios:{main:{steps:[
    {request:{url:'http://127.0.0.1:1/',status:200}},{mode:'runtime',ai:'Is this book available today?'}]}}});
  const priced=JSON.parse((await run('doctor','--provider','codex','--cost-per-request','0.01','--json')).stdout);
  assert.equal(priced.estimate.concurrentUsers,6);
  assert.equal(priced.estimate.maxRequests,12);
  assert.equal(priced.estimate.maxCostUsd,0.12);
  assert.ok(priced.checks.some(c=>c.name==='capacity'&&c.status==='warning'&&/4 agent processes/.test(c.detail)));
  const unpriced=JSON.parse((await run('doctor','--provider','local','--model','m','--endpoint','http://127.0.0.1:1/v1','--json')).stdout);
  assert.equal(unpriced.estimate.maxCostUsd,null);
  const plugin=['doctor','--provider','plugin:journey-probe#probe:chat','--model','m','--endpoint','http://127.0.0.1:1/v1','--json'];
  const missing=JSON.parse((await run(...plugin)).stdout);
  assert.ok(missing.checks.some(c=>c.name==='provider'&&c.status==='error'&&/Install journey-probe/.test(c.detail)));
});

test('a missing browser and encoder are installed by the first run, and without downloads the matching command is named',async t=>{
  const {put,run,cwd,env}=await fixture(t);
  const {version}=createRequire(import.meta.url)('playwright-core/package.json');
  await put('shop.yaml',{browser:{name:'firefox',recording:{video:true}},scenarios:{shop:{steps:[{go:'https://example.invalid/'}]}}});
  const online=JSON.parse((await run('doctor','shop.yaml','--json')).stdout).checks.filter(c=>c.name==='browser');
  assert.deepEqual(online.map(c=>c.status),['warning','warning']);
  assert.match(online.map(c=>c.detail).join(),/The first run installs the video encoder.*The first run installs firefox/s);
  env.MINIPERF_DISABLE_DOWNLOADS=process.env.MINIPERF_DISABLE_DOWNLOADS='1';
  t.after(()=>delete process.env.MINIPERF_DISABLE_DOWNLOADS);
  const {code,stdout}=await run('doctor','shop.yaml','--json');
  assert.equal(code,1);
  const details=JSON.parse(stdout).checks.filter(c=>c.name==='browser'&&c.status==='error').map(c=>c.detail).join('\n');
  assert.ok(details.includes('npx playwright-core@'+version+' install firefox'),details);
  assert.ok(details.includes('npx playwright-core@'+version+' install ffmpeg'),details);
  await assert.rejects(launchBrowser('firefox',{recording:{video:true}},AbortSignal.timeout(5000),cwd),/install (firefox|ffmpeg)/);
});

test('documented Playwright install commands pin the shipped release',async()=>{
  const {version}=createRequire(import.meta.url)('playwright-core/package.json');
  const documented=[...(await readFile(resolve('site/guides/browser-sessions.md'),'utf8')).matchAll(/playwright-core@(\d+\.\d+\.\d+)/g)].map(m=>m[1]);
  assert.ok(documented.length);
  assert.deepEqual([...new Set(documented)],[version]);
});

test('doctor requires an explicit decision provider and checks native prerequisites without a launch',async t=>{
  const {put,run,env,cwd}=await fixture(t);
  const local=['--provider','local','--model','fixture','--endpoint','http://127.0.0.1:1/v1'];
  const request=id=>({id,request:{url:'https://example.invalid/'+id,status:202}});
  const steps=[request('order'),{if:{ai:'Private order question?'},then:[request('ship')]}];
  const save=driver=>put('shop.yaml',{version:1,execution:[{scenario:'shop',executor:'http',driver}],scenarios:{shop:{steps}}});
  await save(undefined);
  const missing=await run('doctor','shop.yaml','--json');
  assert.equal(missing.code,1);
  assert.deepEqual(JSON.parse(missing.stdout).checks.filter(c=>c.status==='error').map(c=>c.name),['provider']);
  const ready=await run('doctor','shop.yaml','--json',...local);
  assert.equal(ready.code,0,ready.stdout);
  assert.match(ready.stdout,/decide/);
  assert.doesNotMatch(ready.stdout,/Private order question|example\.invalid/);
  assert.equal(JSON.parse(ready.stdout).estimate.maxRequests,1);
  await save('k6');
  env.MINIPERF_K6_PATH=join(cwd,'missing-k6');
  const absent=await run('doctor','shop.yaml','--json',...local);
  assert.equal(absent.code,1);
  assert.match(absent.stdout,/MINIPERF_K6_PATH/);
  await put('missing-k6','#!/bin/sh\necho called > invocation\n');
  const installed=await run('doctor','shop.yaml','--json',...local);
  assert.equal(installed.code,0,installed.stdout);
  assert.match(installed.stdout,/--allow-generated/);
  assert.ok(!(await readdir(cwd)).includes('invocation'));
});
