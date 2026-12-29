// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { k6NativeShortcuts } from '../dist/executors/load/k6-shortcuts.js';

const browserScript = "import { browser } from 'k6/browser';\n";
const managed = (script, execution) => k6NativeShortcuts(script, execution, undefined, {}, true);

test('managed: an externally-controlled mention cannot drop the billed YAML load', () => {
  assert.deepEqual(managed('// externally-controlled', { concurrency: 2, iterations: 3 }),
    ['--vus', '2', '--iterations', '6']);
});

test('managed: script vus cannot fill a missing concurrency or the ramp start', () => {
  assert.deepEqual(managed('', {}), ['--vus', '1', '--iterations', '1']);
  assert.deepEqual(managed('', { 'hold-for': '5s' }), ['--vus', '1', '--duration', '5s']);
  assert.deepEqual(managed('', { concurrency: 3, 'ramp-up': '2s' }), ['--vus', '1', '--stage', '2s:3']);
});

test('managed: load-source script is refused', () => {
  assert.throws(() => managed('', { 'load-source': 'script' }), /Managed/);
});

test('managed: native load flags in the k6 cmdline are refused', () => {
  for (const cmdline of ['--vus 50', '-u50', '--execution-segment 0:1', '--config x.json'])
    assert.throws(() => managed('', { concurrency: 1, moduleSettings: { cmdline } }), /cmdline/);
});

test('managed: a browser script is refused', () => {
  assert.throws(() => managed(browserScript, { concurrency: 1, iterations: 1 }), /browser/);
});

test('standalone: a browser script keeps its own scenarios', () => {
  assert.deepEqual(k6NativeShortcuts(browserScript, {}), []);
  assert.deepEqual(k6NativeShortcuts("import {\n  browser,\n} from 'k6/experimental/browser';", {}), []);
  assert.deepEqual(k6NativeShortcuts(browserScript, { 'load-source': 'script' }), []);
  assert.deepEqual(k6NativeShortcuts('// ' + browserScript, {}), ['--iterations', '1']);
});

test('standalone: YAML load on a browser script is refused instead of dropping its scenarios', () => {
  for (const load of [{ concurrency: 2 }, { iterations: 1 }, { 'hold-for': '5s' }, { 'ramp-up': '5s' }, { 'load-source': 'yaml' }])
    assert.throws(() => k6NativeShortcuts(browserScript, load), /browser/);
});

const binary = process.env.MINIPERF_NATIVE_K6_BINARY;
const chrome = process.env.MINIPERF_TEST_CHROME;
const noK6 = !binary && 'Set MINIPERF_NATIVE_K6_BINARY to a real k6 executable';

