// tier: e2e
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadExecutors } from '../dist/executors/load.js';
import { runSchedule } from '../dist/scheduler.js';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'load-adapter-'));
  const requests = [];
  const server = createServer((req, res) => { requests.push(req.url); const failed=req.url.startsWith('/fail') || req.url.startsWith('/binary') || req.url.startsWith('/empty'); res.writeHead(failed ? 503 : 200, {'Content-Type':req.url.startsWith('/binary') ? 'application/octet-stream' : 'text/plain'}); res.end(req.url.startsWith('/binary') ? Buffer.from([0,1,2,255]) : req.url.startsWith('/empty') ? '' : failed ? 'failed' : 'ok'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await rm(dir, {recursive:true, force:true}); });
  return {dir, requests, url: `http://127.0.0.1:${server.address().port}`};
}
async function execute(id, config) {
  const events = [];
  const context = {signal: new AbortController().signal, emit: async e => events.push(e), reportFailure: () => {}};
  const instance = await loadExecutors[id].create(config, context);
  let error;
  try { await runSchedule([{modules:[instance]}], {context, checkIntervalMs:25}); } catch (e) { error = e; }
  return {events, error};
}
const common = f => ({scenarioId:'fixture-id', scenarioName:'checkout', artifactsDir:f.dir});

// integration feature: executors/k6
test('k6 generated HTTP requests produce individually classified observations', {skip: !process.env.MINIPERF_K6_PATH && 'set MINIPERF_K6_PATH to a real native binary'}, async t => {
  const f = await fixture(t);
  const result = await execute('k6', {...common(f), scenario:{requests:[`${f.url}/ok`, `${f.url}/fail`]}, iterations:1, concurrency:1});
  assert.ifError(result.error);
  assert.deepEqual(f.requests.sort(), ['/fail','/ok']);
  const rows = result.events.filter(e => e.kind === 'observation');
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map(e => e.outcome).sort(), ['failed_error_code','passed']);
  for (const row of rows) { assert.equal(row.scenarioId,'fixture-id'); assert.equal(row.scenarioRef,'checkout'); assert.equal(row.executor,'k6'); assert.ok(row.elapsedMs >= 0); }
});

test('k6 preserves native script and failing native threshold exit after draining observations', {skip: !process.env.MINIPERF_K6_PATH && 'set MINIPERF_K6_PATH to a real native binary'}, async t => {
  const f = await fixture(t); const script = join(f.dir,'native.js');
  await writeFile(script, `import http from 'k6/http';\nexport const options = { thresholds: {http_req_duration:['p(95)<0']} };\nexport default function(){http.get(${JSON.stringify(f.url+'/ok')});}\n`);
  const result = await execute('k6', {...common(f), scenario:{script}});
  assert.match(result.error?.message ?? '', /99/);
  assert.deepEqual(f.requests, ['/ok']);
  assert.equal(result.events.filter(e => e.kind === 'observation').length,1);
});

// integration feature: executors/jmeter
test('jmeter generated and native JMX execute actual success and error requests', {skip: !process.env.MINIPERF_JMETER_PATH && 'set MINIPERF_JMETER_PATH to real JMeter'}, async t => {
  const f = await fixture(t);
  const generated = await execute('jmeter', {...common(f), scenario:{requests:[`${f.url}/ok`,`${f.url}/fail`]}, iterations:1, concurrency:1});
  assert.ifError(generated.error);
  const rows = generated.events.filter(e => e.kind === 'observation');
  assert.equal(rows.length,2);
  assert.deepEqual(rows.map(e => e.outcome).sort(), ['failed_error_code','passed']);
  assert.deepEqual(f.requests.sort(), ['/fail','/ok']);
  const files = await import('node:fs/promises').then(fs => fs.readdir(f.dir, {recursive:true}));
  const generatedPath = files.find(name => String(name).endsWith('generated.jmx'));
  assert.ok(generatedPath);
  const jmx = await readFile(join(f.dir,generatedPath), 'utf8');
  const nativePath = join(f.dir, 'native.jmx'); await writeFile(nativePath,jmx);
  f.requests.length = 0;
  const native = await execute('jmeter', {...common(f), scenario:{script:nativePath}});
  assert.ifError(native.error);
  assert.equal(native.events.filter(e => e.kind === 'observation').length,2);
  assert.deepEqual(f.requests.sort(), ['/fail','/ok']);

  f.requests.length = 0;
  const repeated = await execute('jmeter', {...common(f),scenario:{script:nativePath},iterations:2});
  assert.ifError(repeated.error);
  assert.deepEqual(f.requests.sort(), ['/fail','/fail','/ok','/ok']);
  assert.equal(await readFile(nativePath,'utf8'),jmx);
  const siblings=await import('node:fs/promises').then(fs=>fs.readdir(f.dir));
  assert.equal(siblings.some(name=>name.startsWith('.miniperf-') && name.endsWith('.jmx')),false);
});

