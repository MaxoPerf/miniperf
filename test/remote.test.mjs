// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { remoteExecutors } from '../dist/executors/remote.js';

const scenarioId='cart';
const ctx=(events, signal=new AbortController().signal)=>({signal,emit:async e=>events.push(e),reportFailure:()=>{}});
async function serverFixture(options={}) {
 const calls=[];let readAttempts=0, running=Boolean(options.running);
 const server=createServer(async(req,res)=>{const u=new URL(req.url,'http://127.0.0.1');const parts=[];for await(const part of req)parts.push(part);const body=Buffer.concat(parts);calls.push({path:u.pathname,params:Object.fromEntries(u.searchParams),body:body.toString()});res.setHeader('content-type','application/json');
  if(u.pathname==='/info')return res.end(JSON.stringify({rootPath:'/fixture',os:'linux'}));
  if(u.pathname==='/upload')return res.end('{}');
  if(u.pathname==='/command'){const c=JSON.parse(body);
    if(c.command.startsWith('sh ') && options.onLaunch){options.onLaunch(); await new Promise(resolve=>setTimeout(resolve,100));}
    if(c.command.startsWith('kill '))running=false;return res.end(JSON.stringify({pid:options.badPid?'invalid':42,output:c.command.includes('-o args=')&&running?(options.wrongIdentity?'sh /unrelated/run.sh':`sh ${c.workingDir}/run.sh`):c.command.startsWith('ps ')&&running?'42':''}));}
  if(u.pathname==='/file'){if(u.searchParams.get('path').endsWith('cases.ndjson')){res.statusCode=404;return res.end('{}');}if(u.searchParams.get('path').endsWith('kpi.jtl') && readAttempts++===0){res.statusCode=503;return res.end('{}');}const content=u.searchParams.get('path').endsWith('exit.status')?(options.exit??'0'):(u.searchParams.get('path').endsWith('report.xml')||u.searchParams.get('path').endsWith('TEST-junit-jupiter.xml'))?'<testsuite timestamp="2026-01-01T00:00:00Z"><testcase classname="case" name="passes" time="0.01"/><testcase classname="case" name="fails" time="0.02"><failure message="bad"/></testcase></testsuite>':u.searchParams.get('path').endsWith('report.json')?JSON.stringify(options.report??{suites:[{specs:[{title:'checkout',tests:[{results:[{status:'passed',duration:10,startTime:'2026-01-01T00:00:00Z'}]}]}]}]}):(options.jtl??'timeStamp,elapsed,label,responseCode,responseMessage,success\n1000,10,checkout,200,OK,true\n');const offset=Number(u.searchParams.get('offset'));return res.end(JSON.stringify({chunk:Buffer.from(content.slice(offset,offset+17)).toString('base64')}));}
  res.statusCode=404;res.end('{}');
 });await new Promise(r=>server.listen(0,'127.0.0.1',r));return {server,calls,url:`http://127.0.0.1:${server.address().port}`};
}

/** The native command of the wrapper that the bridge had to start, with the run directory as '.'. */
function launched({calls}) {
 const {command,workingDir:root}=calls.filter(c=>c.path==='/command').map(c=>JSON.parse(c.body)).find(c=>c.command.startsWith('sh '));
 assert.equal(command,`sh '${root}/run.sh'`);
 return /^setsid (.*) >'\S+\/worker\.log' /m.exec(calls.find(c=>c.params.path===root+'/run.sh').body)[1].replaceAll(root,'.');
}

