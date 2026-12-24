// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { connect } from 'node:net';
import { createServer } from 'node:http';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { functionalExecutors } from '../dist/executors/functional.js';

const scope = {runId:'local-run',sessionId:'session',runnerId:'local',scenarioId:'suite',scenarioName:'browser'};
const commands = {selenium:process.env.MINIPERF_TEST_SELENIUM_PYTEST, apiritif:process.env.MINIPERF_TEST_APIRITIF_PYTEST};
async function until(check) {
  const end = Date.now() + 20000;
  while (!await check()) {
    if (Date.now() >= end) throw new Error('Timed out waiting for the native case operation');
    await sleep(20);
  }
}
function suite(executor, url, verdictCases = true) {
  const visit = executor === 'selenium' ? `
from selenium import webdriver
from selenium.webdriver.chrome.service import Service

@pytest.fixture
def visit():
    options = webdriver.ChromeOptions()
    options.binary_location = ${JSON.stringify(process.env.MINIPERF_TEST_CHROME)}
    options.add_argument('--headless=new')
    options.add_argument('--no-sandbox')
    driver = webdriver.Chrome(service=Service(${JSON.stringify(process.env.MINIPERF_TEST_CHROMEDRIVER)}), options=options)
    def navigate(url):
        driver.get(url)
        assert driver.title == 'completed'
    try:
        yield navigate
    finally:
        driver.quit()
` : `
import apiritif

@pytest.fixture
def visit():
    def navigate(url):
        response = apiritif.http.get(url)
        assert response.status_code == (503 if url.endswith('/two') else 200)
        assert 'completed' in response.text
    return navigate
`;
  return `import pytest
${visit}
@pytest.mark.parametrize('name', ['one', 'two', 'three'])
def test_navigation(name, visit):
    visit(${JSON.stringify(url)} + '/' + name)

${verdictCases ? `@pytest.mark.skip(reason='fixture skip')
def test_unused():
    pass

def test_assertion():
    assert False, 'case failure marker'
` : ''}`;
}
for (const executor of Object.keys(commands)) {
  const command = commands[executor];
  const native = !!command && (executor !== 'selenium' || !!(process.env.MINIPERF_TEST_CHROME && process.env.MINIPERF_TEST_CHROMEDRIVER));
  test(executor + ' grows and drains held native operations with stable case and worker identity', {skip:!native,timeout:65000}, async () => {
    const dir = await mkdtemp(join(tmpdir(),'framework-cases-'));
    const requests = [], held = new Map(), events = [];
    let hold = true, controls;
    const respond = (name,res) => res.writeHead(name === 'two' ? 503 : 200,{'content-type':'text/html'}).end('<title>completed</title>');
    const server = createServer((req,res) => {
      if (!req.url.startsWith('/case/')) return res.writeHead(204).end();
      const name = req.url.slice(6);
      requests.push(name);
      if (hold) held.set(name,res); else respond(name,res);
    });
    await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
    const release = name => { respond(name,held.get(name)); held.delete(name); };
    const ctx = {signal:new AbortController().signal,emit:async e => events.push(e),reportFailure(){},registerControl:c => {controls=c;}};
    const config = {...scope,projectDir:dir,scenario:{script:'test_suite.py'},moduleSettings:{command,caseIsolation:true}};
    let module;
    let revision=0;
    const apply = target => controls.apply({...scope,kind:'concurrency',target,revision:++revision,
      previousRevision:revision-1,correlationId:'target-'+revision,deadlineMs:15000},ctx.signal);
    try {
      // Some callers create the lifecycle before the suite exists.
      module = await functionalExecutors[executor].create(config,ctx);
      await writeFile(join(dir,'test_suite.py'),suite(executor,'http://127.0.0.1:'+server.address().port+'/case'));
      await module.prepare(ctx);
      await module.startup(ctx);
      assert.ok(controls,'expected a registered case control');
      await until(() => held.has('one'));
      assert.equal((await apply(2)).status,'applied');
      await until(() => held.has('two'));
      const drain = apply(1);
      await until(async () => (await controls.snapshot()).draining === 1);
      assert.deepEqual(requests,['one','two']);
      release('two');
      const receipt = await drain;
      assert.equal(receipt.status,'applied');
      assert.equal(receipt.observed.busy,1);
      assert.equal(receipt.observed.workers.length,1);
      assert.deepEqual(requests,['one','two']);
      release('one');
      await until(() => held.has('three'));
      release('three');
      await assert.rejects(() => until(() => module.check(ctx)), new RegExp('1 '+executor+' case'));
      const observations = events.filter(e => e.kind === 'observation');
      assert.deepEqual(requests,['one','two','three']);
      assert.equal(observations.length,4);
      const cases = events.filter(e => e.kind === 'functional-case');
      assert.deepEqual(cases.map(e => e.status).sort(),['failed','passed','passed','passed','skipped']);
      assert.equal(new Set(cases.map(e => e.caseId)).size,5);
      assert.ok(cases.every(e => e.executor === executor && e.scenarioId === scope.scenarioId && e.workerId));
      assert.equal(events.filter(e => e.kind === 'failed-exchange').length,0);
      assert.match(observations.find(e => e.outcome === 'failed_assertion').error.message,/case failure marker/);
      const byId = new Map(observations.map(e => [e.caseId,e]));
      const nav = name => byId.get('test_suite.py::test_navigation['+name+']');
      assert.equal(nav('two').outcome,'passed');
      assert.notEqual(nav('one').workerId,nav('two').workerId);
      assert.equal(nav('three').workerId,nav('one').workerId);

      hold=false;
      const baseline=[];
      const ordinaryCtx = {...ctx,emit:async e => baseline.push(e),registerControl:() => assert.fail('whole suite unexpectedly registered controls')};
      const ordinary = await functionalExecutors[executor].create({...config,moduleSettings:{command}},ordinaryCtx);
      try {
        await ordinary.prepare(ordinaryCtx); await ordinary.startup(ordinaryCtx);
        await assert.rejects(() => until(() => ordinary.check(ordinaryCtx)),new RegExp(executor+' exited 1'));
      } finally { await ordinary.shutdown(ordinaryCtx); await ordinary.postProcess(ordinaryCtx); }
      const reported = rows => rows.filter(e => e.kind === 'functional-case').map(({label,status}) => label+' '+status).sort();
      assert.deepEqual(reported(events),reported(baseline));
      assert.deepEqual(requests,['one','two','three','one','two','three']);
    } finally {
      hold=false;
      for (const [name,res] of held) respond(name,res);
      await module?.shutdown(ctx); await module?.postProcess(ctx);
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve)); await rm(dir,{recursive:true,force:true});
    }
  });
  test(executor + ' rejects generated requests and shared fixture lifetimes in isolated mode', {skip:!command}, async () => {
    const ctx = {signal:new AbortController().signal,emit:async()=>{},reportFailure(){}};
    const config = {...scope,moduleSettings:{command,caseIsolation:true}};
    await assert.rejects(async () => functionalExecutors[executor].create({...config,scenario:{requests:['http://localhost/']}},ctx), /generated/i);
    const dir = await mkdtemp(join(tmpdir(),'framework-shared-'));
    try {
      await writeFile(join(dir,'test_state.py'),"import pytest\n@pytest.fixture(scope='module')\ndef connection():\n    return []\ndef test_update(connection):\n    connection.append(1)\ndef test_verify(connection):\n    assert connection == [1]\n");
      const module = await functionalExecutors[executor].create({...config,projectDir:dir,scenario:{script:'test_state.py'}},ctx);
      try { await assert.rejects(() => module.prepare(ctx),/connection.*module.*whole-suite/i); }
      finally { await module.postProcess(ctx); }
    } finally { await rm(dir,{recursive:true,force:true}); }
  });
}

