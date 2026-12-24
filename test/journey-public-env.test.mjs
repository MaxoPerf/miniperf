// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { takePublicEnv } from '../dist/journey/managed.js';

test('consumes only canonical bounded public environment maps, including on failure', t => {
  const name = 'MAXOPERF_PUBLIC_ENV';
  const original = process.env[name];
  t.after(() => {
    if (original === undefined) delete process.env[name];
    else process.env[name] = original;
  });
  const consume = raw => {
    process.env[name] = raw;
    try {
      return takePublicEnv();
    } finally {
      assert.equal(process.env[name], undefined);
    }
  };
  const names = count => Object.fromEntries(Array.from({ length: count }, (_, i) =>
    ['K' + String(i).padStart(2, '0'), 'ok']));
  const valid = { ...names(31), ['_'.repeat(64)]: 'a'.repeat(1024) };
  assert.deepEqual(consume(JSON.stringify(valid)), valid);
  assert.equal(takePublicEnv(), undefined);
  const bytes = { A: 'é'.repeat(1024), B: 'é'.repeat(1000), C: '' };
  // Use byte length, not UTF-16 length, at the transport boundary.
  bytes.C = 'x'.repeat(4096 - Buffer.byteLength(JSON.stringify(bytes)));
  assert.deepEqual(consume(JSON.stringify(bytes)), bytes);
  const tooLarge = JSON.stringify({ ...bytes, C: bytes.C + 'x' });
  for (const raw of [
    '', 'PRIVATE', '[]', 'null', '{}', 'true', '{"A": "PRIVATE"}', '{"B":"x","A":"y"}',
    '{"A":"x","A":"y"}', '{"A":"\\u0078"}', JSON.stringify(names(33)), tooLarge,
    ...['', 'a'.repeat(1025), null, 2, ['x'], {}, 'a\nPRIVATE', 'a\u007f', 'a\u0085']
      .map(value => JSON.stringify({ KEY: value })),
    ...['__proto__', 'prototype', 'constructor', '0abc', 'a-b', 'é', 'x'.repeat(65)]
      .map(key => JSON.stringify({ [key]: 'PRIVATE' })),
  ]) {
    assert.throws(() => consume(raw), { message: 'Invalid managed public environment' });
  }
});

// feature: cliFlags/env
test('managed frozen CLI binds only assigned values and refuses conflicting runtime sources before traffic', async t => {
  const root = await mkdtemp(join(process.cwd(), '.public-env-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const traffic = [];
  const server = createServer((req, res) => { traffic.push(req.url); res.end('ok'); });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const file = join(root, 'test.yaml');
  const manifest = join(root, 'manifest.json');
  const url = 'http://127.0.0.1:' + server.address().port + '/${env.TARGET}';
  await writeFile(file, JSON.stringify({
    execution: [{ executor: 'http', scenario: 'api' }],
    scenarios: { api: { steps: [{ request: { url } }] } },
  }));
  await writeFile(manifest, JSON.stringify({ version: 1, scenarios: [{
    executor: 'http', scenarioRef: 'api', scenarioId: 'scn-0000000001',
    executionIndex: 0, artifactStem: '00-scn-0000000001',
  }] }));
  const cli = (extra, ...args) => promisify(execFile)(process.execPath, [
    resolve('dist/cli.js'), 'run', file, '--json', '--output', join(root, extra.MAXOPERF_RUNTIME_AI_SOCKET ? 'broker' : 'out'), ...args,
  ], { cwd: root, env: {
    ...process.env, MAXOPERF_RUN_ID: 'run-1', MAXOPERF_RUNNER_ID: 'worker-1',
    MAXOPERF_SCENARIO_MANIFEST: manifest, MAXOPERF_PUBLIC_ENV: '{"TARGET":"assigned"}',
    TARGET: 'ambient', ...extra,
  } });
  for (const [extra, args] of [
    [{ MAXOPERF_RUN_ID: undefined, MAXOPERF_RUNNER_ID: undefined, MAXOPERF_SCENARIO_MANIFEST: undefined }, ['--frozen']],
    [{ MAXOPERF_PUBLIC_ENV: 'PRIVATE' }, ['--frozen']],
    [{}, ['--frozen', '--env', 'TARGET']],
    [{}, ['--frozen', '--runtime-provider', 'maxoperf']],
    [{}, []],
    [{}, ['--frozen', '--secret', 'TARGET']],
    [{}, ['--frozen', '--trust-tools']],
  ]) {
    await assert.rejects(cli(extra, ...args), error => {
      assert.match(error.stderr + error.stdout, /public environment|NOT_AUTHORIZED/i);
      assert.doesNotMatch(error.stderr + error.stdout, /PRIVATE|assigned|ambient/);
      return true;
    });
  }
  assert.deepEqual(traffic, []);
  const { stdout } = await cli({}, '--frozen');
  assert.equal(JSON.parse(stdout).completed, 1);
  assert.deepEqual(traffic, ['/assigned']);
  if (process.platform === 'linux') {
    // A broker can be assigned to a mixed journey with deterministic steps.
    // These steps need no decision, so the socket must stay unused.
    await cli({ MAXOPERF_RUNTIME_AI_HANDSHAKE: 'a'.repeat(64), MAXOPERF_RUNTIME_AI_SOCKET: '/unused' },
      '--frozen');
    assert.deepEqual(traffic, ['/assigned', '/assigned']);
  }
});

test('broker CLI refuses local overrides before resolving ambient values or reading the project', {
  skip: process.platform !== 'linux',
}, async t => {
  const { journeyCommand } = await import('../dist/journey/cli.js');
  const managed = {
    MAXOPERF_RUN_ID: 'run-1', MAXOPERF_RUNNER_ID: 'worker-1', MAXOPERF_SCENARIO_MANIFEST: '/unused',
    MAXOPERF_RUNTIME_AI_HANDSHAKE: 'a'.repeat(64), MAXOPERF_RUNTIME_AI_SOCKET: '/unused',
  };
  const names = [...Object.keys(managed), 'MAXOPERF_PUBLIC_ENV'];
  const saved = new Map(names.map(key => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  for (const args of [
    [], ['--env', 'UNASSIGNED'], ['--secret', 'PRIVATE'], ['--trust-tools'],
    ['--provider', 'local'], ['--compile-provider', 'local'], ['--runtime-provider', 'maxoperf'],
    ['--api-key-env', 'PRIVATE'], ['--allow-generated'], ['--directive', 'override'],
    ['--profile', 'alternate'], ['--browsers', 'chrome'], ['--tunnel', 'db=PRIVATE'],
    ['--expose', 'api=8080'], ['--scenario', 'shop'],
  ]) {
    Object.assign(process.env, managed, { MAXOPERF_PUBLIC_ENV: '{"TARGET":"assigned"}' });
    await assert.rejects(journeyCommand('run', args.length ? ['--frozen', ...args] : []),
      /isolated frozen assignment/);
    assert.equal(process.env.MAXOPERF_PUBLIC_ENV, undefined);
    assert.equal(process.env.MAXOPERF_RUNTIME_AI_HANDSHAKE, undefined);
  }
  Object.assign(process.env, managed);
  await assert.rejects(journeyCommand('run', ['--frozen', '--env', 'UNASSIGNED']), /isolated frozen assignment/);
});
