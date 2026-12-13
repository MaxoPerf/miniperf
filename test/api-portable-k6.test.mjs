import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { compilePortableK6 } from '../dist/journey/api-portable-k6.js';
import { bundleJourney, loadProject } from '../dist/journey/bundle.js';
import { k6NativeShortcuts } from '../dist/executors/load/k6-shortcuts.js';

const project = (base, scenario = 'Books') => `version: 1
execution:
  - { executor: http, scenario: ${JSON.stringify(scenario)}, concurrency: 3, iterations: 2 }
scenarios:
  ${JSON.stringify(scenario)}:
    steps:
      - id: issue
        request:
          method: POST
          url: '${base}/issue'
          status: 201
          extract: { ticket: $.order.id }
      - id: lookup
        request:
          url: '${base}/lookup?fixed=1'
          query: { order: '${'${ticket}'}' }
          status: 404
`;

async function save(t, files) {
  const cwd = await mkdtemp(join(tmpdir(), 'portable-k6-'));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  for (const [file, text] of Object.entries(files)) await writeFile(join(cwd, file), text);
  return cwd;
}

test('portable k6 exports only the wrapper and its standalone script, with a matching offline bundle', async t => {
  const scenario = 'Catalog: "🦉" #1';
  const input = project('https://example.invalid', scenario);
  const output = compilePortableK6(input);
  const { files, summary, steps } = output;
  assert.deepEqual(compilePortableK6(input), output);
  assert.deepEqual(summary, { executor: 'k6', scenario, users: 3, iterations: 2, requests: 12,
    runtimeCalls: 0, files: ['load.yaml', 'main.js'] });
  assert.deepEqual(steps, []);
  assert.deepEqual(Object.keys(files), summary.files);
  assert.doesNotMatch(files['main.js'], /from ['"]\.|MINIPERF_RUNTIME|runtimeThresholds/);
  assert.match(files['load.yaml'], /shared/i);
  const wrapper = parse(files['load.yaml']);
  assert.deepEqual(wrapper, {
    execution: [{ executor: 'k6', scenario, concurrency: 3, iterations: 2, loadSource: 'yaml' }],
    scenarios: { [scenario]: { script: 'main.js' } },
  });
  const inspected = loadProject(Buffer.from(files['load.yaml']), 'load.yaml');
  assert.equal(inspected.plan.maxWorkers, 3);
  assert.equal(inspected.plan.executions[0].name, scenario);
  assert.equal(inspected.plan.executions[0].runtime, false);
  const cwd = await save(t, files);
  await writeFile(join(cwd, 'unrelated.txt'), 'not part of this test');
  const bundle = bundleJourney(join(cwd, 'load.yaml'));
  assert.deepEqual(Object.keys(bundle.files), summary.files);
  for (const name of summary.files) assert.equal(Buffer.from(bundle.files[name], 'base64').toString(), files[name]);
});

test('portable k6 refuses live checks, unsupported schedules and ambiguous names before export', () => {
  const source = project('https://example.invalid');
  assert.throws(() => compilePortableK6(source + '      - ai: { mode: runtime, instruction: Is this a book? }\n'),
    error => /runtime/i.test(error.message) && !error.message.includes('book?'));
  assert.throws(() => compilePortableK6(source.replace('iterations: 2', 'duration: 1m')));
  assert.throws(() => compilePortableK6(project('https://example.invalid', ' Books ')));
});

test('portable k6 rejects credential-shaped names and IDs without repeating private input', () => {
  const marker = 'ghp_' + 'q'.repeat(36);
  const base = 'https://example.invalid';
  for (const input of [
    project(base, 'Authorization: private-marker'), project(base, 'private-marker@example.invalid'),
    project(base, marker), project(base).replace('id: issue', 'id: ' + marker),
  ]) {
    assert.throws(() => compilePortableK6(input), e => !e.message.includes(marker) && !e.message.includes('private-marker'));
  }
});

const binary = process.env.MINIPERF_NATIVE_K6_BINARY;
test('portable k6 executes only on request, supports uneven shards and fails closed', {
  timeout: 30000, skip: !binary && 'Requires native k6',
}, async t => {
  let mode = 'ok';
  const seen = [], pending = new Set();
  const server = createServer((req, res) => {
    seen.push([req.method, req.url]);
    if (req.url === '/issue') {
      if (mode === 'redirect') return res.writeHead(302, { Location: '/never' }).end();
      const id = 'a&b=?+ 🦉 ' + seen.length;
      if (mode === 'ok') pending.add(id);
      return res.writeHead(201).end(JSON.stringify({ order: { id: mode === 'ok' ? id : null } }));
    }
    const url = new URL(req.url, 'http://localhost');
    const valid = url.pathname === '/lookup' && url.searchParams.get('fixed') === '1' &&
      pending.delete(url.searchParams.get('order'));
    res.writeHead(valid ? 404 : 400).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const source = project('http://127.0.0.1:' + server.address().port);
  const { files } = compilePortableK6(source);
  const cwd = await save(t, files);
  const run = async (args, code, env = {}) => {
    const result = await promisify(execFile)(binary, ['run', '--quiet', '--no-summary', '--address', '',
      '--no-usage-report', ...args, 'main.js'], { cwd, env: { HOME: cwd, PATH: process.env.PATH, ...env }, signal: t.signal })
      .then(out => ({ ...out, code: 0 }), err => err);
    assert.equal(result.code, code, result.stderr);
  };
  const flags = concurrency => k6NativeShortcuts(files['main.js'], {
    'load-source': 'yaml', concurrency, iterations: 2,
  });
  await run(['--vus', '1', '--iterations', '1'], 108);
  await run(flags(4), 108);
  await run(flags(1), 108, { K6_NO_THRESHOLDS: 'true' });
  assert.deepEqual(seen, []);
  await run(flags(2), 0);
  assert.equal(seen.length, 8);
  await run(flags(1), 0);
  assert.equal(seen.length, 12);
  assert.equal(pending.size, 0);
  await run([], 0);
  assert.equal(seen.length, 24);
  for (mode of ['invalid', 'redirect']) {
    seen.length = 0;
    await run(flags(1), 99);
    assert.deepEqual(seen, [['POST', '/issue'], ['POST', '/issue']]);
  }

  // The plain path omits the plugin and checks status without reading a body.
  const plain = compilePortableK6(source.split('          extract:')[0]);
  assert.doesNotMatch(plain.files['main.js'], /createCorrelation/);
  await writeFile(join(cwd, 'main.js'), plain.files['main.js']);
  seen.length = 0;
  mode = 'ok';
  await run(flags(1), 0);
  assert.deepEqual(seen, [['POST', '/issue'], ['POST', '/issue']]);
  mode = 'redirect';
  await run(flags(1), 99);
});
