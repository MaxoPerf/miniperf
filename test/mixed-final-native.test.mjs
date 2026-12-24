// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {summarizeKpiRows} from '../dist/kpi-rows.js';

test('parallel k6 streams while a final Mocha report retains its event second and p95 threshold', {
  skip:!process.env.MINIPERF_K6_PATH || !process.env.MINIPERF_TEST_MOCHA,
  timeout:30000,
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mixed-final-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const artifacts = join(dir, 'results');
  let held, heldAt, releaseTraffic, pulses = 0;
  const trafficMayStart = new Promise(resolve => { releaseTraffic = resolve; });
  const server = createServer((request, response) => {
    if (request.url === '/hold') {
      heldAt=Date.now();
      held=response;
      // Ensure the final reader already owns an older second before the first live result exists.
      setTimeout(releaseTraffic, 1600);
      return;
    }
    pulses++;
    void trafficMayStart.then(() => response.end('ok'));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  await writeFile(join(dir,'cases.cjs'), `it('slow case', async function () {
    this.timeout(20000);
    await fetch('${origin}/hold');
  });`);
  await writeFile(join(dir,'config.json'), JSON.stringify({
    settings:{'artifacts-dir':artifacts},
    modules:{mocha:{command:process.env.MINIPERF_TEST_MOCHA}},
    execution:[
      {executor:'mocha',scenario:'suite',criteria:['p95>3s for 1s, continue as failed']},
      {executor:'k6',scenario:'traffic',iterations:3},
    ],
    scenarios:{suite:{script:'cases.cjs'}, traffic:{requests:[origin+'/pulse']}},
  }));
  const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
  const child = spawn(process.execPath, [cli,'-n','config.json'], {cwd:dir,env:{...process.env,HOME:dir},stdio:['ignore','pipe','pipe']});
  let output='';
  child.stdout.on('data', chunk => {output+=chunk;});
  child.stderr.on('data', chunk => {output+=chunk;});
  const stopped = once(child,'close');
  t.after(() => { if (child.exitCode===null && child.signalCode===null) child.kill('SIGKILL'); });
  const readRows = async () => {
    let path;
    try { path=(await readdir(artifacts)).find(name => name.startsWith('maxoperf-kpis.')); }
    catch (error) { if (error.code!=='ENOENT') throw error; }
    if (!path) return [];
    return (await readFile(join(artifacts,path),'utf8')).split('\n').slice(0,-1).map(JSON.parse);
  };
  const deadline=Date.now()+14000;
  while (Date.now()<deadline && !(held && (await readRows()).some(row => row.executor==='k6'))) {
    assert.equal(child.exitCode,null,output);
    await delay(50);
  }
  assert.ok(held,output);
  assert.ok((await readRows()).some(row => row.executor==='k6'), 'live k6 rows must reach disk before Mocha completes');
  await delay(4200);
  held.end('ok');
  const [code] = await stopped;
  assert.equal(code,3,output);
  assert.match(output,/p95/);
  assert.equal(pulses,3);
  const rows = await readRows();
  const keys = rows.map(r => JSON.stringify([r.timestamp,r.executor,r.scenario_id,r.scenario_ref,r.label,r.sample_kind,r.step_label,r.outcome]));
  assert.equal(new Set(keys).size,keys.length);
  assert.equal(summarizeKpiRows(rows).count,4);
  const suite = summarizeKpiRows(rows,{executor:'mocha'});
  assert.equal(suite.count,1);
  const eventSecond = rows.find(row => row.executor==='mocha').timestamp;
  assert.ok(eventSecond <= Math.floor(heldAt/1000) && eventSecond >= Math.floor(heldAt/1000)-2, 'Mocha keeps the original suite start second');
  assert.ok(suite.p95Ms>=4000,String(suite.p95Ms));
});

test('k6 drains the last native record when the child exits during an awaited observation', {
  skip:!process.env.MINIPERF_K6_PATH, timeout:15000,
}, async t => {
  const {loadExecutors} = await import('../dist/executors/load.js');
  const dir = await mkdtemp(join(tmpdir(), 'k6-final-drain-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  let releaseLast;
  const lastMayFinish = new Promise(resolve => { releaseLast=resolve; });
  const server = createServer((request, response) => {
    if (request.url==='/last') void lastMayFinish.then(() => response.end('ok'));
    else response.end('ok');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { releaseLast(); server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const origin='http://127.0.0.1:'+server.address().port;
  const script=join(dir, 'native.js');
  await writeFile(script, `import http from 'k6/http'; export default function () {
    http.get('${origin}/first');
    http.get('${origin}/last');
  }`);
  let childClosed;
  const labels=[];
  const context={signal:new AbortController().signal,reportFailure:error=>{throw error;},emit:async event => {
    if (event.kind!=='observation') return;
    labels.push(event.label);
    if (labels.length===1) {
      releaseLast();
      await childClosed;
    }
  }};
  const adapter=await loadExecutors.k6.create({projectDir:dir,artifactsDir:dir,scenarioId:'race',scenario:{script}},context);
  await adapter.prepare(context);
  t.after(() => adapter.shutdown(context));
  await adapter.startup(context);
  childClosed=once(adapter.child, 'close');
  while (!await adapter.check(context)) await delay(15);
  await adapter.postProcess(context);
  assert.deepEqual(labels,[origin+'/first',origin+'/last']);
});