test('generated unsupported request fields fail explicitly before launching tools', async t => {
  const f = await fixture(t);
  const result = await execute('k6', {...common(f),scenario:{requests:[{url:f.url, unsupported:true}]}});
  assert.match(result.error?.message ?? '',/unsupported/i);
  assert.equal(f.requests.length,0);
});

test('k6 emits an observation while the native process is still running', {skip: !process.env.MINIPERF_K6_PATH && 'set MINIPERF_K6_PATH to a real native binary'}, async t => {
  const f = await fixture(t); const script = join(f.dir,'long.js');
  await writeFile(script, `import http from 'k6/http'; import {sleep} from 'k6'; export default function(){ http.get(${JSON.stringify(f.url+'/ok')}); sleep(2); }`);
  const events = [], context = {signal:new AbortController().signal, emit:async e => events.push(e), reportFailure:()=>{}};
  const instance = await loadExecutors.k6.create({...common(f),scenario:{script}}, context);
  let done = false;
  const run = runSchedule([{modules:[instance]}], {context,checkIntervalMs:25}).finally(() => {done=true;});
  const deadline=Date.now()+10000;
  while (!events.some(e=>e.kind==='observation') && !done && Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,25));
  assert.ok(events.some(e=>e.kind==='observation'));
  assert.equal(done,false);
  await run;
});

test('JMeter reports an actual successful HTTP response with failed assertion distinctly', {skip: !process.env.MINIPERF_JMETER_PATH && 'set MINIPERF_JMETER_PATH to real JMeter'}, async t => {
  const f = await fixture(t);
  const generated = await execute('jmeter', {...common(f),scenario:{requests:[`${f.url}/ok`]},iterations:1});
  assert.ifError(generated.error);
  const files = await import('node:fs/promises').then(fs => fs.readdir(f.dir,{recursive:true}));
  const jmx = await readFile(join(f.dir, files.find(name=>String(name).endsWith('generated.jmx'))),'utf8');
  const assertion = `<ResponseAssertion guiclass="AssertionGui" testclass="ResponseAssertion" testname="body assertion" enabled="true"><collectionProp name="Asserion.test_strings"><stringProp name="1">missing-text</stringProp></collectionProp><stringProp name="Assertion.test_field">Assertion.response_data</stringProp><boolProp name="Assertion.assume_success">false</boolProp><intProp name="Assertion.test_type">2</intProp></ResponseAssertion><hashTree/>`;
  const path = join(f.dir,'assert.jmx'); await writeFile(path,jmx.replace('</HTTPSamplerProxy><hashTree>', `</HTTPSamplerProxy><hashTree>${assertion}`));
  const result = await execute('jmeter', {...common(f),scenario:{script:path}});
  assert.ifError(result.error);
  const rows = result.events.filter(e=>e.kind==='observation');
  assert.equal(rows.length,1);
  assert.equal(rows[0].outcome,'failed_assertion');
  assert.equal(rows[0].error.code,'200');
  assert.match(rows[0].error.message,/missing-text/);
});