// integration feature: executors/remote-jmeter
test('remote JMeter uploads only named files, starts a fixed process, retries and drains JTL once',async()=>{
 const fixture=await serverFixture(),dir=await mkdtemp(join(tmpdir(),'remote-test-'));try{await writeFile(join(dir,'case.jmx'),'<jmeterTestPlan/>');const events=[],context=ctx(events);
 const instance=await remoteExecutors['remote-jmeter'].create({scenario:{script:'case.jmx'},scenarioId,projectDir:dir,moduleSettings:{'bridge-url':fixture.url}},context);
 await instance.prepare(context);await instance.startup(context);assert.equal(await instance.check(context),true);assert.equal(await instance.check(context),true);await instance.shutdown(context);await instance.postProcess(context);
 assert.equal(events.filter(e=>e.kind==='observation').length,1);assert.equal(events[0].scenarioId,scenarioId);assert.equal(events[0].executor,'remote-jmeter');assert.equal(events[0].outcome,'passed');
 assert.ok(fixture.calls.some(c=>c.path==='/upload'&&c.body.includes('<jmeterTestPlan/>')));const files=fixture.calls.filter(c=>c.path==='/file'&&c.params.path.endsWith('kpi.jtl'));assert.equal(files[0].params.offset,'0');assert.equal(files[1].params.offset,'0');assert.ok(files.some(c=>Number(c.params.offset)>0));
 assert.equal(launched(fixture),"jmeter -n -t './case.jmx' -l './kpi.jtl' -Jjmeter.save.saveservice.autoflush=true");
 }finally{await new Promise(r=>fixture.server.close(r));await rm(dir,{recursive:true,force:true});}
});

test('remote rejects an unconfigured bridge and unsupported modes before a remote command',async()=>{
 const context=ctx([]);assert.throws(()=>remoteExecutors['remote-jmeter'].create({scenario:{script:'x'},scenarioId},context),/bridge-url/);
 assert.throws(()=>remoteExecutors['remote-junit'].create({scenario:{script:'x'},scenarioId,moduleSettings:{'bridge-url':'http://127.0.0.1:1'}},context),/test JAR/);
 assert.throws(()=>remoteExecutors['remote-selenium'].create({scenario:{script:'x'},scenarioId,moduleSettings:{'bridge-url':'http://127.0.0.1:1'}},context),/only supports explicit pytest/);
});


test('interrupt terminates the owned remote PID and waits for observed exit',async()=>{
 const fixture=await serverFixture({running:true}),dir=await mkdtemp(join(tmpdir(),'remote-test-'));try{await writeFile(join(dir,'case.jmx'),'<jmeterTestPlan/>');const context=ctx([]);
 const instance=remoteExecutors['remote-jmeter'].create({scenario:{script:'case.jmx'},scenarioId,projectDir:dir,moduleSettings:{'bridge-url':fixture.url}},context);
 await instance.prepare(context);await instance.startup(context);assert.equal(await instance.check(context),false);await instance.shutdown(context);await instance.postProcess(context);
 const commands=fixture.calls.filter(c=>c.path==='/command').map(c=>JSON.parse(c.body).command);assert.ok(commands.includes('kill -TERM 42'));assert.ok(commands.filter(c=>c.startsWith('ps -p 42')).length>=2);
 }finally{await new Promise(r=>fixture.server.close(r));await rm(dir,{recursive:true,force:true});}
});

test('a failed native exit retains samples but fails the run',async()=>{
 const fixture=await serverFixture({exit:'2'}),dir=await mkdtemp(join(tmpdir(),'remote-test-'));try{await writeFile(join(dir,'case.jmx'),'<jmeterTestPlan/>');const events=[],context=ctx(events);
 const instance=remoteExecutors['remote-jmeter'].create({scenario:{script:'case.jmx'},scenarioId,projectDir:dir,moduleSettings:{'bridge-url':fixture.url}},context);
 await instance.prepare(context);await instance.startup(context);await assert.rejects(instance.check(context),/exited 2/);assert.equal(events.filter(e=>e.kind==='observation').length,1);await instance.shutdown(context);await instance.postProcess(context);
 }finally{await new Promise(r=>fixture.server.close(r));await rm(dir,{recursive:true,force:true});}
});

test('rejects unsupported load overrides and escaping resource paths',()=>{
 const context=ctx([]), base={scenario:{script:'case.jmx'},scenarioId,moduleSettings:{'bridge-url':'http://127.0.0.1:1'}};
 assert.throws(()=>remoteExecutors['remote-jmeter'].create({...base,concurrency:10},context),/does not yet support/);
 assert.throws(()=>remoteExecutors['remote-jmeter'].create({...base,scenario:{script:'case.jmx',files:['../escape']}},context),/relative paths/);
});


