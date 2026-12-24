// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { jmeterApiExport } from '../dist/executors/load/jmeter-api-export.js';
import { serve } from './api-intent-fixture.mjs';

const jmeter = process.env.MINIPERF_JMETER_PATH;
const request = { id: 'order', method: 'PUT', status: 201, assertions: [], authorize: true };

test('JMeter needs the runtime plugin for request authorization even without assertions', () => {
  const step = { ...request, url: 'https://shop.example/orders' };
  const plan = { scenario: 'Orders', users: 1, iterations: 1, steps: [step] };
  const files = jmeterApiExport(plan, 5000);
  assert.match(files['runtime.groovy'], /\/v2\/authorize/);
  assert.match(files['main.jmx'], /MiniPerf authorize[\s\S]*<HTTPSamplerProxy/);
  for (const extra of [{ data: { id: 'orders.id' } }, { retry: { attempts: 2, statuses: [503], delayMs: 1 } }])
    assert.throws(() => jmeterApiExport({ ...plan, steps: [{ ...step, ...extra }] }, 5000));
});

test('JMeter consumes only a fresh, exact grant per user and iteration', {
  timeout: 60000, skip: !jmeter && 'Requires native JMeter',
}, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'jmeter-grants-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const token = randomBytes(32).toString('base64url');
  const grants = [], attempts = new Set();
  const authorized = '{"outcome":"authorized"}';
  const { base, log } = await serve(t, (req, res, body) => {
    if (req.url !== '/v2/authorize') return res.writeHead(201).end();
    const frame = JSON.parse(body);
    const attempt = req.headers['x-miniperf-attempt'];
    grants.push({ frame, attempt, valid: req.method === 'POST' && req.headers.authorization === 'Bearer ' + token &&
      req.headers['content-type'] === 'application/json' });
    attempts.add(attempt);
    res.setHeader('X-MiniPerf-Attempt', attempt);
    switch (frame.vu) {
      case 1: return res.end(authorized);
      case 2: res.setHeader('X-MiniPerf-Attempt', 'stale'); return res.end(authorized);
      case 3: return res.writeHead(307, { Location: '/redirected' }).end(authorized);
      case 4: return res.end('{"outcome":"denied","outcome":"authorized"}');
      case 5: return res.end('{"outcome":"authorized","extra":true}');
      case 6: return res.writeHead(403).end(authorized);
      case 7: res.setHeader('X-MiniPerf-Attempt', [attempt, attempt]); return res.end(authorized);
      case 8: return res.end(' '.repeat(256) + authorized);
      default: return res.end('{"outcome":"pass"}');
    }
  });
  const url = base + '/orders';
  const files = jmeterApiExport({ scenario: 'Orders', users: 9, iterations: 2,
    steps: [{ ...request, url }] }, 5000);
  for (const [file, text] of Object.entries(files)) await writeFile(join(cwd, file), text);
  const { stdout, stderr } = await promisify(execFile)(jmeter,
    ['-n', '-t', 'main.jmx', '-l', 'results.jtl', '-j', 'jmeter.log'], {
      cwd, timeout: 50000, signal: t.signal, env: {
        PATH: process.env.PATH, JAVA_HOME: process.env.JAVA_HOME, HOME: cwd, TMPDIR: cwd,
        HEAP: '-Xms64m -Xmx256m', JAVA_TOOL_OPTIONS: '-XX:ActiveProcessorCount=2',
        MINIPERF_RUNTIME_PORT: new URL(base).port, MINIPERF_RUNTIME_TOKEN: token, MINIPERF_RUNTIME_PROTOCOL: '2',
      },
    });
  const results = await readFile(join(cwd, 'results.jtl'), 'utf8');
  const journal = await readFile(join(cwd, 'jmeter.log'), 'utf8');
  assert.ok(!(JSON.stringify(files) + stdout + stderr + journal + results).includes(token));
  assert.deepEqual(log.filter(([, path]) => path !== '/v2/authorize'), [['PUT', '/orders', 201], ['PUT', '/orders', 201]]);
  const [columns, ...samples] = results.trim().split(/\r?\n/).map(line => line.split(','));
  assert.deepEqual(samples.map(row => row[columns.indexOf('threadName')]), ['Orders 1-1', 'Orders 1-1']);
  assert.deepEqual(grants.map(({ frame }) => [frame.vu, frame.iteration]).sort(),
    [[1, 0], [1, 1], [2, 0], [3, 0], [4, 0], [5, 0], [6, 0], [7, 0], [8, 0], [9, 0]]);
  assert.equal(attempts.size, grants.length);
  for (const { frame, attempt, valid } of grants) {
    assert.equal(valid, true);
    assert.match(attempt, /^[0-9a-f]{32}$/);
    assert.deepEqual(frame, { stepId: 'order', scenario: 'Orders', vu: frame.vu, iteration: frame.iteration,
      method: 'PUT', url, status: 201, followRedirects: false });
  }
});