// integration feature: executors/molotov
test('molotov native scenario records two request samples and the failed transaction', {skip: !process.env.MINIPERF_MOLOTOV_PATH && 'set MINIPERF_MOLOTOV_PATH to real Molotov'}, async t => {
  const f=await fixture(t); const script=join(f.dir,'scenario.py');
  await writeFile(script, `from molotov import scenario\n@scenario()\nasync def journey(session):\n    async with session.get(${JSON.stringify(f.url+'/ok')}) as r:\n        assert r.status == 200\n    async with session.get(${JSON.stringify(f.url+'/fail')}) as r:\n        assert r.status == 200\n`);
  const result=await execute('molotov',{...common(f),scenario:{script},iterations:1,concurrency:1, 'fail-on-error':true});
  assert.ok(result.error, 'native process failure must propagate');
  assert.deepEqual(f.requests.sort(), ['/fail','/ok']);
  const rows=result.events.filter(e=>e.kind==='observation');
  const requests=rows.filter(e=>e.sampleKind==='request');
  const transactions=rows.filter(e=>e.sampleKind==='transaction');
  assert.deepEqual(requests.map(e=>e.outcome).sort(), ['failed_error_code','passed']);
  assert.equal(transactions.length,1);
  assert.equal(transactions[0].outcome,'failed_assertion');
  assert.equal(transactions[0].label,'journey');
});

test('aborting a running k6 workload stops its native process and retains observed samples', {skip: !process.env.MINIPERF_K6_PATH && 'set MINIPERF_K6_PATH to a real native binary'}, async t => {
  const f=await fixture(t); const script=join(f.dir,'cancel.js');
  await writeFile(script, `import http from 'k6/http'; import {sleep} from 'k6'; export default function(){ http.get(${JSON.stringify(f.url+'/ok')}); sleep(30); }`);
  const controller=new AbortController(), events=[];
  const context={signal:controller.signal, emit:async e=>events.push(e), reportFailure:()=>{}};
  const instance=await loadExecutors.k6.create({...common(f),scenario:{script}},context);
  const run=runSchedule([{modules:[instance]}],{signal:controller.signal,context,checkIntervalMs:25});
  const deadline=Date.now()+10000;
  while (!events.some(e=>e.kind==='observation') && Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,25));
  assert.ok(events.some(e=>e.kind==='observation'));
  const start=Date.now(); controller.abort(new Error('cancel fixture'));
  await assert.rejects(run,/cancel fixture/);
  assert.ok(Date.now()-start < 5000);
  assert.equal(events.filter(e=>e.kind==='observation').length,1);
});

// integration feature: executors/locust
test('locust native script emits request events and preserves native error exit', {skip: !process.env.MINIPERF_LOCUST_PATH && 'set MINIPERF_LOCUST_PATH to real Locust'}, async t => {
  const f=await fixture(t); const script=join(f.dir,'locustfile.py');
  await writeFile(script, `from locust import HttpUser, task, constant\nclass User(HttpUser):\n    host = ${JSON.stringify(f.url)}\n    wait_time = constant(0.05)\n    @task\n    def work(self):\n        self.client.get('/ok', name='ok')\n        self.client.get('/fail', name='fail')\n`);
  const result=await execute('locust',{...common(f),scenario:{script},concurrency:1,'hold-for':'2s'});
  assert.ok(result.error, 'native Locust error exit must propagate');
  assert.ok(f.requests.includes('/ok') && f.requests.includes('/fail'), `${result.error?.message} ${await Promise.all((await import('node:fs/promises').then(fs => fs.readdir(f.dir))).filter(x => x.startsWith('locust-')).map(x => readFile(join(f.dir,x,'stderr.log'),'utf8')))}`);
  const rows=result.events.filter(e=>e.kind==='observation');
  assert.ok(rows.some(e=>e.outcome==='passed' && e.label==='ok'));
  assert.ok(rows.some(e=>e.outcome==='failed_error_code' && e.label==='fail'));
  assert.ok(rows.every(e=>e.sampleKind==='request' && e.elapsedMs>=0));
});