test('never signals a reused PID whose command does not match the started wrapper',async()=>{
 const fixture=await serverFixture({running:true,wrongIdentity:true}),dir=await mkdtemp(join(tmpdir(),'remote-test-'));try{await writeFile(join(dir,'case.jmx'),'<jmeterTestPlan/>');const context=ctx([]);
 const instance=remoteExecutors['remote-jmeter'].create({scenario:{script:'case.jmx'},scenarioId,projectDir:dir,moduleSettings:{'bridge-url':fixture.url}},context);
 await instance.prepare(context);await instance.startup(context);await assert.rejects(instance.shutdown(context),/identity changed/);await instance.postProcess(context);
 assert.equal(fixture.calls.filter(c=>c.path==='/command').map(c=>JSON.parse(c.body).command).some(c=>c.startsWith('kill ')),false);
 }finally{await new Promise(r=>fixture.server.close(r));await rm(dir,{recursive:true,force:true});}
});


// integration feature: executors/remote-pytest executors/remote-playwright
for(const [id,extension,expected,command] of [
 ['remote-pytest','py',['passed','failed'],"python -m pytest -p miniperf_cases './case.py' --junitxml='./report.xml'"],
 ['remote-playwright','spec.js',['passed'],"env PLAYWRIGHT_JSON_OUTPUT_NAME='./report.json' npx --no-install playwright test '/^./case\\.spec\\.js$/' --reporter='./miniperf_cases.cjs,json' '--workers' '1' '--repeat-each' '1'"],
]) test(`${id} uploads native input and reads shared functional result`,async()=>{
 const fixture=await serverFixture(),dir=await mkdtemp(join(tmpdir(),'remote-test-'));try{const file=`case.${extension}`;await writeFile(join(dir,file),'native fixture');const events=[],context=ctx(events);
 const instance=remoteExecutors[id].create({scenario:{script:file},scenarioId,projectDir:dir,moduleSettings:{'bridge-url':fixture.url}},context);
 await instance.prepare(context);await instance.startup(context);assert.equal(await instance.check(context),true);await instance.shutdown(context);await instance.postProcess(context);
 assert.deepEqual(events.filter(e=>e.kind==='functional-case').map(e=>e.status),expected);assert.ok(events.every(e=>e.executor===id));
 assert.ok(fixture.calls.some(c=>c.path==='/upload'&&c.params.path.endsWith('/'+file)&&c.body.includes('native fixture')));assert.equal(launched(fixture),command);
 }finally{await new Promise(r=>fixture.server.close(r));await rm(dir,{recursive:true,force:true});}
});


// integration feature: executors/remote-junit executors/remote-selenium
test('JUnit and Selenium modes form bridge commands and consume shared result fixtures',async()=>{
 for(const [id,file,extra,command] of [
  ['remote-junit','test.jar',{'console-jar':'console.jar'},"java -jar './console.jar' execute --class-path './test.jar' --scan-class-path --reports-dir '.' --disable-ansi-colors"],
  ['remote-selenium','browser.py',{runner:'pytest'},"python -m pytest -p miniperf_cases './browser.py' --junitxml='./report.xml'"],
 ]){
  const fixture=await serverFixture(),dir=await mkdtemp(join(tmpdir(),'remote-test-'));try{await writeFile(join(dir,file),'native fixture');await writeFile(join(dir,'console.jar'),'console');const events=[],context=ctx(events);
   const instance=remoteExecutors[id].create({scenario:{script:file,...extra},scenarioId,projectDir:dir,moduleSettings:{'bridge-url':fixture.url}},context);
   await instance.prepare(context);await instance.startup(context);assert.equal(await instance.check(context),true);await instance.shutdown(context);await instance.postProcess(context);
   assert.deepEqual(events.filter(e=>e.kind==='functional-case').map(e=>e.status),['passed','failed']);assert.ok(events.every(e=>e.executor===id));
   assert.ok(fixture.calls.some(c=>c.path==='/upload'&&c.params.path.endsWith('/'+file)&&c.body.includes('native fixture')));assert.equal(launched(fixture),command);
   if(id==='remote-junit')assert.ok(fixture.calls.some(c=>c.path==='/upload'&&c.params.path.endsWith('/console.jar')));
  }finally{await new Promise(r=>fixture.server.close(r));await rm(dir,{recursive:true,force:true});}
 }
});

