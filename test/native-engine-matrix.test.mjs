// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile, appendFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { summarizeKpiRows } from '../dist/kpi-rows.js';

// Per-engine x scenario matrix. The loopback endpoint, not the engine report, is the oracle for traffic;
// the KPI rows MiniPerf writes are the oracle for the report. Engines absent from the host skip by name.
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const execute = promisify(execFile);
const engines = {
  k6: 'MINIPERF_K6_PATH', jmeter: 'MINIPERF_JMETER_PATH', locust: 'MINIPERF_LOCUST_PATH', vegeta: 'MINIPERF_VEGETA_PATH', gatling: 'MINIPERF_GATLING_PROJECT',
  ab: 'MINIPERF_AB_PATH', siege: 'MINIPERF_SIEGE_PATH', tsung: 'MINIPERF_TSUNG_PATH', molotov: 'MINIPERF_MOLOTOV_PATH', grinder: 'MINIPERF_GRINDER_HOME',
};
// scenario -> { path, iterations, concurrency, extra } ; expected traffic and exit code are asserted per engine below.
const scenarios = {
  passing: { path: '/ok', iterations: 6, concurrency: 2 },
  'error-status': { path: '/err', iterations: 4, concurrency: 2 },
  'no-result': { path: null, iterations: 2, concurrency: 1 },
  'ramp-iteration-budget': { path: '/ok', iterations: 9, concurrency: 3, rampUp: '1s', holdFor: '30s' },
};

// Authored input: the same traffic written in each engine's own file format instead of YAML requests.
// A Gatling simulation and a Tsung session file are written whole; a Siege URL file is one line per request.
function authored(engine, url, forever, load) {
  if (engine === 'siege') return ['urls.txt', url + '\n'];
  if (engine === 'gatling') {
    const users = load.concurrency ?? 1;
    const calls = 'exec(http("GET target").get("' + url + '"))';
    return ['layout/src/test/java/Target.java', 'import io.gatling.javaapi.core.Simulation;\nimport static io.gatling.javaapi.core.CoreDsl.*;\nimport static io.gatling.javaapi.http.HttpDsl.*;\n' +
      'public class Target extends Simulation {{\n  setUp(scenario("s").' + (forever ? 'during(60).on(' + calls + '.pause(java.time.Duration.ofMillis(10)))' : 'repeat(' + load.iterations + ').on(' + calls + ')') +
      '.injectOpen(' + (load['ramp-up'] ? 'rampUsers(' + users + ').during(1)' : 'atOnceUsers(' + users + ')') + '));\n}}\n'];
  }
  if (engine === 'tsung') {
    const { hostname, port, pathname } = new URL(url);
    return ['scenario.xml', '<?xml version="1.0"?><!DOCTYPE tsung SYSTEM "' + (process.env.MINIPERF_TSUNG_DTD ?? '/usr/share/tsung/tsung-1.0.dtd') + '"><tsung loglevel="notice" version="1.0" dumptraffic="protocol_local" backend="text">' +
      '<clients><client host="localhost" use_controller_vm="true" maxusers="100"/></clients><servers><server host="' + hostname + '" port="' + port + '" type="tcp"/></servers>' +
      '<load><arrivalphase phase="1" duration="1" unit="second"><users arrivalrate="1" unit="second"/></arrivalphase></load>' +
      '<sessions><session name="s" probability="100" type="ts_http"><request><http url="' + pathname + '" method="GET" version="1.1"/></request></session></sessions></tsung>'];
  }
  if (engine === 'molotov') return ['loadtest.py', "from molotov import scenario\n@scenario()\nasync def target(session):\n    async with session.get('" + url + "') as response:\n        assert response.status == 200\n"];
  if (engine === 'grinder') return ['script.py', "from net.grinder.script import Test\nfrom java.net import URL\ndef get():\n    code = URL('" + url + "').openConnection().getResponseCode()\n    assert code == 200\nrequest = Test(1, 'GET target').wrap(get)\nclass TestRunner:\n    def __call__(self):\n        request()\n"];
  if (engine === 'k6') return ['script.js', "import http from 'k6/http';\nimport { sleep } from 'k6';\nexport default function () { sleep(0.05); http.get('" + url + "', { tags: { name: 'GET target' } }); }\n"];
  if (engine === 'locust') return ['locustfile.py', "from locust import HttpUser, task\nclass Target(HttpUser):\n    host = '" + new URL(url).origin + "'\n    @task\n    def get(self):\n        self.client.get('" + new URL(url).pathname + "', name='GET target')\n"];
  if (engine === 'vegeta') return ['targets.http', 'GET ' + url + '\n'];
  const element = (tag, gui, name) => '<' + tag + ' guiclass="' + gui + '" testclass="' + tag + '" testname="' + name + '"';
  const text = (key, value) => '<stringProp name="' + key + '">' + value + '</stringProp>';
  const { hostname, port, pathname } = new URL(url);
  return ['plan.jmx', '<?xml version="1.0" encoding="UTF-8"?><jmeterTestPlan version="1.2" properties="5.0"><hashTree>' + element('TestPlan', 'TestPlanGui', 'Plan') + '/><hashTree>' +
    element('ThreadGroup', 'ThreadGroupGui', 'Users') + '>' + text('ThreadGroup.num_threads', 1) + text('ThreadGroup.ramp_time', 0) +
    '<elementProp name="ThreadGroup.main_controller" elementType="LoopController" guiclass="LoopControlPanel" testclass="LoopController">' + text('LoopController.loops', forever ? -1 : 1) + '</elementProp></ThreadGroup><hashTree>' +
    element('HTTPSamplerProxy', 'HttpTestSampleGui', 'GET target') + '>' + text('HTTPSampler.domain', hostname) + text('HTTPSampler.port', port) + text('HTTPSampler.protocol', 'http') +
    text('HTTPSampler.path', pathname) + text('HTTPSampler.method', 'GET') + '</HTTPSamplerProxy><hashTree/></hashTree></hashTree></hashTree></jmeterTestPlan>'];
}

