// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { k6NativeShortcuts } from '../dist/executors/load/k6-shortcuts.js';
import { K6Metrics } from '../dist/executors/load/k6-metrics.js';
import { bundleJourney, loadProject } from '../dist/journey/bundle.js';
import { pinK6Schedule } from '../dist/executors/load/k6-preflight.js';
import { previewLoadWorkers } from '../dist/journey/exchange.js';
import { parseCriterion } from '../dist/criteria.js';

const managed = (script, execution) => k6NativeShortcuts(script, execution, undefined, {}, true);
const browserScript = "import { browser } from 'k6/browser';\n";

test('managed script load requires a declared peak and duration and no YAML schedule', () => {
  assert.deepEqual(managed(browserScript, { 'load-source': 'script', concurrency: 2, 'hold-for': '10s' }), []);
  for (const load of [{}, { concurrency: 2 }, { 'hold-for': '10s' },
    { concurrency: 2, 'hold-for': '10s', iterations: 1 }, { concurrency: 2, 'hold-for': '10s', 'ramp-up': '1s' }])
    assert.throws(() => managed('', { 'load-source': 'script', ...load }), /Managed k6 load-source: script/);
  assert.throws(() => managed(browserScript, { concurrency: 1 }), /load-source: script/);
});

test('load segments split a script schedule and need script load', () => {
  assert.deepEqual(k6NativeShortcuts('', { 'load-source': 'script', 'load-segment': '2/3' }),
    ['--execution-segment', '1/3:2/3', '--execution-segment-sequence', '0,1/3,2/3,1']);
  assert.deepEqual(managed('', { 'load-source': 'script', concurrency: 4, 'hold-for': '1s', 'load-segment': '1/1' }), []);
  assert.throws(() => k6NativeShortcuts('', { 'load-segment': '1/2' }), /load-segment/);
  for (const value of ['0/2', '3/2', '1', '1/1001', 2])
    assert.throws(() => k6NativeShortcuts('', { 'load-source': 'script', 'load-segment': value }), /load-segment/);
});

const point = (metric, value, tags = {}, time = '2026-01-01T00:00:00.5Z') => ({ type: 'Point', metric, data: { time, value, tags } });

test('every non-HTTP k6 metric is aggregated per second with safe tags', () => {
  const metrics = new K6Metrics();
  metrics.add({ type: 'Metric', metric: 'checks', data: { name: 'checks', type: 'rate', contains: 'default' } });
  for (const value of [1, 0, 1]) metrics.add(point('checks', value, { check: 'ok', scenario: 'ui', url: 'http://u/x', vu: '1', iter: '2' }));
  metrics.add(point('browser_web_vital_lcp', 12, { name: 'https://me:pw@host/p?token=a#b', rating: 'good' }));
  metrics.add(point('orders', 3, { region: 'https://host/secret/path?k=v' }));
  for (const skipped of ['http_reqs', 'http_req_duration', 'http_req_failed', 'miniperf_extract']) metrics.add(point(skipped, 1));
  metrics.add(point('data_sent', 9, { miniperf_internal: 'runtime' }));
  const rows = metrics.drain(Infinity);
  assert.deepEqual(rows.map(row => row.metric), ['browser_web_vital_lcp', 'checks', 'orders']);
  const [vital, checks, orders] = rows;
  assert.deepEqual(checks.tags, { check: 'ok', k6_scenario: 'ui' });
  assert.deepEqual([checks.metric_type, checks.count, checks.sum, checks.nonzero, checks.min, checks.max, checks.last], ['rate', 3, 2, 2, 0, 1, 1]);
  assert.deepEqual(vital.tags, { name: 'https://host/p', rating: 'good' });
  assert.equal(JSON.stringify(orders.tags).includes('secret'), false);
  assert.deepEqual(metrics.drain(Infinity), []);
});

test('metric series beyond the limit fold into __other__ and warn once', () => {
  const metrics = new K6Metrics();
  for (let i = 0; i < 300; i++) metrics.add(point('custom', 1, { id: String(i) }));
  const rows = metrics.drain(Infinity);
  assert.equal(rows.length, 201);
  assert.equal(rows.find(row => row.tags.__other__).count, 100);
  assert.match(metrics.warning(), /limit/);
  assert.equal(metrics.warning(), undefined);
});