test('molotov honors two processes for native workers', {skip: !process.env.MINIPERF_MOLOTOV_PATH && 'set MINIPERF_MOLOTOV_PATH to real Molotov'}, async t => {
  const f=await fixture(t); const script=join(f.dir,'parallel.py');
  await writeFile(script, `from molotov import scenario\n@scenario()\nasync def journey(session):\n    async with session.get(${JSON.stringify(f.url+'/ok')}) as r:\n        assert r.status == 200\n`);
  const result=await execute('molotov',{...common(f),scenario:{script},iterations:1,concurrency:2,processes:2});
  assert.ifError(result.error);
  const rows=result.events.filter(e=>e.kind==='observation' && e.sampleKind==='transaction');
  assert.equal(f.requests.length,4);
  assert.equal(rows.length,4);
  assert.equal(new Set(rows.map(e=>e.workerId)).size,2);
});

test('unknown execution options fail explicitly instead of being ignored', async t => {
  const f=await fixture(t);
  const result=await execute('k6',{...common(f),scenario:{requests:[f.url]},'unknown-option':true});
  assert.match(result.error?.message ?? '',/unsupported/i);
  assert.equal(f.requests.length,0);
});

test('generated k6 captures actual failed HTTP exchange only when enabled', {skip: !process.env.MINIPERF_K6_PATH && 'set MINIPERF_K6_PATH to a real native binary'}, async t => {
  const f=await fixture(t); const scenario={requests:[`${f.url}/ok`,{url:`${f.url}/fail`,method:'POST',body:'request payload',headers:{'Content-Type':'text/plain'}}]};
  const enabled=await execute('k6',{...common(f),scenario,iterations:1,captureErrorBodies:true});
  assert.ifError(enabled.error);
  const evidence=enabled.events.filter(e=>e.kind==='failed-exchange').map(e=>e.evidence);
  assert.equal(evidence.length,1);
  assert.equal(evidence[0].scenario_id,'fixture-id'); assert.equal(evidence[0].response.status,503);
  assert.equal(evidence[0].response.body,'failed'); assert.equal(evidence[0].request.body,'request payload');
  assert.equal(enabled.events.filter(e=>e.kind==='observation').length,2);
  const disabled=await execute('k6',{...common(f),scenario,iterations:1,captureErrorBodies:false});
  assert.ifError(disabled.error);
  assert.equal(disabled.events.filter(e=>e.kind==='failed-exchange').length,0);
  assert.equal(disabled.events.filter(e=>e.kind==='observation').length,2);
});

test('jmeter captures observed assertion and status failures including response bodies', {skip: !process.env.MINIPERF_JMETER_PATH && 'set MINIPERF_JMETER_PATH to real JMeter'}, async t => {
  const f=await fixture(t); const generated=await execute('jmeter',{...common(f),scenario:{requests:[`${f.url}/ok`,`${f.url}/fail`]},iterations:1});
  assert.ifError(generated.error);
  const files=await import('node:fs/promises').then(fs=>fs.readdir(f.dir,{recursive:true}));
  const jmx=await readFile(join(f.dir,files.find(name=>String(name).endsWith('generated.jmx'))),'utf8');
  const assertion=`<ResponseAssertion guiclass="AssertionGui" testclass="ResponseAssertion" testname="body assertion" enabled="true"><collectionProp name="Asserion.test_strings"><stringProp name="1">missing-text</stringProp></collectionProp><stringProp name="Assertion.test_field">Assertion.response_data</stringProp><boolProp name="Assertion.assume_success">false</boolProp><intProp name="Assertion.test_type">2</intProp></ResponseAssertion><hashTree/>`;
  const path=join(f.dir,'bodies.jmx'); await writeFile(path,jmx.replace('</HTTPSamplerProxy><hashTree>',`</HTTPSamplerProxy><hashTree>${assertion}`));
  const result=await execute('jmeter',{...common(f),scenario:{script:path},captureErrorBodies:true});
  assert.ifError(result.error);
  const samples=result.events.filter(e=>e.kind==='failed-exchange').map(e=>e.evidence);
  assert.equal(samples.length,2);
  assert.deepEqual(samples.map(e=>e.response.status).sort(),[200,503]);
  assert.equal(samples.find(e=>e.response.status===200).response.body,'ok');
  assert.equal(samples.find(e=>e.response.status===503).response.body,'failed');
  assert.notEqual(samples[0].error_key,samples[1].error_key);
  assert.equal(result.events.filter(e=>e.kind==='observation').length,2);
});

