import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {stringify} from 'yaml';
import {compileJourney, planJourney, runJourney} from '@maxoperf/miniperf';

const retry = {attempts: 2, delayMs: 10, statuses: [503]};
const binary = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'journey-retry-'));
  t.after(() => rm(cwd, {recursive: true, force: true}));
  const calls = [];
  const server = createServer((req, res) => {
    const n = calls.filter(call => call[1] === req.url).length;
    const code = req.url === '/busy' ? 503 : req.url === '/limited' ? 429 :
      req.url === '/recover' && n % 2 === 0 ? 503 : 200;
    calls.push([req.method, req.url, code]);
    res.writeHead(code).end(code === 200 ? '{"state":"ready"}' : 'unavailable');
  });
  server.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => server.once('listening', resolve).once('error', reject));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const file = join(cwd, 'miniperf.yaml');
  const write = steps => writeFile(file, stringify({
    execution: [{executor: 'http', scenario: 'shop'}],
    scenarios: {shop: {steps}},
  }));
  const cli = (...args) => promisify(execFile)(process.execPath, [binary, ...args, '--json'],
    {cwd, timeout: 20000, signal: t.signal});
  return {file, cwd, base, calls, write, cli};
}

test('SDK measured GET and CLI frozen replay share retry aliases, final extraction and one request sample', async t => {
  const {file, cwd, base, calls, write, cli} = await fixture(t);
  const steps = policy => [
    {id: 'stock', request: {url: base + '/recover', method: 'gEt', retry: policy,
      assert: {status: 200}, extract: {state: '$.state'}}, save: 'reply'},
    {assert: 'reply.attempts === 2 && reply.status === 200 && state === "ready"'},
  ];
  await write(steps(retry));
  const plan = planJourney(file);
  assert.equal(plan[0].steps, 2);
  assert.deepEqual(JSON.parse((await cli('plan')).stdout).scenarios, plan);
  assert.deepEqual(calls, []);
  const samples = [];
  const result = await runJourney(file, {directory: join(cwd, 'sdk'), signal: t.signal,
    sample: sample => samples.push(sample)});
  assert.equal(result.completed, 1);
  const expected = [['GET', '/recover', 503], ['GET', '/recover', 200]];
  assert.deepEqual(calls, expected);
  assert.deepEqual(samples.filter(s => s.sampleKind === 'request').map(s => [s.stepLabel, s.responseCode, s.outcome]),
    [['stock', '200', 'passed']]);

  await write(steps({attempts: 2, 'delay-ms': 10, statuses: [503]}));
  assert.deepEqual(planJourney(file), plan);
  await compileJourney(file, {signal: t.signal});
  assert.deepEqual(calls, expected);
  const replay = JSON.parse((await cli('run', '--frozen', '--output', 'replay')).stdout);
  assert.equal(replay.completed, 1);
  assert.deepEqual(calls, [...expected, ...expected]);
  const rows = (await readFile(join(cwd, 'replay', 'maxoperf-kpis.ldjson'), 'utf8')).trim().split('\n').map(JSON.parse);
  const count = outcome => rows.filter(r => r.sample_kind === 'request' && r.label === 'shop' && r.outcome === outcome)
    .reduce((n, r) => n + r.count, 0);
  assert.equal(count('all'), 1);
  assert.equal(count('passed'), 1);
});

test('default GET and mixed-case HEAD retry only listed statuses and expose actual attempts', async t => {
  const {file, cwd, base, calls, write} = await fixture(t);
  await write([
    {request: {url: base + '/recover', method: 'hEaD', retry}, save: 'head'},
    {assert: 'head.attempts === 2 && head.status === 200'},
    {request: {url: base + '/limited', retry, status: 429}, save: 'limited'},
    {assert: 'limited.attempts === 1 && limited.status === 429'},
    {request: {url: base + '/ok', retry}, save: 'ok'},
    {assert: 'ok.attempts === 1'},
  ]);
  await compileJourney(file, {signal: t.signal});
  await runJourney(file, {directory: join(cwd, 'out'), signal: t.signal, frozen: true});
  assert.deepEqual(calls, [
    ['HEAD', '/recover', 503], ['HEAD', '/recover', 200], ['GET', '/limited', 429], ['GET', '/ok', 200],
  ]);
});

