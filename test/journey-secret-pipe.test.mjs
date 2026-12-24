// tier: e2e
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, open, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { parseSecretBindings } from '../dist/journey/managed.js';

const token = 'private-test-sentinel';
const encoded = JSON.stringify({ TOKEN: token });
const managed = {
  MAXOPERF_SECRET_FD: '3', MAXOPERF_RUN_ID: 'run-1', MAXOPERF_RUNNER_ID: 'worker-1',
  MAXOPERF_SCENARIO_MANIFEST: '/unused',
};

test('secret bindings require canonical bounded UTF-8 JSON without logging values', () => {
  const parse = raw => parseSecretBindings(Buffer.from(raw));
  const map = Object.fromEntries(Array.from({ length: 31 }, (_, i) =>
    ['K' + String(i).padStart(2, '0'), 'a\nb']));
  map['_'.repeat(64)] = 'å';
  assert.deepEqual(parse(JSON.stringify(map)), map);
  const boundary = JSON.stringify({ KEY: 'é'.repeat(32763) });
  assert.equal(Buffer.byteLength(boundary), 65536);
  assert.deepEqual(parse(boundary), JSON.parse(boundary));
  for (const raw of [
    '', 'null', '[]', '{}', 'true', 'PRIVATE', encoded + '\n',
    '{"TOKEN": "PRIVATE"}', '{"Z":"a","A":"b"}', '{"A":"a","A":"b"}', '{"A":"\\u0078"}',
    JSON.stringify({ ...map, EXTRA: 'x' }), boundary.replace('é', 'éa'),
    Buffer.concat([Buffer.from('{"A":"'), Buffer.from([255]), Buffer.from('"}')]),
    ...['', 'a\0b', null, 2, ['x'], {}, false].map(value => JSON.stringify({ TOKEN: value })),
    ...['__proto__', 'prototype', 'constructor', '0abc', 'a-b', 'é', 'x'.repeat(65)]
      .map(key => JSON.stringify({ [key]: token })),
  ]) {
    assert.throws(() => parse(raw), { message: 'Invalid managed secret bindings' });
  }
});

// integration feature: cliFlags/profile cliFlags/secret
test('secret marker is removed before CLI parsing and never permits alternate inputs', async t => {
  const { journeyCommand } = await import('../dist/journey/cli.js');
  const names = [...Object.keys(managed), 'MAXOPERF_RUNTIME_AI_HANDSHAKE', 'MAXOPERF_RUNTIME_AI_SOCKET'];
  const saved = new Map(names.map(key => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const denied = async (command, args, expected) => {
    process.env.MAXOPERF_SECRET_FD = '3';
    await assert.rejects(journeyCommand(command, args), expected);
    assert.equal(process.env.MAXOPERF_SECRET_FD, undefined);
  };
  for (const name of names) delete process.env[name];
  await denied('run', ['--frozen'], /isolated frozen assignment/);
  Object.assign(process.env, managed);
  await denied('run', ['--unknown-option'], /unknown option/i);
  await denied('compile', ['--frozen'], /isolated frozen assignment/);
  await denied('plan', [], /isolated frozen assignment/);
  await denied('run', [], /isolated frozen assignment/);
  for (const flags of [
    ['--env', 'UNASSIGNED'], ['--secret', 'PRIVATE'], ['--trust-tools'], ['--allow-generated'],
    ['--provider', 'local'], ['--runtime-provider', 'maxoperf'], ['--compile-provider', 'local'],
    ['--profile', 'other'], ['--directive', 'override'], ['--browsers', 'chrome'],
    ['--tunnel', 'db=PRIVATE'], ['--expose', 'api=8080'], ['--scenario', 'shop'],
  ]) await denied('run', ['--frozen', ...flags], /isolated frozen assignment/);
  process.env.MAXOPERF_RUNTIME_AI_HANDSHAKE = 'a'.repeat(64);
  process.env.MAXOPERF_RUNTIME_AI_SOCKET = '/unused';
  await denied('run', ['--frozen'], /secret bindings|NOT_AUTHORIZED/i);
  for (const fd of ['', '03', '0', '1', '2', '4', '3\n']) {
    process.env.MAXOPERF_SECRET_FD = fd;
    await assert.rejects(journeyCommand('run', ['--frozen']), /secret descriptor/i);
    assert.equal(process.env.MAXOPERF_SECRET_FD, undefined);
  }
});

test('a frozen worker takes secrets from pipe 3 and combines them with reviewed public bindings', {
  skip: process.platform === 'win32', timeout: 60000,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'mp-pipe-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const traffic = [];
  const server = createServer((req, res) => {
    traffic.push([req.url, req.headers['x-key']]);
    res.end('ok');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const manifest = join(root, 'manifest.json');
  await writeFile(manifest, JSON.stringify({ version: 1, scenarios: [{
    executor: 'http', scenarioRef: 'api', scenarioId: 'scn-0000000001',
    executionIndex: 0, artifactStem: '00-scn-0000000001',
  }] }));
  const url = 'http://127.0.0.1:' + server.address().port + '/${env.ROUTE}';
  await writeFile(join(root, 'worker.yaml'), JSON.stringify({
    execution: [{ executor: 'http', scenario: 'api' }],
    scenarios: { api: { steps: [{ request: { url, headers: { 'X-Key': '${secret.TOKEN}' } } }] } },
  }));
  const cli = async (payload, fd = 'pipe') => {
    const child = spawn(process.execPath, [
      resolve('dist/cli.js'), 'run', 'worker.yaml', '--frozen', '--json', '--output', 'out',
    ], { cwd: root, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe', fd], env: {
      ...process.env, ...managed, MAXOPERF_SCENARIO_MANIFEST: manifest,
      MAXOPERF_PUBLIC_ENV: '{"ROUTE":"reviewed"}', TOKEN: 'ambient',
    } });
    let text = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { text += data; });
    if (fd === 'pipe') {
      child.stdio[3].on('error', error => {
        if (!['EPIPE', 'ECONNRESET'].includes(error.code)) throw error;
      });
      child.stdio[3].write(payload.slice(0, 3));
      child.stdio[3].end(payload.slice(3));
    }
    const [code] = await once(child, 'close');
    assert.doesNotMatch(text, /private-test-sentinel|ambient/);
    return { code, text };
  };
  const path = join(root, 'not-a-pipe');
  await writeFile(path, encoded);
  const file = await open(path, 'r');
  try {
    for (const [raw, fd] of [[encoded, file.fd], [encoded + ' '], [JSON.stringify({ TOKEN: token.repeat(4000) })]]) {
      const result = await cli(raw, fd);
      assert.equal(result.code, 1);
      assert.match(result.text, /managed secret bindings/i);
    }
  } finally { await file.close(); }
  assert.deepEqual(traffic, []);
  const { code, text } = await cli(encoded);
  assert.equal(code, 0, text);
  assert.equal(JSON.parse(text).completed, 1);
  assert.deepEqual(traffic, [['/reviewed', token]]);
  for (const name of await readdir(join(root, 'out'), { recursive: true, withFileTypes: true })) {
    if (name.isFile()) assert.equal((await readFile(join(name.parentPath, name.name))).includes(token), false);
  }
});