test('native execution receives configured environment and preserves managed scenario metadata', {skip: !process.env.MINIPERF_K6_PATH && 'set MINIPERF_K6_PATH to a real native binary'}, async t => {
  const f=await fixture(t); const script=join(f.dir,'env.js');
  await writeFile(script, `import http from 'k6/http'; export default function(){ http.get(__ENV.TARGET); }`);
  const result=await execute('k6',{...common(f),'scenario-ref':'managed-checkout',artifactStem:'cart',env:{TARGET:f.url+'/ok'},scenario:{script}});
  assert.ifError(result.error);
  assert.deepEqual(f.requests,['/ok']);
  const row=result.events.find(e=>e.kind==='observation');
  assert.equal(row.scenarioId,'fixture-id'); assert.equal(row.scenarioRef,'managed-checkout');
});

test('captured native failure passes the evidence writer and redacts secrets', {skip: !process.env.MINIPERF_K6_PATH && 'set MINIPERF_K6_PATH to a real native binary'}, async t => {
  const {createEvidenceStore}=await import('../dist/evidence.js');
  const f=await fixture(t); const result=await execute('k6',{...common(f),scenario:{requests:[{url:`${f.url}/fail?token=private-token`,method:'POST',body:'{"password":"private-password"}',headers:{Authorization:'Bearer private-secret','Content-Type':'application/json'}}]},iterations:1,captureErrorBodies:true});
  assert.ifError(result.error);
  const event=result.events.find(e=>e.kind==='failed-exchange'); assert.ok(event);
  const path=join(f.dir,'evidence.json'), store=createEvidenceStore({path,runnerId:'fixture-runner',enabled:true});
  assert.equal(store.record(event.evidence),'accepted'); store.flush();
  const written=await readFile(path,'utf8');
  const leaked=[]; const walk=(x,p='')=>{ if (typeof x==='string' && /private-(token|password|secret)/.test(x)) leaked.push(p); else if(x && typeof x==='object') for(const [k,v] of Object.entries(x)) walk(v,`${p}/${k}`); }; walk(JSON.parse(written)); assert.deepEqual(leaked, []);
  assert.match(written,/REDACTED/);
});

test('concurrent generated k6 scenarios keep captured bodies bound to their own identity', {skip: !process.env.MINIPERF_K6_PATH && 'set MINIPERF_K6_PATH to a real native binary'}, async t => {
  const f=await fixture(t);
  const [a,b]=await Promise.all(['one','two'].map(name=>execute('k6',{...common(f),scenarioId:`scenario-${name}`,scenarioName:name,scenario:{requests:[{url:`${f.url}/fail`,method:'POST',body:`body-${name}`,label:'same-label'}]},iterations:1,captureErrorBodies:true})));
  for (const [result,name] of [[a,'one'],[b,'two']]) {
    assert.ifError(result.error);
    const e=result.events.find(e=>e.kind==='failed-exchange')?.evidence;
    assert.equal(e.scenario_id,`scenario-${name}`); assert.equal(e.scenario_ref,name); assert.equal(e.request.body,`body-${name}`);
  }
});