test('exhaustion reports the final error once and does not continue the scenario', async t => {
  const {file, cwd, base, calls, write} = await fixture(t);
  await write([{request: {url: base + '/busy', retry}}, {request: {url: base + '/unexpected'}}]);
  const samples = [];
  await assert.rejects(runJourney(file, {directory: join(cwd, 'out'), signal: t.signal,
    sample: sample => samples.push(sample)}), /HTTP 503/);
  assert.deepEqual(calls, [['GET', '/busy', 503], ['GET', '/busy', 503]]);
  assert.deepEqual(samples.filter(s => s.sampleKind === 'request').map(s => [s.responseCode, s.outcome]),
    [['503', 'failed_error_code']]);
});

test('invalid retry policies are rejected by planning and cannot run even earlier side effects', async t => {
  const {file, cwd, base, calls, write, cli} = await fixture(t);
  const project = patch => write([
    {request: {url: base + '/earlier', method: 'POST'}},
    {request: {url: base + '/recover', retry, ...patch}},
  ]);
  for (const patch of [
    {retry: {attempts: 5, delayMs: 60000, statuses: [429, 502, 503, 504]}},
    {retry: {...retry, delayMs: 1}, method: 'HEAD'},
  ]) {
    await project(patch);
    assert.equal(planJourney(file)[0].steps, 2);
  }
  for (const patch of [
    ...[null, false, 2, [], {}, {attempts: 2, delayMs: 10}, {statuses: [503], delayMs: 10},
      {attempts: 2, statuses: [503]}, {...retry, extra: true}, {...retry, 'delay-ms': 10},
      {'delay-ms': 10, ...retry},
      ...[1, 6, 2.5, '2'].map(attempts => ({...retry, attempts})),
      ...[0, 60001, 1.2, '10'].map(delayMs => ({...retry, delayMs})),
      ...[503, [], [503, 503], [500], [503, 200], ['503']].map(statuses => ({...retry, statuses})),
    ].map(retry => ({retry})),
    ...['POST', 'put', 'PATCH', 'DELETE', 'OPTIONS'].map(method => ({method})),
    {body: ''}, {json: null}, {form: {}}, {multipart: {}},
  ]) {
    await project(patch);
    assert.throws(() => planJourney(file), /retry|delayMs|delay-ms/i, JSON.stringify(patch));
  }
  await project({method: 'POST'});
  await assert.rejects(cli('plan'), /retry/i);
  await assert.rejects(cli('run', '--output', 'invalid'), /retry/i);
  await assert.rejects(compileJourney(file, {signal: t.signal}), /retry/i);
  await assert.rejects(runJourney(file, {signal: t.signal, directory: join(cwd, 'invalid-sdk')}), /retry/i);
  assert.deepEqual(calls, []);
});

test('live compilation retries the selected read, exposes only the final value and stops on exhaustion', async t => {
  const {file, base, calls, write} = await fixture(t);
  const read = path => ({request: {url: base + path, retry, status: 200, extract: {state: '$.state'}}, save: 'reply'});
  const options = {live: true, signal: t.signal};
  await write([read('/recover'), {assert: 'reply.attempts === 2 && state === "ready"'}]);
  await compileJourney(file, options);
  assert.deepEqual(calls, [['GET', '/recover', 503], ['GET', '/recover', 200]]);
  await write([read('/busy'), read('/unexpected')]);
  await assert.rejects(compileJourney(file, options), /503/);
  assert.deepEqual(calls.slice(2), [['GET', '/busy', 503], ['GET', '/busy', 503]]);
});