test('remote Playwright accepts exit 1 only for completed, explicitly scoped failures',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'remote-playwright-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'case.spec.js'),'native fixture');
  const scenario={script:'case.spec.js','report-granularity':'test'};
  const report=(status,errors=[])=>({errors,suites:[{specs:[{title:'cart',tests:[{expectedStatus:'passed',results:[
    {status,duration:12,startTime:'2026-01-01T00:00:00.000Z',...(status==='failed'&&{error:{message:'AssertionError: expected 2'}})}
  ]}]}]}]});
  async function check(data,exit,options=scenario){
    const fixture=await serverFixture({report:data,exit});
    const events=[],context=ctx(events);
    let instance;
    try {
      instance=remoteExecutors['remote-playwright'].create({scenario:options,scenarioId,projectDir:dir,
        moduleSettings:{'bridge-url':fixture.url}},context);
      await instance.prepare(context);
      await instance.startup(context);
      assert.equal(await instance.check(context),true);
      return events;
    }finally{
      await new Promise(resolve=>fixture.server.close(resolve));
      await instance?.postProcess(context);
    }
  }
  const events=await check(report('failed'),'1');
  assert.equal(events.filter(e=>e.kind==='observation'&&e.outcome==='failed_assertion').length,1);
  await assert.rejects(check(report('failed'),'1',{script:'case.spec.js'}),/exited 1/);
  await assert.rejects(check(report('failed'),'2'),/exited 2/);
  for(const data of [report('passed'),report('failed',[{message:'setup failed'}]),report('interrupted'),{suites:[]}])
    await assert.rejects(check(data,'1'),/exited 1/);
  await assert.rejects(check({suites:[]},'0'),/no test cases/);
  const filtered=await check(report('passed'),'0',{...scenario,reportExcludePrefix:'cart'});
  assert.deepEqual(filtered,[]);
});