test('native k6 capture limitations produce a diagnostic without invented bodies', {skip: !process.env.MINIPERF_K6_PATH && 'set MINIPERF_K6_PATH to a real native binary'}, async t => {
  const f=await fixture(t), script=join(f.dir,'native.js');
  await writeFile(script,`import http from 'k6/http'; export default function(){http.get(${JSON.stringify(f.url+'/fail')});}`);
  const result=await execute('k6',{...common(f),scenario:{script},captureErrorBodies:true});
  assert.ifError(result.error);
  assert.equal(result.events.filter(e=>e.kind==='observation').length,1);
  assert.equal(result.events.filter(e=>e.kind==='failed-exchange').length,0);
  assert.match(result.events.find(e=>e.kind==='diagnostic')?.message ?? '',/unavailable/);
});

test('JMeter binary response is unavailable without corrupting sample counts', {skip: !process.env.MINIPERF_JMETER_PATH && 'set MINIPERF_JMETER_PATH to real JMeter'}, async t => {
  const f=await fixture(t); const result=await execute('jmeter',{...common(f),scenario:{requests:[`${f.url}/binary`, `${f.url}/empty`]},iterations:1,captureErrorBodies:true});
  assert.ifError(result.error);
  const all=result.events.filter(e=>e.kind==='failed-exchange').map(e=>e.evidence);
  const evidence=all.find(e=>e.request.url.endsWith('/binary'));
  assert.equal(evidence?.response.status,503);
  assert.equal(evidence.response.body,null);
  assert.equal(evidence.response.body_availability,'unavailable');
  const empty=all.find(e=>e.request.url.endsWith('/empty'));
  assert.equal(empty?.response.body,'');
  assert.equal(empty.response.body_availability,'known_empty');
});

test('CLI process delivers generated k6 observations and sanitized evidence', {skip: !process.env.MINIPERF_K6_PATH && 'set MINIPERF_K6_PATH to a real native binary'}, async t => {
  const {execFile} = await import('node:child_process'); const {promisify}=await import('node:util');
  const f=await fixture(t); const artifacts=join(f.dir,'artifacts'); const config=join(f.dir,'test.json');
  await writeFile(config,JSON.stringify({settings:{'artifacts-dir':artifacts,captureErrorBodies:true},execution:{executor:'k6',scenario:'checkout',iterations:1},scenarios:{checkout:{requests:[{url:`${f.url}/fail`,label:'checkout'}]}}}));
  const child=await promisify(execFile)(process.execPath,['dist/cli.js','--no-system-configs','--quiet',config],{cwd:process.cwd(),env:{...process.env,HOME:f.dir},timeout:30000});
  assert.equal(child.stderr,''); assert.deepEqual(f.requests,['/fail']);
  const files=await import('node:fs/promises').then(fs=>fs.readdir(artifacts));
  const path=files.find(name=>name.startsWith('maxoperf-error-bodies.') && name.endsWith('.json')); assert.ok(path);
  const entries=JSON.parse(await readFile(join(artifacts,path),'utf8'));
  assert.ok(entries.some(row=>row.scenario_ref==='checkout' && row.response.status===503 && row.response.body_text==='failed'));
  const kpi=files.find(name=>name.startsWith('maxoperf-kpi') && name.endsWith('.ldjson')); assert.ok(kpi);
  const rows=(await readFile(join(artifacts,kpi),'utf8')).trim().split('\n').map(JSON.parse);
  assert.ok(rows.some(row=>row.label==='checkout' && row.outcome==='failed_error_code' && row.count===1));
});

test('interrupting a generated k6 run preserves already observed failed exchange evidence', {skip: !process.env.MINIPERF_K6_PATH && 'set MINIPERF_K6_PATH to a real native binary'}, async t => {
  const f=await fixture(t); const controller=new AbortController(), events=[];
  const context={signal:controller.signal,emit:async e=>events.push(e),reportFailure:()=>{}};
  const instance=await loadExecutors.k6.create({...common(f),scenario:{requests:[`${f.url}/fail`]},'hold-for':'30s',captureErrorBodies:true},context);
  const run=runSchedule([{modules:[instance]}],{signal:controller.signal,context,checkIntervalMs:25});
  const deadline=Date.now()+10000;
  while ((!events.some(e=>e.kind==='failed-exchange') || !events.some(e=>e.kind==='observation')) && Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,25));
  assert.ok(events.some(e=>e.kind==='observation'));
  assert.ok(events.some(e=>e.kind==='failed-exchange'));
  controller.abort(new Error('interrupt fixture'));
  await assert.rejects(run,/interrupt fixture/);
  assert.ok(events.some(e=>e.kind==='failed-exchange' && e.evidence.response.body==='failed'));
});

