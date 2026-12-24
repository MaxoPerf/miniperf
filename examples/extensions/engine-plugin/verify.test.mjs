// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const cli = fileURLToPath(new URL('../../../dist/cli.js', import.meta.url));
const sdk = fileURLToPath(new URL('../../../packages/sdk/bin/miniperf-sdk.mjs', import.meta.url));

test('the plugin passes sdk check and provides every part the journey names', { skip: !process.features.typescript }, async () => {
  const { contributions } = await import('./plugins/shop.ts');
  const output = execFileSync(process.execPath, [sdk, 'check', './plugins/shop.ts'], { cwd: here, encoding: 'utf8' });
  const provided = Object.values(contributions).flatMap(parts => Object.keys(parts)).sort();
  for (const name of provided) assert.ok(output.includes(`Engine part: shop:${name} (`), name);
  const journey = readFileSync(new URL('journey.yaml', import.meta.url), 'utf8');
  assert.deepEqual([...journey.matchAll(/plugin: "?shop:([a-z-]+)/g)].map(match => match[1]).sort(), provided);
  assert.equal(Object.keys(contributions).length, 8);
});

/** Run the journey against its own shop, both on a free port, in a copy of this folder. */
async function runShop(t, env = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'engine-plugin-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  for (const name of ['journey.yaml', 'server.mjs', 'plugins']) cpSync(join(here, name), join(folder, name), { recursive: true });
  const server = spawn(process.execPath, ['server.mjs'], { cwd: folder, env: { ...process.env, ...env, PORT: '0' } });
  t.after(() => server.kill());
  let log = '';
  server.stdout.on('data', chunk => { log += chunk; });
  while (!log.includes('\n')) await once(server.stdout, 'data');
  const origin = /http:\/\/127\.0\.0\.1:\d+/.exec(log)[0];
  const journey = join(folder, 'journey.yaml');
  writeFileSync(journey, readFileSync(journey, 'utf8').replaceAll('http://127.0.0.1:4173', origin));
  const result = await new Promise(done => execFile(process.execPath, [cli, 'run', 'journey.yaml', '--trust-tools', '--plain'],
    { cwd: folder, timeout: 60_000 }, (error, stdout, stderr) => done({ code: error?.code ?? 0, output: stdout + stderr })));
  const results = join(folder, '.miniperf', 'results');
  const saved = readFileSync(join(results, readdirSync(results)[0], 'maxoperf-kpis.ldjson'), 'utf8').trim().split('\n')
    .map(JSON.parse).filter(row => row.label === 'buy' && row.sample_kind === 'request' && row.outcome === 'all');
  const count = label => saved.filter(row => row.step_label === label).reduce((sum, row) => sum + row.count, 0);
  const lines = [...log.matchAll(/^POST (\S+) (\d+) (\S+) (.*)$/gm)].map(([, path, status, client, body]) => ({ path, status, client, body }));
  return { ...result, count, lines, orders: lines.filter(line => line.path === '/orders'),
    receipts: lines.filter(line => line.path === '/receipts'), csv: readFileSync(join(folder, 'orders.csv'), 'utf8').trim().split('\n').slice(1) };
}

test('every part has its effect on the shop, the saved samples and the output file', { skip: !process.features.typescript }, async t => {
  const run = await runShop(t);
  assert.equal(run.code, 0, run.output);
  // Scheduler: two users every half second for 3 s is at most 26 orders. Without it, loopback gives hundreds.
  assert.ok(run.orders.length >= 4 && run.orders.length <= 26, String(run.orders.length));
  // Transport and request hook: the shop saw this client, and accepted every signature.
  assert.deepEqual([...new Set(run.lines.map(line => `${line.client} ${line.status}`))], ['node 201']);
  // Data source: the names come from the rows.
  assert.deepEqual([...new Set(run.orders.map(line => line.body))].sort(), [1, 2, 3, 4].map(n => `{"user":"user-${n}"}`));
  // Extractor and step: each order ID comes back in one receipt.
  assert.deepEqual(run.receipts.map(line => line.body).sort(), run.orders.map((_, i) => `orders:order-${i + 1}`).sort());
  // Output and saved samples agree with the shop.
  assert.equal(run.csv.length, run.lines.length);
  assert.deepEqual([run.count('Create order'), run.count('Send receipt')], [run.orders.length, run.receipts.length]);
});

test('the response check fails orders that are out of stock', { skip: !process.features.typescript }, async t => {
  const run = await runShop(t, { STOCK: '0' });
  assert.equal(run.code, 1, run.output);
  assert.match(run.output, /shop:in-stock: out of stock/);
  assert.equal(run.receipts.length, 0);
  assert.deepEqual(run.csv, run.orders.map(() => '"Create order",failed_assertion'));
});

const guide = readFileSync(new URL('../../../site/guides/engine-plugins.md', import.meta.url), 'utf8');
const trimmed = text => text.split('\n').map(line => line.trim()).join('\n');

test('every guide snippet runs or is part of this example', { skip: !process.features.typescript }, async t => {
  const blocks = [...guide.matchAll(/(?:<!-- (file: \S+|excerpt: \S+|run(?: exit=\d)?|serve|output) -->\n)?^```(\w+)\n([\s\S]*?)^```$/gm)];
  assert.equal(blocks.length, guide.match(/^```\w/gm).length);
  const folder = mkdtempSync(join(tmpdir(), 'engine-guide-'));
  let server, output = '';
  t.after(() => { server?.kill(); rmSync(folder, { recursive: true, force: true }); });
  // Without its own package.json, npm would install into a folder above this one that has one.
  writeFileSync(join(folder, 'package.json'), '{"private":true}');
  const port = await new Promise(done => {
    const probe = createServer().listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => done(port)); });
  });
  const local = text => text.replaceAll('4173', String(port));
  for (const [, marker, language, body] of blocks) {
    assert.ok(marker, `a ${language} block has no test marker:\n${body}`);
    const [kind, value] = marker.split(/:? /);
    if (kind === 'file') writeFileSync(join(folder, value), local(body));
    else if (kind === 'excerpt') {
      const source = trimmed(readFileSync(join(here, value), 'utf8'));
      // A YAML excerpt can join lines from several places of the journey.
      const pieces = language === 'yaml' ? body.trim().split('\n') : [body.trim()];
      for (const piece of pieces) assert.ok(source.includes(trimmed(piece)), `not in ${value}:\n${piece}`);
    } else if (kind === 'serve') {
      server = spawn(process.execPath, ['server.mjs'], { cwd: folder, stdio: 'ignore' });
      for (let ready = false; !ready; await sleep(50)) ready = await fetch(`http://127.0.0.1:${port}/`).then(() => true, () => false);
    } else if (kind === 'run') {
      const expected = Number(value?.split('=')[1] ?? 0);
      for (const line of body.trim().split('\n')) {
        const script = `miniperf() { if [ "$1" = sdk ]; then shift; node "${sdk}" "$@"; else node "${cli}" "$@"; fi; }\n${line}`;
        const result = await new Promise(done => execFile('bash', ['-c', script], { cwd: folder, timeout: 60_000 },
          (error, stdout, stderr) => done({ code: error?.code ?? 0, output: stdout + stderr })));
        assert.equal(result.code, expected, `${line}\n${result.output}`);
        output = result.output;
      }
    } else for (const line of body.trim().split('\n')) assert.ok(output.includes(line), `missing "${line}" in:\n${output}`);
  }
});