test('CLI scopes graceful stop and drain to the selected native Python framework', {
  skip:!commands.apiritif || !commands.selenium || !process.env.MINIPERF_TEST_CHROMEDRIVER || !process.env.MINIPERF_TEST_CHROME,
  timeout:60000,
}, async () => {
  const dir=await mkdtemp(join(tmpdir(),'py-ipc-')), socket = join(dir,'control.sock');
  const held=new Map(), seen=[];
  let interrupted=0;
  const server=createServer((req,res) => {
    if (!req.url.startsWith('/case/')) return res.writeHead(204).end();
    const key=req.url.slice(6);
    seen.push(key); held.set(key,res);
    res.on('close',()=>{if (!res.writableEnded) interrupted++;});
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  let child, closed;
  const token='local-control-fixture';
  function rpc(payload) {
    return new Promise((ok,fail) => {
      const client=connect(socket); let data='';
      client.on('connect',() => client.write(JSON.stringify({token,id:payload.op,...payload})+'\n'));
      client.on('data',chunk=>{data+=chunk;}); client.on('error',fail);
      client.on('end',()=>{
        try {
          const reply=JSON.parse(data);
          if (reply.error) throw new Error(reply.error);
          ok(reply);
        } catch(error) {fail(error);}
      });
    });
  }
  const release = key => {
    held.get(key).writeHead(key.endsWith('/two') ? 503 : 200,{'content-type':'text/html'}).end('<title>completed</title>');
    held.delete(key);
  };
  try {
    const scenarios={};
    for (const id of ['selenium','apiritif']) {
      const script=join(dir,'test_'+id+'.py');
      await writeFile(script,suite(id,'http://127.0.0.1:'+server.address().port+'/case/'+id,false));
      scenarios[id]={script};
    }
    const artifacts=join(dir,'artifacts'), file=join(dir,'run.json');
    await writeFile(file,JSON.stringify({settings:{'artifacts-dir':artifacts,'check-interval':'50ms'},
      execution:Object.keys(scenarios).map(id=>({executor:id,scenario:id,concurrency:1})), scenarios,
      modules:Object.fromEntries(Object.entries(commands).map(([id,command])=>[id,{command,caseIsolation:true}]))}));
    child=spawn(process.execPath,[resolve('dist/cli.js'),'--no-system-configs','--quiet',file],{
      cwd:dir,env:{...process.env,HOME:dir,MINIPERF_CONTROL_SOCKET:socket,MINIPERF_CONTROL_TOKEN:token,
        MINIPERF_CONTROL_RUN_ID:'local-run',MAXOPERF_RUNNER_ID:'local-worker'},stdio:['ignore','pipe','pipe']});
    closed=once(child,'close'); let diagnostics='';
    for (const stream of [child.stdout,child.stderr]) stream.on('data',chunk=>{diagnostics=(diagnostics+chunk).slice(-4096);});
    await until(()=>{if(child.exitCode!==null) throw Error(diagnostics); return held.has('selenium/one') && held.has('apiritif/one');});
    const {targets}=await rpc({op:'targets'});
    assert.equal(targets.length,2);
    function control(id, revision, fields) {
      const actor=targets.find(a=>a.scenarioId===id);
      return rpc({op:'command',actorId:actor.actorId,command:{runId:'local-run',sessionId:actor.sessionId,
        revision,previousRevision:revision-1,correlationId:id+'-'+revision,deadlineMs:10000,...fields}});
    }
    const stopped=control('apiritif',1,{kind:'stop',mode:'graceful'});
    const growth=await control('selenium',1,{kind:'concurrency',target:2});
    assert.equal(growth.receipt.status,'applied');
    assert.equal(growth.receipt.mechanism,'cohort');
    await until(()=>held.has('selenium/two'));
    const drain=control('selenium',2,{kind:'concurrency',target:1});
    await until(async()=> (await rpc({op:'targets'})).targets.every(a=>a.observed.draining===1));
    assert.deepEqual([...seen].sort(),['apiritif/one','selenium/one','selenium/two']);
    release('apiritif/one'); release('selenium/two');
    for (const {receipt} of await Promise.all([stopped,drain])) {
      assert.equal(receipt.status,'applied'); assert.equal(receipt.mechanism,'cohort');
    }
    release('selenium/one'); await until(()=>held.has('selenium/three')); release('selenium/three');
    assert.deepEqual(await closed,[0,null],diagnostics);
    assert.equal(interrupted,0);
    const files=await readdir(artifacts,{recursive:true});
    const kpis=files.filter(path=>path.endsWith('.ldjson') && path.includes('kpi'));
    const counts={named:{},combined:{}};
    for (const path of kpis) {
      for (const line of (await readFile(join(artifacts,path),'utf8')).trim().split('\n').filter(Boolean)) {
        const row=JSON.parse(line);
        if (row.outcome!=='passed' || row.sample_kind!=='transaction') continue;
        const population = row.label==='COMBINED' ? counts.combined : counts.named;
        population[row.executor]=(population[row.executor]??0)+row.count;
      }
    }
    assert.deepEqual(counts.named,{selenium:3,apiritif:1});
    assert.deepEqual(counts.combined,counts.named);
  } finally {
    for (const key of held.keys()) release(key);
    if (child && child.exitCode===null && child.signalCode===null) {child.kill('SIGINT');await closed;}
    server.closeAllConnections(); await new Promise(resolve=>server.close(resolve)); await rm(dir,{recursive:true,force:true});
  }
});

test('admission rejects a changed native node and a dynamic session fixture before publishing a case', {
  skip:!commands.apiritif, timeout:25000,
}, async () => {
  const dir=await mkdtemp(join(tmpdir(),'py-admission-')), script=join(dir,'test_admission.py');
  try {
    for (const dynamic of [false,true]) {
      const events=[];
      const ctx={signal:new AbortController().signal,emit:async e=>events.push(e),reportFailure(){}};
      const source=dynamic ? `import pytest
@pytest.fixture(scope='session')
def shared():
    raise RuntimeError('shared fixture should never start')
def test_original(request):
    request.getfixturevalue('shared')
` : 'def test_original(): pass\n';
      await writeFile(script,source);
      const runner=await functionalExecutors.apiritif.create({...scope,projectDir:dir,scenario:{script},
        moduleSettings:{command:commands.apiritif,caseIsolation:true}},ctx);
      try {
        await runner.prepare(ctx);
        if (!dynamic) await writeFile(script,"def test_different_name(): raise RuntimeError('must never run')\n");
        await runner.startup(ctx);
        await assert.rejects(() => until(()=>runner.check(ctx)),dynamic ? /fixture shared has session scope/ : /did not confirm case test_admission.py::test_original/);
        assert.equal(events.length,0);
      } finally { await runner.shutdown(ctx); await runner.postProcess(ctx); }
    }
  } finally { await rm(dir,{recursive:true,force:true}); }
});

test('authored Apiritif directory runs nested Python modules and ignores non-test files', {
  skip:!commands.apiritif,timeout:30000,
},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'apiritif-directory-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const suite=await mkdtemp(join(dir,'cases-'));
  const nested=await mkdtemp(join(suite,'nested-'));
  await writeFile(join(suite,'test_cart.py'),'import apiritif\ndef test_cart(): pass\n');
  await writeFile(join(nested,'test_book.py'),'import apiritif\ndef test_book(): pass\n');
  await writeFile(join(suite,'notes.txt'),'not an executable');
  const events=[];
  const ctx={signal:t.signal,emit:async e=>events.push(e),reportFailure(){}};
  const module=await functionalExecutors.apiritif.create({...scope,projectDir:dir,scenario:{script:suite},moduleSettings:{command:commands.apiritif}},ctx);
  try {
    await module.prepare(ctx);
    await module.startup(ctx);
    await until(()=>module.check(ctx));
  } finally {await module.shutdown(ctx);await module.postProcess(ctx);}
  const cases=events.filter(e=>e.kind==='functional-case');
  assert.equal(cases.length,2);
  assert.ok(cases.every(e=>e.executor==='apiritif' && e.status==='passed'));
  assert.ok(cases.some(e=>e.label.includes('test_cart')));
  assert.ok(cases.some(e=>e.label.includes('test_book')));
});