test('generated k6 marks binary response bytes unavailable instead of treating them as text', {skip: !process.env.MINIPERF_K6_PATH && 'set MINIPERF_K6_PATH to a real native binary'}, async t => {
  const f=await fixture(t); const result=await execute('k6',{...common(f),scenario:{requests:[`${f.url}/binary`]},iterations:1,captureErrorBodies:true});
  assert.ifError(result.error);
  const evidence=result.events.find(e=>e.kind==='failed-exchange')?.evidence;
  assert.equal(evidence?.response.status,503);
  assert.equal(evidence.response.body,null);
  assert.equal(evidence.response.body_availability,'unavailable');
});

test('JMeter non-HTTP sampler failures do not invent failed HTTP exchanges', {skip: !process.env.MINIPERF_JMETER_PATH && 'set MINIPERF_JMETER_PATH to real JMeter'}, async t => {
  const f=await fixture(t); const initial=await execute('jmeter',{...common(f),scenario:{requests:[`${f.url}/ok`]},iterations:1}); assert.ifError(initial.error);
  const files=await import('node:fs/promises').then(fs=>fs.readdir(f.dir,{recursive:true}));
  const jmx=await readFile(join(f.dir,files.find(name=>String(name).endsWith('generated.jmx'))),'utf8');
  const nonhttp='<BeanShellSampler guiclass="BeanShellSamplerGui" testclass="BeanShellSampler" testname="failed script" enabled="true"><stringProp name="BeanShellSampler.query">throw new Exception(&quot;fixture failure&quot;);</stringProp></BeanShellSampler>';
  const path=join(f.dir,'nonhttp.jmx'); await writeFile(path,jmx.replace(/<HTTPSamplerProxy[\s\S]*?<\/HTTPSamplerProxy>/,nonhttp));
  const result=await execute('jmeter',{...common(f),scenario:{script:path},captureErrorBodies:true});
  assert.ifError(result.error);
  const rows=result.events.filter(e=>e.kind==='observation'); assert.equal(rows.length,1); assert.equal(rows[0].outcome,'failed_error_code');
  assert.equal(result.events.filter(e=>e.kind==='failed-exchange').length,0);
});

test('JMeter thread fatal with no samples is a failed run even when native exit is zero', {skip: (!process.env.MINIPERF_JMETER_PATH || !process.env.MINIPERF_INCOMPATIBLE_JAVA_PATH) && 'set JMeter and the incompatible Java fixture'}, async t => {
  const f=await fixture(t); const initial=await execute('jmeter',{...common(f),scenario:{requests:[`${f.url}/ok`]},iterations:1}); assert.ifError(initial.error);
  const files=await import('node:fs/promises').then(fs=>fs.readdir(f.dir,{recursive:true}));
  const jmx=await readFile(join(f.dir,files.find(name=>String(name).endsWith('generated.jmx'))),'utf8');
  const sampler='<JSR223Sampler guiclass="TestBeanGUI" testclass="JSR223Sampler" testname="failed script" enabled="true"><stringProp name="scriptLanguage">groovy</stringProp><stringProp name="script">throw new RuntimeException("fixture failure")</stringProp></JSR223Sampler>';
  const path=join(f.dir,'fatal.jmx'); await writeFile(path,jmx.replace(/<HTTPSamplerProxy[\s\S]*?<\/HTTPSamplerProxy>/,sampler));
  const result=await execute('jmeter',{...common(f),scenario:{script:path},moduleSettings:{'java-path':process.env.MINIPERF_INCOMPATIBLE_JAVA_PATH},captureErrorBodies:true});
  assert.match(result.error?.message ?? '',/fatal thread error.*no samples/i);
  assert.equal(result.events.filter(e=>e.kind==='observation').length,0);
});