test('JMeter authorizes only the selected control branch and stops on denial', { timeout: 60000, skip: !jmeter && 'Requires native JMeter' }, async t => {
  const { apiNativePlan } = await import('../dist/journey/api-native-plan.js');
  const events = [];
  let decision = true, deny = false;
  const token = randomBytes(32).toString('base64url');
  const { base } = await serve(t, (req, res, body) => {
    if (req.url === '/v3/control') {
      const frame = JSON.parse(body); events.push(frame.kind);
      return res.end(JSON.stringify(frame.kind === 'observation'
        ? { schemaVersion: 3, kind: 'decision', observationId: frame.observationId, value: decision }
        : { schemaVersion: 3, kind: 'acknowledgement' }));
    }
    if (req.url === '/v2/authorize') {
      const frame = JSON.parse(body); events.push('authorize:' + frame.stepId);
      res.setHeader('X-MiniPerf-Attempt', req.headers['x-miniperf-attempt']);
      return res.end(JSON.stringify({ outcome: deny ? 'denied' : 'authorized' }));
    }
    events.push(req.url); return res.writeHead(201).end('ready');
  });
  const source = JSON.stringify({ version: 1, execution: [{ scenario: 'Orders', executor: 'http', iterations: 1 }], scenarios: { Orders: { steps: [
    { id: 'initial', request: { url: base + '/initial', method: 'GET', status: 201 } },
    { id: 'choice', if: { ai: 'Ready?' }, then: [{ id: 'yes', request: { url: base + '/yes', method: 'GET', status: 201 } }], else: [{ id: 'no', request: { url: base + '/no', method: 'GET', status: 201 } }] },
  ] } } });
  const plan = apiNativePlan(source);
  for (const step of plan.steps) if (step.id === 'yes' || step.id === 'no') step.authorize = true;
  const cwd = await mkdtemp(join(tmpdir(), 'jmeter-control-grant-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  for (const [file, text] of Object.entries(jmeterApiExport(plan, 5000))) await writeFile(join(cwd, file), text);
  for (const [choice, refused, expected] of [[true, false, '/yes'], [false, false, '/no'], [true, true, null]]) {
    decision = choice; deny = refused; events.length = 0;
    await promisify(execFile)(jmeter, ['-n', '-t', 'main.jmx', '-j', 'jmeter.log'], { cwd, timeout: 18000, signal: t.signal,
      env: { PATH: process.env.PATH, JAVA_HOME: process.env.JAVA_HOME, HOME: cwd, TMPDIR: cwd, HEAP: '-Xms64m -Xmx256m', JAVA_TOOL_OPTIONS: '-XX:ActiveProcessorCount=2', MINIPERF_RUNTIME_PORT: new URL(base).port, MINIPERF_RUNTIME_TOKEN: token, MINIPERF_RUNTIME_PROTOCOL: '3' } });
    assert.deepEqual(events.filter(x => x.startsWith('/')), ['/initial', ...(expected ? [expected] : [])]);
    assert.deepEqual(events.filter(x => x.startsWith('authorize:')), ['authorize:' + (choice ? 'yes' : 'no')]);
    assert.ok(events.indexOf('authorize:' + (choice ? 'yes' : 'no')) > events.indexOf('observation'));
  }
});