// feature: workloadKeys/bridge-url workloadKeys/remote-os
test('CLI resolves bridge scope in order and refuses missing or failed discovery before staging',async t=>{
  const {execFile}=await import('node:child_process');
  const {promisify}=await import('node:util');
  const {resolve}=await import('node:path');
  const root=await mkdtemp(join(tmpdir(),'bridge-discovery-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const calls=[];
  const server=createServer((req,res)=>{
    calls.push(req.url);
    res.writeHead(503,{'content-type':'application/json'}).end('{}');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port;
  const levels=['module','execution','settings','env'];
  await writeFile(join(root,'case.jmx'),'<jmeterTestPlan/>');
  for(let offset=0;offset<=levels.length;offset++){
    const endpoint=level=>levels.indexOf(level)>=offset?base+'/'+level:undefined;
    const project={
      settings:{bridgeUrl:endpoint('settings'),artifactsDir:'out-'+offset},
      execution:[{executor:'remote-jmeter',scenario:'shop','bridge-url':endpoint('execution')}],
      modules:{'remote-jmeter':{bridgeUrl:endpoint('module'),remoteOs:'LINUX'}},
      scenarios:{shop:{script:'case.jmx'}}
    };
    await writeFile(join(root,'project.json'),JSON.stringify(project));
    const env={...process.env,HOME:root,REMOTE_OS:'windows',BRIDGE_URL:endpoint('env')};
    await assert.rejects(promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'-n','project.json'],
      {cwd:root,env,timeout:15000}),error=>{
        assert.equal(error.code,1,error.stdout+error.stderr);
        assert.match(error.stdout+error.stderr,offset===levels.length?/requires explicit bridge-url/:/Bridge \/info( at \S+)? failed with HTTP 503/);
        return true;
      });
    assert.deepEqual(calls,levels.slice(0,offset+1).map(level=>'/'+level+'/info'));
  }
});

test('remote Playwright startup preserves the suite layout and selects exactly one spec, project and title', async t => {
  const fixture = await serverFixture(), dir = await mkdtemp(join(tmpdir(), 'remote-playwright-'));
  t.after(() => new Promise(resolve => fixture.server.close(resolve)));
  t.after(() => rm(dir, {recursive:true, force:true}));
  await mkdir(join(dir, 'suite'));
  const spec = 'suite/cart[1].spec.js';
  const files = ['suite/helper.js', 'suite/playwright.config.js', 'suite/playwright.config.ts'];
  for (const file of [...files, 'suite/unlisted.js']) await writeFile(join(dir, file), 'module.exports = {}');
  await writeFile(join(dir, spec), "require('./helper');");
  const scenario = {script:spec, browser:'selected project', test:"buyer's cart$", files:[files[0]]};
  const context = ctx([]);
  const create = scenario => remoteExecutors['remote-playwright'].create({
    scenario, scenarioId, projectDir:dir, moduleSettings:{'bridge-url':fixture.url},
  }, context);
  for (const invalid of [{browser:[]}, {test:'  '}, {browser:'a\nb'}, {test:null}])
    assert.throws(() => create({...scenario, ...invalid}), /requires a nonempty string/);
  assert.deepEqual(fixture.calls, []);
  const instance = create(scenario);
  t.after(() => instance.postProcess(context));
  await instance.prepare(context);
  await instance.startup(context);
  assert.equal(await instance.check(context), true);
  const commands = fixture.calls.filter(c => c.path === '/command').map(c => JSON.parse(c.body));
  const launch = commands.find(c => c.command.startsWith('sh '));
  const root = launch.workingDir;
  assert.match(root, /^\/fixture\/miniperf-[a-f0-9-]+$/);
  assert.equal(launch.command, "sh '" + root + "/run.sh'");
  assert.ok(commands.some(c => c.command === 'ps -p 42 -o pid=' && c.workingDir === root));
  const uploads = fixture.calls.filter(c => c.path === '/upload');
  assert.deepEqual(uploads.map(c => c.params.path).sort(),
    [spec,...files,'miniperf_cases.cjs','run.sh'].map(file => root + '/' + file).sort());
  const wrapper = uploads.find(c => c.params.path.endsWith('/run.sh')).body;
  assert.ok(wrapper.includes("cd '" + root + "/suite' || exit 1"));
  assert.ok(wrapper.includes("playwright test '/^" + root + "/suite/cart\\[1\\]\\.spec\\.js$/'"));
  assert.ok(wrapper.includes("'--project=selected project' '--grep=buyer'\\''s cart$'"));
  assert.ok(wrapper.includes("'--workers' '1' '--repeat-each' '1'"));
});

test('remote Playwright validates time budgets and reserves the timed worker before any bridge call', async (t) => {
  const fixture = await serverFixture(),
    dir = await mkdtemp(join(tmpdir(), 'remote-hold-'));
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'cart.spec.js'), 'test');
  const context = ctx([]);
  const create = (load) =>
    remoteExecutors['remote-playwright'].create(
      {
        scenario: { script: 'cart.spec.js' },
        scenarioId,
        projectDir: dir,
        moduleSettings: { 'bridge-url': fixture.url },
        ...load,
      },
      context,
    );
  for (const load of [
    { holdFor: '2s', 'hold-for': '2s' },
    { holdFor: 0 },
    { holdFor: '' },
    { holdFor: NaN },
    { holdFor: 2, iterations: null },
    { holdFor: 2, concurrency: null },
    { holdFor: null },
    { holdFor: '0.3ms' },
    { holdFor: '300d' },
    { holdFor: '2s', iterations: 0 },
    { holdFor: 1, rampUp: '1s' },
    { holdFor: 1, 'ramp-up': '1s' },
    { holdFor: 1, throughput: 1 },
    { holdFor: 1, steps: 2 },
    { holdFor: 1, files: ['miniperf_timed.cjs'] },
    { duration: '1s' },
  ])
    assert.throws(() => create(load), undefined, JSON.stringify(load));
  assert.deepEqual(fixture.calls, []);
  for (const load of [{ holdFor: 1.5 }, { 'hold-for': '1500ms' }]) {
    const run = create(load);
    t.after(() => run.postProcess(context));
    await run.prepare(context);
    const wrapper = fixture.calls.filter((c) => c.params.path?.endsWith('/run.sh')).at(-1).body;
    assert.match(wrapper, /miniperf_timed\.cjs' 1500/);
    assert.doesNotMatch(wrapper, /repeat-each' '1000/);
  }
});

test('timed Playwright cancellation owns a worker even when aborted during the launch response', async (t) => {
  const controller = new AbortController();
  const context = ctx([], controller.signal);
  let stop;
  const launched = new Promise((resolve) => {
    stop = resolve;
  });
  const fixture = await serverFixture({ running: true, onLaunch: stop });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));
  const dir = await mkdtemp(join(tmpdir(), 'remote-playwright-abort-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'cart.spec.js'), 'test');
  const instance = remoteExecutors['remote-playwright'].create(
    {
      scenarioId,
      scenario: { script: 'cart.spec.js' },
      'hold-for': '20s',
      projectDir: dir,
      moduleSettings: { 'bridge-url': fixture.url },
    },
    context,
  );
  t.after(() => instance.postProcess(context));
  await instance.prepare(context);
  const started = instance.startup(context);
  await launched;
  controller.abort();
  await Promise.all([started, instance.shutdown(context)]);
  const commands = fixture.calls.filter((c) => c.path === '/command').map((c) => JSON.parse(c.body).command);
  assert.deepEqual(commands.slice(-3), ['ps -p 42 -o args=', 'kill -TERM 42', 'ps -p 42 -o pid=']);
});

test('remote JMeter keeps provenance, invents no exchange and says bodies are unavailable',async()=>{
 // The remote report holds a real failed exchange. The bridge reader must neither record nor echo its bytes.
 const jtl='<?xml version="1.0" encoding="UTF-8"?>\n<testResults version="1.2">\n<httpSample t="12" ts="1000" s="false" lb="checkout" rc="503" rm="Service Unavailable" tn="g 1-1"><responseData class="java.lang.String">private-reply-token</responseData><requestHeader class="java.lang.String">Authorization: Bearer private-auth-token</requestHeader><java.net.URL>http://shop.invalid/pay?key=private-query</java.net.URL></httpSample>\n</testResults>\n';
 const fixture=await serverFixture({jtl}),dir=await mkdtemp(join(tmpdir(),'remote-test-'));try{await writeFile(join(dir,'case.jmx'),'<jmeterTestPlan/>');const events=[],context=ctx(events);
 const instance=remoteExecutors['remote-jmeter'].create({scenario:{script:'case.jmx'},scenarioId,projectDir:dir,artifactsDir:dir,captureErrorBodies:true,moduleSettings:{'bridge-url':fixture.url}},context);
 await instance.prepare(context);await instance.startup(context);await instance.check(context);await instance.shutdown(context);await instance.postProcess(context);
 const observed=events.filter(e=>e.kind==='observation');assert.equal(observed.length,1);
 assert.deepEqual([observed[0].executor,observed[0].scenarioId,observed[0].outcome,observed[0].responseCode],['remote-jmeter',scenarioId,'failed_error_code','503']);
 assert.equal(observed[0].evidenceAvailability,'unavailable');
 assert.deepEqual(events.filter(e=>e.kind!=='observation').map(e=>e.message),['Remote bridge results carry no failed-exchange bodies; request observations remain enabled.']);
 assert.doesNotMatch(JSON.stringify(events),/private-/);
 }finally{await new Promise(r=>fixture.server.close(r));await rm(dir,{recursive:true,force:true});}
});