test('JMeter probes and launches the Java home supplied per execution', {skip: !(process.env.MINIPERF_JMETER_PATH && process.env.MINIPERF_JAVA_GOOD_HOME && process.env.MINIPERF_JAVA_BAD_HOME) && 'set real JMeter and compatible/incompatible Java homes'}, async t=>{
  const f=await fixture(t); const old=process.env.JAVA_HOME;
  t.after(()=>{if(old===undefined)delete process.env.JAVA_HOME;else process.env.JAVA_HOME=old;});
  process.env.JAVA_HOME=process.env.MINIPERF_JAVA_GOOD_HOME;
  const initial=await execute('jmeter',{...common(f),scenario:{requests:[`${f.url}/ok`]},iterations:1}); assert.ifError(initial.error);
  const files=await import('node:fs/promises').then(fs=>fs.readdir(f.dir,{recursive:true}));
  const jmx=await readFile(join(f.dir,files.find(name=>String(name).endsWith('generated.jmx'))),'utf8');
  const sampler='<JSR223Sampler guiclass="TestBeanGUI" testclass="JSR223Sampler" testname="script" enabled="true"><stringProp name="scriptLanguage">groovy</stringProp><stringProp name="script">SampleResult.setResponseData("fixture", "UTF-8")</stringProp></JSR223Sampler>';
  const path=join(f.dir,'java.jmx'); await writeFile(path,jmx.replace(/<HTTPSamplerProxy[\s\S]*?<\/HTTPSamplerProxy>/,sampler));
  process.env.JAVA_HOME=process.env.MINIPERF_JAVA_BAD_HOME;
  const result=await execute('jmeter',{...common(f),scenario:{script:path},env:{JAVA_HOME:process.env.MINIPERF_JAVA_GOOD_HOME},captureErrorBodies:true});
  assert.ifError(result.error);
  assert.equal(result.events.filter(e=>e.kind==='observation' && e.outcome==='passed').length,1);
});

test('ordinary local JMeter runs truncated and provider-selected worker counts through the CLI', {skip:!process.env.MINIPERF_JMETER_PATH}, async t=>{
  const f=await fixture(t);
  const values={zero:0,negativeFraction:-0.5,fraction:1.5,provider:{local:'2',cloud:3}};
  const file=join(f.dir,'bounds.json');
  await writeFile(file,JSON.stringify({settings:{'artifacts-dir':join(f.dir,'out')},modules:{local:{capacity:2},jmeter:{path:process.env.MINIPERF_JMETER_PATH,'~plugins':[]}},
    execution:Object.entries(values).map(([name,concurrency])=>({executor:'jmeter',concurrency,iterations:1,scenario:{requests:[f.url+'/'+name]}}))}));
  const {execFile}=await import('node:child_process'), {promisify}=await import('node:util');
  try {
    await promisify(execFile)(process.execPath,['dist/cli.js',file],{cwd:process.cwd(),env:{...process.env,HOME:f.dir},timeout:60000});
  } catch(error) {
    throw new Error(error.stdout+error.stderr,{cause:error});
  }
  assert.deepEqual(f.requests.sort(),['/fraction','/negativeFraction','/provider','/provider','/zero']);
});

test('invalid ordinary JMeter counts and fractional k6 counts stop before native startup',async t=>{
  const f=await fixture(t);
  for(const [id,value,diagnostic] of [['jmeter',-1,/disable the workload/],['jmeter','1.5',/decimal integer/],
    ['jmeter',Infinity,/finite/],['jmeter',2147483648,/native integer range/],['k6',1.5,/positive integer/]]) {
    const result=await execute(id,{...common(f),concurrency:value,iterations:1,scenario:{requests:[f.url+'/unexpected']}});
    assert.match(result.error?.message ?? '',diagnostic);
  }
  assert.deepEqual(f.requests,[]);
});