// The scenario and execution fields that differ between generated and authored input.
async function input(directory, engine, url, mode, load) {
  // Tsung refuses request labels.
  if (mode === 'generated') return { scenario: { requests: [{ url, ...(engine === 'tsung' ? {} : { label: 'GET target' }) }] }, load: engine === 'gatling' ? { ...load, loadSource: 'yaml' } : load };
  // JMeter refuses load windows for an authored plan, so an open-ended run loops inside the JMX.
  const forever = load['hold-for'] !== undefined && !load['ramp-up'] && engine === 'jmeter';
  const [file, content] = authored(engine, url, engine === 'gatling' ? load['hold-for'] === '60s' : forever, load);
  await mkdir(dirname(join(directory, file)), { recursive: true });
  await writeFile(join(directory, file), content);
  // A simulation owns its injection; MiniPerf compiles a source directory with the offline bundle's wrapper.
  if (engine === 'gatling') return { scenario: { script: 'layout' }, load: {}, modules: { gatling: { path: join(process.env.MINIPERF_GATLING_PROJECT, 'mvnw') } } };
  return { scenario: { script: file }, load: forever ? { concurrency: load.concurrency } : load };
}

async function observe(engine, name, mode) {
  const spec = scenarios[name];
  const directory = await mkdtemp(join(tmpdir(), 'miniperf-matrix-'));
  const hits = {};
  const server = createServer((request, response) => {
    hits[request.url] = (hits[request.url] ?? 0) + 1;
    if (request.url === '/err') response.writeHead(503).end('fixture unavailable'); else response.end('ok');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const port = server.address().port;
    const base = spec.path === null ? 'http://127.0.0.1:1' : 'http://127.0.0.1:' + port;
    const artifacts = join(directory, 'results');
    const { scenario, load, modules } = await input(directory, engine, base + (spec.path ?? '/x'), mode, loadOf(engine, spec));
    await writeFile(join(directory, 'plan.json'), JSON.stringify({
      settings: { 'artifacts-dir': artifacts }, modules,
      execution: [{ executor: engine, scenario: 's', ...load }],
      scenarios: { s: scenario },
    }));
    let code = 0;
    try {
      await execute(process.execPath, [cli, '-n', 'plan.json'], { cwd: directory, env: { ...process.env, HOME: directory }, timeout: 100000 });
    } catch (error) { code = error.code; }
    const files = await readdir(artifacts).catch(() => []);
    const name_ = files.find(file => file.startsWith('maxoperf-kpis.'));
    const rows = name_ ? (await readFile(join(artifacts, name_), 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse) : [];
    // Gatling, Vegeta and Locust report requests; k6 and JMeter also report them as transactions.
    let { count, outcomes } = summarizeKpiRows(rows);
    if (!count) ({ count, outcomes } = summarizeKpiRows(rows, { sampleKind: 'request' }));
    if (!count) {
      // Locust writes aggregated KPI rows; its per-request outcomes are in the executor's sample file.
      const folder = files.find(file => file.startsWith(engine + '-'));
      const sampled = folder ? (await readFile(join(artifacts, folder, 'samples.jsonl'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map(JSON.parse).filter(row => row.kind === 'request') : [];
      count = sampled.length;
      outcomes = { passed: 0, failed_error_code: 0, failed_assertion: 0 };
      for (const row of sampled) outcomes[row.outcome]++;
    }
    return { code, served: spec.path === null ? 0 : (hits[spec.path] ?? 0), kpi: count, outcomes };
  } finally {
    server.closeAllConnections(); server.close();
    await rm(directory, { recursive: true, force: true });
  }
}

const expected = JSON.parse(await readFile(new URL('native-engine-matrix.expected.json', import.meta.url), 'utf8').catch(() => '{}'));
const modes = ['generated', 'authored'];
// Molotov and Grinder only run authored scripts; ab has no input file.
const modesOf = engine => engine === 'ab' ? ['generated'] : ['molotov', 'grinder'].includes(engine) ? ['authored'] : modes;
// Tsung is duration and arrival based, Grinder has no load window.
const loadOf = (engine, spec) => engine === 'vegeta' ? { throughput: 10, 'hold-for': '1s' }
  : engine === 'tsung' ? { concurrency: spec.concurrency, 'hold-for': '5s' }
  : { iterations: spec.iterations, concurrency: spec.concurrency, ...(spec.rampUp ? { 'ramp-up': spec.rampUp, 'hold-for': spec.holdFor } : {}) };
const openEnded = engine => engine === 'vegeta' ? { 'hold-for': '60s', throughput: 10 }
  : engine === 'grinder' ? { iterations: 100000, concurrency: 2 }
  : { 'hold-for': '60s', concurrency: 2 };
const title = (engine, mode) => engine + (mode === 'authored' ? ' authored' : '');
for (const [engine, variable] of Object.entries(engines)) for (const mode of modesOf(engine)) {
  for (const name of Object.keys(scenarios)) {
    test('matrix ' + title(engine, mode) + ' x ' + name, { skip: !process.env[variable] && variable + ' not set', timeout: 120000 }, async () => {
      const got = await observe(engine, name, mode);
      if (process.env.MATRIX_RECORD) await appendFile(process.env.MATRIX_RECORD, JSON.stringify({ engine: title(engine, mode), name, ...got }) + '\n');
      else if (engine === 'k6' && mode === 'authored' && scenarios[name].rampUp) {
        // ramp-up selects k6 stages for an authored script; MiniPerf warns that iterations are ignored.
        assert.deepEqual({ code: got.code, unreported: got.served - got.kpi }, { code: 0, unreported: 0 });
        assert.ok(got.served > scenarios[name].iterations);
      } else if (engine === 'tsung') {
        // Tsung draws user arrivals at random, so traffic varies; the report must still equal it.
        const failed = name === 'error-status' ? got.served : 0;
        assert.deepEqual(got, { code: name === 'no-result' ? 1 : 0, served: got.served, kpi: got.served, outcomes: { passed: got.served - failed, failed_error_code: failed, failed_assertion: 0 } });
        assert.equal(got.served > 0, name !== 'no-result');
      } else assert.deepEqual(got, expected[title(engine, mode) + ' x ' + name]);
    });
  }
}

// Ctrl-C in the middle of a run: the exit code is non-zero and the report keeps completed requests
// without inventing any.
for (const [engine, variable] of Object.entries(engines)) for (const mode of modesOf(engine)) {
  test('matrix ' + title(engine, mode) + ' x interrupted', { skip: (!process.env[variable] && variable + ' not set') || (process.platform === 'win32' && 'POSIX signals'), timeout: 120000 }, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'miniperf-matrix-'));
    let served = 0;
    const server = createServer((request, response) => setTimeout(() => { served++; response.end('ok'); }, 50));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(async () => { server.closeAllConnections(); server.close(); await rm(directory, { recursive: true, force: true }); });
    const artifacts = join(directory, 'results');
    const { scenario, load, modules } = await input(directory, engine, 'http://127.0.0.1:' + server.address().port + '/ok', mode,
      openEnded(engine));
    await writeFile(join(directory, 'plan.json'), JSON.stringify({
      settings: { 'artifacts-dir': artifacts }, modules,
      execution: [{ executor: engine, scenario: 's', ...load }],
      scenarios: { s: scenario },
    }));
    const child = spawn(process.execPath, [cli, '-n', 'plan.json'], { cwd: directory, env: { ...process.env, HOME: directory }, stdio: 'ignore' });
    const exited = once(child, 'exit');
    t.after(() => child.kill('SIGKILL'));
    // Gatling buffers simulation.log (8 KiB), so it needs more traffic before anything reaches disk.
    while (served < (engine === 'gatling' ? 600 : 30) && child.exitCode === null) await new Promise(done => setTimeout(done, 100));
    assert.equal(child.exitCode, null, 'the run ended before it could be interrupted');
    const interruptedAt = performance.now();
    child.kill('SIGINT');
    const [code] = await exited;
    assert.notEqual(code, 0);
    assert.ok(performance.now() - interruptedAt < 45000, 'interrupt did not end the run');
    const files = await readdir(artifacts);
    const rows = (await readFile(join(artifacts, files.find(file => file.startsWith('maxoperf-kpis.'))), 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
    let { count } = summarizeKpiRows(rows);
    if (!count) ({ count } = summarizeKpiRows(rows, { sampleKind: 'request' }));
    if (process.env.MATRIX_RECORD) await appendFile(process.env.MATRIX_RECORD, JSON.stringify({ engine: title(engine, mode), name: 'interrupted', code, served, kpi: count }) + '\n');
    assert.ok(count > 0 && count <= served, count + ' reported of ' + served);
  });
}

// Data sources, scoped assertions, correlation and retry do not exist in these tools' generated input. The plan
// must be refused before any request, never run with the feature dropped.
const unsupported = {
  'data source': { 'data-sources': ['rows.csv'] },
  'scoped assertion': { assert: [{ contains: ['ok'] }] },
  correlation: { 'extract-jsonpath': { token: '$.token' } },
  retry: { retry: { attempts: 2, delayMs: 10, statuses: [503] } },
};
for (const engine of ['ab', 'siege', 'tsung', 'vegeta']) for (const [feature, fields] of Object.entries(unsupported)) {
  test('matrix ' + engine + ' x unsupported ' + feature, { skip: !process.env[engines[engine]] && engines[engine] + ' not set', timeout: 60000 }, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'miniperf-matrix-'));
    let served = 0;
    const server = createServer((request, response) => { served++; response.end('ok'); });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(async () => { server.closeAllConnections(); server.close(); await rm(directory, { recursive: true, force: true }); });
    const url = 'http://127.0.0.1:' + server.address().port + '/ok';
    const scenario = feature === 'data source' ? { ...fields, requests: [{ url }] } : { requests: [{ url, ...fields }] };
    await writeFile(join(directory, 'rows.csv'), 'a\n1\n');
    await writeFile(join(directory, 'plan.json'), JSON.stringify({
      settings: { 'artifacts-dir': join(directory, 'results') },
      execution: [{ executor: engine, scenario: 's', ...loadOf(engine, scenarios.passing) }],
      scenarios: { s: scenario },
    }));
    let code = 0;
    try {
      await execute(process.execPath, [cli, '-n', 'plan.json'], { cwd: directory, env: { ...process.env, HOME: directory }, timeout: 50000 });
    } catch (error) { code = error.code; }
    assert.deepEqual({ refused: code !== 0, served }, { refused: true, served: 0 });
  });
}

// Vegeta and Tsung schedule by rate and arrivals, so an iteration budget must be refused too. Only Tsung takes a ramp-up.
for (const [engine, feature, fields] of [['vegeta', 'ramp-up', { 'ramp-up': '1s' }], ['vegeta', 'iteration budget', { iterations: 2 }], ['tsung', 'iteration budget', { iterations: 2 }]]) {
  test('matrix ' + engine + ' x unsupported ' + feature, { skip: !process.env[engines[engine]] && engines[engine] + ' not set', timeout: 60000 }, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'miniperf-matrix-'));
    let served = 0;
    const server = createServer((request, response) => { served++; response.end('ok'); });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(async () => { server.closeAllConnections(); server.close(); await rm(directory, { recursive: true, force: true }); });
    await writeFile(join(directory, 'plan.json'), JSON.stringify({
      settings: { 'artifacts-dir': join(directory, 'results') },
      execution: [{ executor: engine, scenario: 's', ...loadOf(engine, scenarios.passing), ...fields }],
      scenarios: { s: { requests: [{ url: 'http://127.0.0.1:' + server.address().port + '/ok' }] } },
    }));
    let code = 0, output = '';
    try {
      await execute(process.execPath, [cli, '-n', 'plan.json'], { cwd: directory, env: { ...process.env, HOME: directory }, timeout: 50000 });
    } catch (error) { code = error.code; output = String(error.stdout) + String(error.stderr); }
    assert.deepEqual({ refused: code !== 0, served }, { refused: true, served: 0 });
    assert.match(output, new RegExp('Unsupported ' + engine + ' load options: ' + Object.keys(fields)[0]));
  });
}
