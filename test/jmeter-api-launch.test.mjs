// tier: integration
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { jmeterApiLaunch } from '../dist/executors/load/jmeter-api-launch.js';
import { compileNativeApi } from '../dist/journey/api-native-export.js';
import { startApiRuntimeBridge } from '../dist/journey/api-runtime-bridge.js';

const binary = process.env.MINIPERF_JMETER_PATH;
const native = { skip: !binary && 'Requires native JMeter', timeout: 75000 };

async function project(t, url, runtime = false) {
  const cwd = await mkdtemp(join(tmpdir(), 'jmeter-launch-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const steps = [{ id: 'check', request: { url: url + '/check', status: 404 } }];
  if (runtime) {
    steps.push({ id: 'available', ai: { mode: 'runtime', action: 'assert', instruction: 'Is stock available?' } });
  }
  steps.push({ id: 'later', request: { url: url + '/later', status: 200 } });
  const compiled = compileNativeApi(JSON.stringify({
    version: 1,
    execution: [{ executor: 'http', scenario: 'Stock', iterations: 2 }],
    scenarios: { Stock: { steps } },
  }), 'jmeter');
  for (const [file, text] of Object.entries(compiled.files)) await writeFile(join(cwd, file), text);
  return { cwd, requestIds: ['check', 'later'], summary: compiled.summary, signal: t.signal, grants: compiled.steps };
}

async function nativeProject(t, runtime, exitCode = 0) {
  const visits = [];
  const server = createServer((req, res) => {
    visits.push(req.url);
    res.writeHead(req.url === '/check' ? 404 : 200, {
      'Content-Type': 'application/json',
      'Set-Cookie': 'session=private-cookie',
    });
    res.end(JSON.stringify({ available: visits.length === 1, data: 'private-body' }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const host = await project(t, 'http://127.0.0.1:' + server.address().port, runtime);
  const receipts = [];
  const bridge = runtime ? await startApiRuntimeBridge({
    signal: t.signal, allowRuntime: true, steps: host.grants, maxCalls: 2, maxCallsPerUser: 2, parallelism: 1,
    onReceipt: receipt => receipts.push(receipt.outcome),
    provider: {
      async decideApi(instruction, { observationId, response }) {
        assert.equal(instruction, 'Is stock available?');
        return { kind: 'assertion', schemaVersion: 2, observationId,
          outcome: JSON.parse(response.body).available ? 'pass' : 'fail' };
      },
    },
  }) : undefined;
  if (bridge) t.after(() => bridge.close());
  let launches = 0;
  host.run = async (command, args, options = {}) => {
    launches++;
    assert.equal(command, binary);
    assert.equal(!!options.grant, runtime);
    const { stdout, stderr } = await promisify(execFile)(command, args, {
      cwd: options.cwd ?? host.cwd, timeout: 60000, signal: t.signal,
      env: {
        PATH: process.env.PATH, HOME: host.cwd, TMPDIR: host.cwd, JAVA_HOME: process.env.JAVA_HOME,
        HEAP: '-Xms64m -Xmx256m', JAVA_TOOL_OPTIONS: '-XX:ActiveProcessorCount=2',
        ...options.env, ...(options.grant && bridge.environment),
      },
    });
    const output = await readFile(join(host.cwd, args[args.indexOf('-l') + 1]), 'utf8');
    const log = await readFile(join(host.cwd, args[args.indexOf('-j') + 1]), 'utf8');
    const artifacts = stdout + stderr + log + output + JSON.stringify({ args, options });
    if (bridge) assert.ok(!artifacts.includes(bridge.environment.MINIPERF_RUNTIME_TOKEN));
    assert.ok(!/private-cookie|private-body|Is stock available/.test(artifacts));
    if (exitCode) assert.equal((output.match(/ s="true"/g) ?? []).length, 4);
    return exitCode;
  };
  return { host, visits, receipts, launches: () => launches };
}

test('JMeter launch counts real HTTP samples, including an expected 404 and a failed live assertion', native, async t => {
  const { host, visits, receipts, launches } = await nativeProject(t, true);
  const rows = [], start = Date.now();
  host.sample = row => rows.push(row);
  assert.deepEqual(await jmeterApiLaunch(host), { requests: 3, failed: 1 });
  assert.deepEqual(rows.map(({ label, passed, responseCode }) => [label, passed, responseCode]), [
    ['check', true, '404'], ['later', true, '200'], ['check', false, '404'],
  ]);
  assert.ok(rows.every(row => row.timestampMs >= start && row.timestampMs <= Date.now() &&
    Number.isSafeInteger(row.elapsedMs) && row.elapsedMs >= 0));
  assert.equal(launches(), 1);
  assert.deepEqual(visits, ['/check', '/later', '/check']);
  assert.deepEqual(receipts, ['passed', 'assertion_failed']);
});

test('JMeter launch rejects a nonzero process exit even if every HTTP sample passed', native, async t => {
  const { host, visits, launches } = await nativeProject(t, false, 7);
  await assert.rejects(jmeterApiLaunch(host), /JMeter.*exit/i);
  assert.equal(launches(), 1);
  assert.deepEqual(visits, ['/check', '/later', '/check', '/later']);
});

test('JMeter launch rejects empty, truncated, non-HTTP, incomplete or over-budget reports', async t => {
  const sample = '<httpSample t="1" ts="1" s="true" lb="check" rc="200"/>';
  for (const xml of [
    '', '<testResults/>', '<testResults>' + sample.repeat(4),
    '<testResults>' + sample.replace('httpSample', 'sample').repeat(4) + '</testResults>',
    '<testResults>' + sample.repeat(3) + '</testResults>',
    '<testResults>' + sample.repeat(5) + '</testResults>',
    '<testResults>private-detail</broken>',
  ]) {
    const host = await project(t, 'https://example.test');
    let runs = 0;
    host.run = async (_command, args) => {
      runs++;
      await writeFile(join(host.cwd, args[args.indexOf('-l') + 1]), xml);
      return 0;
    };
    await assert.rejects(jmeterApiLaunch(host), error => /JMeter/i.test(error.message) && !error.message.includes('private-detail'));
    assert.equal(runs, 1);
  }
});

test('JMeter launch respects pre-cancellation before spawning', async t => {
  const host = await project(t, 'https://example.test');
  host.signal = AbortSignal.abort();
  let called = false;
  host.run = async () => { called = true; return 0; };
  await assert.rejects(jmeterApiLaunch(host), { name: 'AbortError' });
  assert.equal(called, false);
});

test('JMeter launch requires a fresh export with matching runtime assets before requesting a grant', async t => {
  for (const condition of ['stale', 'missing', 'wrong']) {
    const host = await project(t, 'https://example.test', true);
    if (condition === 'stale') await writeFile(join(host.cwd, 'results.jtl'), 'stale');
    if (condition === 'missing') await rm(join(host.cwd, 'runtime.groovy'));
    if (condition === 'wrong') host.summary.executor = 'k6';
    let called = false;
    host.run = async () => { called = true; return 0; };
    await assert.rejects(jmeterApiLaunch(host), /JMeter.*export/);
    assert.equal(called, false);
  }
});

test('JMeter launch uses PATH without an override and keeps worker errors private', async t => {
  const host = await project(t, 'https://example.test');
  delete process.env.MINIPERF_JMETER_PATH;
  t.after(() => { if (binary !== undefined) process.env.MINIPERF_JMETER_PATH = binary; });
  let command;
  host.run = async value => { command = value; throw Error('private-detail'); };
  await assert.rejects(jmeterApiLaunch(host), error => /JMeter/.test(error.message) && !error.message.includes('private-detail'));
  assert.equal(command, 'jmeter');
});

test('JMeter telemetry emits measured HTTP outcomes without failure details', async t => {
  const host = await project(t, 'https://example.test');
  const rows = [];
  host.sample = row => rows.push(row);
  let flags;
  host.run = async (_command, args) => {
    flags = args;
    await writeFile(join(host.cwd, 'results.jtl'), '<testResults>' +
      '<httpSample t="12" ts="1712345678901" s="true" lb="check" rc="404"/>' +
      '<httpSample t="0" ts="1712345678914" s="false" lb="later" rc="Non HTTP response code: private" rm="private"/>' +
      '</testResults>');
    return 0;
  };
  assert.deepEqual(await jmeterApiLaunch(host), { requests: 2, failed: 1 });
  assert.deepEqual(rows, [
    { label: 'check', timestampMs: 1712345678901, elapsedMs: 12, passed: true, responseCode: '404' },
    { label: 'later', timestampMs: 1712345678914, elapsedMs: 0, passed: false },
  ]);
  assert.ok(flags.includes('-Jsampleresult.timestamp.start=false'));
  for (const setting of ['label=true', 'response_code=true'])
    assert.ok(flags.includes('-Jjmeter.save.saveservice.' + setting));
});

test('JMeter telemetry rejects missing measurements and unauthored labels', async t => {
  for (const attrs of ['lb="check" t="1"', 'lb="check" ts="1712345678901"', 't="1" ts="1712345678901"',
    'lb="private" t="1" ts="1712345678901"', 'lb="check" t="1" ts="0"']) {
    const host = await project(t, 'https://example.test');
    const rows = [];
    host.sample = row => rows.push(row);
    host.run = async () => {
      await writeFile(join(host.cwd, 'results.jtl'), '<testResults><httpSample ' + attrs + ' s="false" rc="500"/></testResults>');
      return 0;
    };
    await assert.rejects(jmeterApiLaunch(host), /Invalid JMeter API results$/);
    assert.deepEqual(rows, []);
  }
});

test('JMeter needs authored request IDs only when collecting telemetry', async t => {
  const host = await project(t, 'https://example.test');
  delete host.requestIds;
  let runs = 0;
  host.run = async () => {
    runs++;
    await writeFile(join(host.cwd, 'results.jtl'), '<testResults><httpSample t="1" ts="1" s="false"/></testResults>');
    return 0;
  };
  await assert.rejects(jmeterApiLaunch({ ...host, sample() {} }), /request IDs/);
  assert.equal(runs, 0);
  assert.deepEqual(await jmeterApiLaunch(host), { requests: 1, failed: 1 });
});