async function run(t, script, execution = {}, env = {}, cmdline = undefined) {
  const cwd = await mkdtemp(join(tmpdir(), 'k6-executors-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  let requests = 0;
  const server = createServer((_req, res) => { requests++; res.end('<h1>ok</h1>'); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  await writeFile(join(cwd, 'entry.js'), script.replaceAll('TARGET', `http://127.0.0.1:${server.address().port}/`));
  await writeFile(join(cwd, 'input.json'), JSON.stringify({
    settings: { artifactsDir: join(cwd, 'artifacts') }, modules: { k6: { path: binary, ...(cmdline && { cmdline }) } },
    execution: [{ executor: 'k6', scenario: 'main', ...execution }], scenarios: { main: { script: 'entry.js' } },
  }));
  const result = await new Promise(done => execFile(process.execPath, [resolve('dist/cli.js'), '-n', '-q', 'input.json'], {
    cwd, env: { ...process.env, ...env }, timeout: 90000,
  }, (error, stdout, stderr) => done({ code: error ? error.code ?? 1 : 0, output: stdout + stderr })));
  const rows = [];
  for (const file of await readdir(join(cwd, 'artifacts'), { recursive: true }))
    if (file.endsWith('.ldjson') || file.endsWith('.jsonl'))
      for (const line of (await readFile(join(cwd, 'artifacts', file), 'utf8')).split('\n')) if (line) rows.push(JSON.parse(line));
  return { ...result, requests, rows, cwd };
}
const managedEnv = { MAXOPERF_RUN_ID: '00000000-0000-4000-8000-000000000001' };

test('native: managed externally-controlled script runs the billed load only', { skip: noK6, timeout: 100000 }, async t => {
  const got = await run(t, `import http from 'k6/http';
    export const options={scenarios:{x:{executor:'externally-controlled',vus:20,maxVUs:20,duration:'3s'}}};
    export default function(){ http.get('TARGET'); }`, { concurrency: 1, iterations: 2 }, managedEnv);
  assert.equal(got.code, 0, got.output);
  assert.equal(got.requests, 2);
});

test('native: a managed live-control script starts with the billed users and accepts more of them', { skip: noK6, timeout: 100000 }, async t => {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(done => probe.close(done));
  const status = async attributes => {
    const response = await fetch(`http://127.0.0.1:${port}/v1/status`, attributes && { method: 'PATCH',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ data: { type: 'status', id: 'default', attributes } }) });
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json()).data.attributes;
  };
  const running = run(t, `import http from 'k6/http';
    import { sleep } from 'k6';
    const word=open('./input.json').length ? 'live' : '';
    export const options={scenarios:{x:{executor:'externally-controlled',vus:20,maxVUs:50,duration:'90s',exec:'visit',env:{WORD:'live'}}}};
    export function visit(){ if (__ENV.WORD === word) http.get('TARGET'); sleep(0.2); }`,
  { concurrency: 2, 'hold-for': '8s' }, managedEnv, `--quiet --address=127.0.0.1:${port}`);
  let first;
  for (let i = 0; i < 200 && !first?.running; i++) {
    first = await status().catch(() => undefined);
    if (!first?.running) await new Promise(done => setTimeout(done, 100));
  }
  assert.equal(first?.vus, 2, JSON.stringify(first));
  await status({ vus: 5, 'vus-max': 5 });
  await new Promise(done => setTimeout(done, 1500));
  assert.equal((await status()).vus, 5);
  await status({ paused: true });
  assert.equal((await status()).paused, true);
  await status({ paused: false });
  const got = await running;
  assert.equal(got.code, 0, got.output);
  assert.ok(got.requests > 40, `${got.requests} requests`);
});

test('native: a managed script that only mentions live control keeps the plain billed load', { skip: noK6, timeout: 100000 }, async t => {
  const got = await run(t, `import http from 'k6/http';
    import { sleep } from 'k6';
    // Not externally-controlled.
    export const options={thresholds:{http_reqs:['count>0']},stages:[{duration:'60s',target:30}]};
    export default function(){ http.get('TARGET'); sleep(1); }`, { concurrency: 2, 'hold-for': '3s' }, managedEnv);
  assert.equal(got.code, 0, got.output);
  assert.ok(got.requests >= 4 && got.requests <= 8, `${got.requests} requests`);
});

test('native: managed portable look-alike header cannot choose its VUs', { skip: noK6, timeout: 100000 }, async t => {
  const got = await run(t, `// MiniPerf portable k6 v2
import http from 'k6/http';
export const options={scenarios:{default:{executor:'per-vu-iterations',vus:20,iterations:5}}};
export default function(){ http.get('TARGET'); }`, { concurrency: 2, iterations: 1, 'load-source': 'yaml' }, managedEnv);
  assert.equal(got.code, 0, got.output);
  assert.equal(got.requests, 2);
});

test('native: a script without k6/http produces iteration observations', { skip: noK6, timeout: 100000 }, async t => {
  const got = await run(t, `import { sleep } from 'k6';
    export function setup(){}
    export default function(){ sleep(0.1); }`, { concurrency: 1, iterations: 3 });
  assert.equal(got.code, 0, got.output);
  assert.equal(got.rows.filter(row => row.label === 'default' || row.scenario === 'default').length > 0, true, got.output);
});

for (const [name, body] of [
  ['a thrown error', 'export default function(){ throw new Error("boom"); }'],
  ['a rejected promise', 'export default async function(){ await Promise.reject(new Error("boom")); }'],
]) test(`native: a script without k6/http fails on ${name}`, { skip: noK6, timeout: 100000 }, async t => {
  const got = await run(t, body, { concurrency: 1, iterations: 2 });
  assert.notEqual(got.code, 0, got.output);
});

test('native: a standalone k6 browser script runs and reports its iterations', {
  skip: noK6 || (!chrome && 'Set MINIPERF_TEST_CHROME to Chrome'), timeout: 100000,
}, async t => {
  const got = await run(t, `${browserScript}
    export const options={scenarios:{ui:{executor:'shared-iterations',vus:1,iterations:2,options:{browser:{type:'chromium'}}}}};
    export default async function(){
      const page=await browser.newPage();
      try { await page.goto('TARGET'); } finally { await page.close(); }
    }`, {}, { K6_BROWSER_EXECUTABLE_PATH: chrome });
  assert.equal(got.code, 0, got.output);
  assert.equal(got.requests >= 2, true);
  assert.match(got.output + JSON.stringify(got.rows), /ui/);
});

test('native: a failing k6 browser iteration fails the run', {
  skip: noK6 || (!chrome && 'Set MINIPERF_TEST_CHROME to Chrome'), timeout: 100000,
}, async t => {
  const got = await run(t, `${browserScript}
    export const options={scenarios:{ui:{executor:'shared-iterations',vus:1,iterations:1,options:{browser:{type:'chromium'}}}}};
    export default async function(){
      const page=await browser.newPage();
      try { await page.locator('#missing').click({timeout:500}); } finally { await page.close(); }
    }`, {}, { K6_BROWSER_EXECUTABLE_PATH: chrome });
  assert.notEqual(got.code, 0, got.output);
  assert.match(got.output, /k6 script errors/);
});