test('criteria on a k6 metric fail loudly instead of passing without data', () => {
  for (const subject of ['checks', 'browser_web_vital_lcp', 'my_custom_metric'])
    assert.throws(() => parseCriterion({ subject, condition: '>', threshold: 1 }), /unsupported criterion subject/);
});

async function project(t, files) {
  const root = await mkdtemp(join(tmpdir(), 'k6-gaps-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [name, body] of Object.entries(files)) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), body);
  }
  return root;
}
const load = (row, script = 'main.js') => JSON.stringify({
  execution: [{ executor: 'k6', scenario: 'main', concurrency: 2, ...row }], scenarios: { main: { script } },
});

test('a k6 project packs imported modules, folders, open() files and declared files', async t => {
  const root = await project(t, {
    'load.yaml': load({ iterations: 1, files: ['protos/a.proto'] }, 'src/main.js'),
    'src/main.js': "import http from 'k6/http';\nimport {a} from './lib/a.js';\nexport * from '../shared.js';\nconst body = open('../data/body.json');\nexport default a;\n",
    'src/lib/a.js': "const b = require('./b.js');\nexport function a(){}\n",
    'src/lib/b.js': 'export const b = 1;\n',
    'shared.js': 'export const s = 1;\n',
    'data/body.json': '{}',
    'protos/a.proto': 'syntax = "proto3";\n',
    'unrelated.js': 'no',
  });
  assert.deepEqual(Object.keys(bundleJourney(join(root, 'load.yaml')).files).sort(),
    ['data/body.json', 'load.yaml', 'protos/a.proto', 'shared.js', 'src/lib/a.js', 'src/lib/b.js', 'src/main.js']);
});

test('a k6 project refuses a missing or escaping import', async t => {
  for (const source of ["import './gone.js';", "import '../outside.js';", "open('/etc/passwd');"]) {
    const root = await project(t, { 'load.yaml': load({ iterations: 1 }), 'main.js': source });
    assert.throws(() => bundleJourney(join(root, 'load.yaml')), /gone|Disallowed|relative/i, source);
  }
});

test('a portable script-load row states its owner, peak, duration and browser use', async t => {
  const row = { loadSource: 'script', holdFor: '30s', k6Version: '2' };
  const root = await project(t, { 'load.yaml': load(row), 'main.js': browserScript });
  const [execution] = loadProject(Buffer.from(load(row)), 'load.yaml').plan.executions;
  assert.equal(execution.loadSource, 'script');
  assert.equal(execution.durationMs, 30000);
  bundleJourney(join(root, 'load.yaml'));
  const { plan } = loadProject(Buffer.from(load(row)), 'load.yaml', () => browserScript);
  assert.equal(plan.executions[0].browser, true);
  for (const bad of [{ loadSource: 'script' }, { loadSource: 'script', iterations: 1 },
    { loadSource: 'script', holdFor: '30s', rampUp: '1s' }, { iterations: 1, k6Version: '3' }])
    assert.throws(() => loadProject(Buffer.from(load(bad)), 'load.yaml'));
});

test('comments and strings that look like imports or open() calls are not packed', async t => {
  for (const source of ["export default function(){} // import x from './old.js'", "/* open('./gone.json') */",
    "export const note = \"use open('./x.json')\";", "export const note = `\n require('./gone.js') ${1}`;",
    "/*\n import './gone.js';\n*/", "const q = /['\"]/; // import './gone.js'"]) {
    const root = await project(t, { 'load.yaml': load({ iterations: 1 }), 'main.js': source });
    assert.deepEqual(Object.keys(bundleJourney(join(root, 'load.yaml')).files).sort(), ['load.yaml', 'main.js'], source);
  }
});

test('a k6 script that does not parse stops packaging', async t => {
  const root = await project(t, { 'load.yaml': load({ iterations: 1 }), 'main.js': "import x from './a.js' from (" });
  assert.throws(() => bundleJourney(join(root, 'load.yaml')), /Cannot read the k6 script main\.js/);
});

test('large adversarial k6 scripts are read in linear time', { timeout: 60000 }, async t => {
  for (const source of ['\n'.repeat(400000), 'import\n'.repeat(60000), 'export\n'.repeat(60000), '*\n'.repeat(200000),
    'const a = 1\n'.repeat(40000), '//\n'.repeat(130000), '('.repeat(400000)]) {
    const root = await project(t, { 'load.yaml': load({ iterations: 1 }), 'main.js': source });
    const started = Date.now();
    try { bundleJourney(join(root, 'load.yaml')); } catch (error) { assert.match(error.message, /Cannot read the k6 script/); }
    managed(source, { 'load-source': 'script', concurrency: 1, 'hold-for': '1s' });
    assert.ok(Date.now() - started < 8000, source.slice(0, 8) + ' took ' + (Date.now() - started) + 'ms');
  }
});

test('secret-named metric tags are masked', () => {
  const metrics = new K6Metrics();
  metrics.add(point('orders', 1, { token: 's3cretTOKEN', password: 'hunter2', apiKey: 'k1', Authorization: 'a1',
    client_secret: 'c1', cookie: 'sid=1', region: 'eu' }));
  assert.deepEqual(metrics.drain(Infinity)[0].tags, { Authorization: '********', apiKey: '********', client_secret: '********',
    cookie: '********', password: '********', region: 'eu', token: '********' });
});

// A stand-in for `k6 inspect` that prints one report.
async function pin(t, report, input = {}) {
  const dir = await project(t, { 'report.json': JSON.stringify(report) });
  const binary = join(dir, 'k6');
  await writeFile(binary, `#!${process.execPath}\nprocess.stdout.write(require('fs').readFileSync(${JSON.stringify(join(dir, 'report.json'))}))`, { mode: 0o700 });
  const entry = await pinK6Schedule({ binary, script: join(dir, 'main.js'), args: [], dir, cwd: dir, env: {}, peak: 2, holdMs: 10000,
    signal: AbortSignal.timeout(20000), ...input });
  return readFile(entry, 'utf8');
}
const schedule = (extra = {}, report = {}) => ({ scenarios: { a: { executor: 'per-vu-iterations', vus: 2, startTime: null, ...extra } },
  maxVUs: 2, totalDuration: '40s', ...report });

test('the pinned wrapper runs the inspected scenarios and limits setup and teardown to holdFor', async t => {
  const wrapper = await pin(t, schedule());
  assert.match(wrapper, /scenarios: \{"a":\{"executor":"per-vu-iterations","vus":2\}\}/);
  assert.match(wrapper, /vus: undefined, iterations: undefined, duration: undefined, stages: undefined/);
  assert.match(wrapper, /setupTimeout: '10000ms', teardownTimeout: '10000ms'/);
  assert.match(await pin(t, schedule({}, { setupTimeout: '2s', teardownTimeout: '10m0s' })), /setupTimeout: '2000ms', teardownTimeout: '10000ms'/);
  assert.match(await pin(t, schedule(), { holdMs: 3600000 }), /setupTimeout: '60000ms', teardownTimeout: '60000ms'/);
});

test('a script schedule above the declared load, or without an end, is refused before launch', async t => {
  await assert.rejects(pin(t, schedule(), { peak: 1 }), /declares 2 VUs/);
  await assert.rejects(pin(t, schedule({}, { totalDuration: '40.001s' })), /declares a 40\.001s schedule/);
  // The total of the other scenarios hides a scenario without an end.
  for (const [duration, totalDuration] of [[undefined, '0s'], ['0s', '0s'], ['0s', '1s'], [null, '1s']])
    await assert.rejects(pin(t, schedule({ executor: 'externally-controlled', duration }, { totalDuration })), /externally-controlled/);
  for (const totalDuration of ['0s', '', 'soon', '1d'])
    await assert.rejects(pin(t, schedule({}, { totalDuration })), /no usable schedule duration/);
  await assert.rejects(pin(t, { maxVUs: 1 }), /no execution requirements/);
});

test('a browser scenario needs the worker grant', async t => {
  const report = schedule({ options: { browser: { type: 'chromium' } } });
  const before = process.env.MINIPERF_ALLOW_K6_BROWSER;
  t.after(() => { if (before === undefined) delete process.env.MINIPERF_ALLOW_K6_BROWSER; else process.env.MINIPERF_ALLOW_K6_BROWSER = before; });
  delete process.env.MINIPERF_ALLOW_K6_BROWSER;
  await assert.rejects(pin(t, report), /MINIPERF_ALLOW_K6_BROWSER/);
  process.env.MINIPERF_ALLOW_K6_BROWSER = '1';
  assert.match(await pin(t, report), /"browser":\{"type":"chromium"\}/);
});

test('the environment cannot lift the setup and teardown limits', () => {
  for (const key of ['K6_SETUP_TIMEOUT', 'K6_TEARDOWN_TIMEOUT'])
    assert.throws(() => k6NativeShortcuts('', { 'load-source': 'script', concurrency: 1, 'hold-for': '1s' }, undefined, { [key]: '1h' }, true),
      new RegExp('Remove ' + key));
});

test('weighted and even previews give each script worker its own segment', () => {
  const row = { name: 'main', executor: 'k6', concurrency: 4, iterations: null, durationMs: 30000, rampMs: 0, loadSource: 'script' };
  const plan = { version: 2, maxWorkers: 100, executions: [row] };
  for (const selection of [3, [{ count: 2, weight: 3 }, { count: 1, weight: 1 }]])
    assert.deepEqual(previewLoadWorkers(plan, selection).map(worker => worker.executions[0].loadSegment), ['1/3', '2/3', '3/3']);
  assert.equal(previewLoadWorkers({ ...plan, executions: [{ ...row, loadSource: undefined }] }, 2)[0].executions[0].loadSegment, undefined);
});

const binary = process.env.MINIPERF_NATIVE_K6_BINARY;
const chrome = process.env.MINIPERF_TEST_CHROME;
const noK6 = !binary && 'Set MINIPERF_NATIVE_K6_BINARY to a real k6 executable';
const managedEnv = { MAXOPERF_RUN_ID: '00000000-0000-4000-8000-000000000001' };

async function run(t, script, execution = {}, env = {}, files = {}, flags = ['-n', '-q']) {
  const cwd = await project(t, { 'entry.js': '', ...files });
  let requests = 0;
  const server = createServer((_req, res) => { requests++; res.end('<h1>ok</h1>'); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  await writeFile(join(cwd, 'entry.js'), script.replaceAll('TARGET', `http://127.0.0.1:${server.address().port}/`));
  await writeFile(join(cwd, 'input.json'), JSON.stringify({
    settings: { artifactsDir: join(cwd, 'artifacts') }, modules: { k6: { path: binary } },
    execution: [{ executor: 'k6', scenario: 'main', ...execution }], scenarios: { main: { script: 'entry.js' } },
  }));
  const result = await new Promise(done => execFile(process.execPath, [resolve('dist/cli.js'), ...flags, 'input.json'], {
    cwd, env: { ...process.env, ...env }, timeout: 90000,
  }, (error, stdout, stderr) => done({ code: error ? error.code ?? 1 : 0, output: stdout + stderr })));
  const metrics = [];
  for (const file of await readdir(join(cwd, 'artifacts'), { recursive: true }))
    if (file.endsWith('engine-metrics.ldjson'))
      for (const line of (await readFile(join(cwd, 'artifacts', file), 'utf8')).split('\n')) if (line) metrics.push(JSON.parse(line));
  return { ...result, requests, metrics, cwd };
}

test('native: checks and custom metrics reach engine-metrics.ldjson', { skip: noK6, timeout: 100000 }, async t => {
  const got = await run(t, `import http from 'k6/http'; import {check} from 'k6'; import {Counter} from 'k6/metrics';
    const orders=new Counter('orders');
    export default function(){ check(http.get('TARGET'),{'ok':r=>r.status===200}); orders.add(2); }`,
  { concurrency: 1, iterations: 3 });
  assert.equal(got.code, 0, got.output);
  const total = name => got.metrics.filter(row => row.metric === name).reduce((sum, row) => sum + row.sum, 0);
  assert.equal(total('orders'), 6, got.output);
  assert.equal(total('checks'), 3);
  assert.equal(got.metrics.some(row => row.metric === 'http_req_duration'), false);
});

test('native: an uncaught error fails a run that has HTTP samples', { skip: noK6, timeout: 100000 }, async t => {
  const got = await run(t, `import http from 'k6/http';
    export default function(){ http.get('TARGET'); throw new Error('boom'); }`, { concurrency: 1, iterations: 2 });
  assert.notEqual(got.code, 0, got.output);
  assert.match(got.output, /k6 script errors/);
});

const scripted = `import http from 'k6/http';
export const options={scenarios:{a:{executor:'per-vu-iterations',vus:4,iterations:1,maxDuration:'10s',exec:'go'}}};
export function go(){ http.get('TARGET'); }
export function handleSummary(){ return {'summary.json':'{}'}; }`;

// feature: workloadKeys/load-segment workloadKeys/load-source
test('native: managed script load runs the declared schedule, split by segment', { skip: noK6, timeout: 100000 }, async t => {
  const row = { 'load-source': 'script', concurrency: 4, 'hold-for': '10s' };
  const whole = await run(t, scripted, row, managedEnv);
  assert.equal(whole.code, 0, whole.output);
  assert.equal(whole.requests, 4);
  const out = await project(t, {});
  const half = await run(t, scripted, { ...row, 'load-segment': '1/2' }, { ...managedEnv, MINIPERF_SCRIPT_OUTPUT_DIR: join(out, 'summary') });
  assert.equal(half.code, 0, half.output);
  assert.equal(half.requests, 2);
  assert.equal(await readFile(join(out, 'summary', 'summary.json'), 'utf8'), '{}');
});

test('native: managed script load refuses a schedule above its declared peak or duration', { skip: noK6, timeout: 100000 }, async t => {
  for (const load of [{ concurrency: 3, 'hold-for': '10s' }, { concurrency: 4, 'hold-for': '1s' }]) {
    const slow = scripted.replace("'10s'", "'10m'");
    const got = await run(t, load['hold-for'] === '1s' ? slow : scripted, { 'load-source': 'script', ...load }, managedEnv);
    assert.notEqual(got.code, 0, got.output);
    assert.match(got.output, /declares (4 VUs|a .* schedule)/);
    assert.equal(got.requests, 0);
  }
});

// Bug: a script-owned run with this executor was refused, although its schedule ends.
test('native: a managed script keeps its externally-controlled schedule that ends', { skip: noK6, timeout: 100000 }, async t => {
  const script = `import http from 'k6/http';
    import { sleep } from 'k6';
    export const options={scenarios:{x:{executor:'externally-controlled',vus:2,maxVUs:4,duration:'3s'}}};
    export default function(){ http.get('TARGET'); sleep(0.5); }`;
  const got = await run(t, script, { 'load-source': 'script', concurrency: 4, 'hold-for': '10s' }, managedEnv);
  assert.equal(got.code, 0, got.output);
  assert.ok(got.requests >= 6 && got.requests <= 14, `${got.requests} requests`);
  const high = await run(t, script, { 'load-source': 'script', concurrency: 2, 'hold-for': '10s' }, managedEnv);
  assert.notEqual(high.code, 0, high.output);
  assert.match(high.output, /declares 4 VUs/);
  assert.equal(high.requests, 0);
});

test('native: a shortcut schedule runs as the pinned scenario', { skip: noK6, timeout: 100000 }, async t => {
  const got = await run(t, `import http from 'k6/http';
    export const options={vus:2,iterations:2};
    export default function(){ http.get('TARGET'); }`, { 'load-source': 'script', concurrency: 2, 'hold-for': '10m30s' }, managedEnv);
  assert.equal(got.code, 0, got.output);
  assert.equal(got.requests, 2);
});

test('native: managed browser needs an explicit worker grant', { skip: noK6, timeout: 100000 }, async t => {
  const got = await run(t, `${browserScript}
    export const options={scenarios:{ui:{executor:'shared-iterations',vus:1,iterations:1,maxDuration:'30s',options:{browser:{type:'chromium'}}}}};
    export default async function(){}`, { 'load-source': 'script', concurrency: 1, 'hold-for': '60s' }, managedEnv);
  assert.notEqual(got.code, 0, got.output);
  assert.match(got.output, /MINIPERF_ALLOW_K6_BROWSER/);
});

test('native: a granted managed browser script runs with the worker launcher', {
  skip: noK6 || (!chrome && 'Set MINIPERF_TEST_CHROME to Chrome'), timeout: 100000,
}, async t => {
  const got = await run(t, `${browserScript}
    export const options={scenarios:{ui:{executor:'shared-iterations',vus:1,iterations:1,maxDuration:'30s',options:{browser:{type:'chromium'}}}}};
    export default async function(){ const page=await browser.newPage(); try { await page.goto('TARGET'); } finally { await page.close(); } }`,
  { 'load-source': 'script', concurrency: 1, 'hold-for': '60s' },
  { ...managedEnv, MINIPERF_ALLOW_K6_BROWSER: '1', K6_BROWSER_EXECUTABLE_PATH: chrome, K6_BROWSER_ARGS: 'no-sandbox' });
  assert.equal(got.code, 0, got.output);
  assert.equal(got.requests >= 1, true);
  assert.equal(got.metrics.some(row => row.metric.startsWith('browser_')), true, got.output);
});

test('native: a required k6 major version that is not installed fails loudly', { skip: noK6, timeout: 100000 }, async t => {
  const got = await run(t, 'export default function(){}', { concurrency: 1, iterations: 1, 'k6-version': '2' });
  assert.notEqual(got.code, 0, got.output);
  assert.match(got.output, /k6 2\.x/);
});

test('native: a worker whose segment has no work succeeds and says so', { skip: noK6, timeout: 100000 }, async t => {
  const script = `import http from 'k6/http';
    export const options={scenarios:{a:{executor:'shared-iterations',vus:1,iterations:1,maxDuration:'10s'}}};
    export function setup(){}
    export default function(){ http.get('TARGET'); }`;
  const got = await run(t, script, { 'load-source': 'script', concurrency: 3, 'hold-for': '10s', 'load-segment': '2/3' }, managedEnv, {}, ['-n']);
  assert.equal(got.code, 0, got.output);
  assert.equal(got.requests, 0);
  assert.match(got.output, /load-segment has no VUs or iterations/);
});

test('native: a script that sends nothing still fails when it had work', { skip: noK6, timeout: 100000 }, async t => {
  const got = await run(t, `import http from 'k6/http';
    export const options={scenarios:{a:{executor:'per-vu-iterations',vus:2,iterations:1}}};
    export default function(){}`, { 'load-source': 'script', concurrency: 2, 'hold-for': '10m30s', 'load-segment': '1/2' }, managedEnv);
  assert.notEqual(got.code, 0, got.output);
  assert.match(got.output, /without request observations/);
});

test('native: setup() cannot outlast holdFor, and externally-controlled is refused without a duration', { skip: noK6, timeout: 100000 }, async t => {
  const row = { 'load-source': 'script', concurrency: 1, 'hold-for': '2s' };
  const slow = await run(t, `import http from 'k6/http'; import {sleep} from 'k6';
    export const options={setupTimeout:'10m',scenarios:{a:{executor:'per-vu-iterations',vus:1,iterations:1,maxDuration:'2s',gracefulStop:'0s'}}};
    export function setup(){ sleep(20); }
    export default function(){ http.get('TARGET'); }`, row, managedEnv);
  assert.notEqual(slow.code, 0, slow.output);
  assert.equal(slow.requests, 0);
  const endless = await run(t, `export const options={scenarios:{a:{executor:'externally-controlled',vus:1,maxVUs:1,duration:'0s'}}};
    export default function(){}`, row, managedEnv);
  assert.notEqual(endless.code, 0, endless.output);
  assert.match(endless.output, /externally-controlled/);
});
