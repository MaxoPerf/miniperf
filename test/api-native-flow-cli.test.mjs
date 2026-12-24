// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { parse } from 'yaml';

const cli = join(import.meta.dirname, '../dist/cli.js');
const k6 = process.env.MINIPERF_NATIVE_K6_BINARY || process.env.MINIPERF_K6_PATH;
const flow = `parameters: { base: string, item: string }
instructions: [inventory.md]
directives: [Check the catalog]
steps:
  - id: lookup
    request: { url: '\${base}/books/\${item}', status: 200 }
  - id: stock
    directives: [Inspect the response]
    ai:
      action: assert
      directives: [Consider availability]
      instruction: Is \${item} in stock?
`;
const items = ['atlas', 'guide'];
const prompt = item => [
  'Only use the supplied evidence', 'Check the response', 'Review the inventory',
  'Use the inventory rules', 'Check the catalog', 'Verify ' + item,
  'Inspect the response', 'Consider availability', 'Is ' + item + ' in stock?',
].join('\n');

async function project(t, base) {
  const cwd = await mkdtemp(join(tmpdir(), 'native-flow-cli-'));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  const root = join(cwd, 'project');
  await mkdir(join(root, 'flows'), { recursive: true });
  const sha256 = createHash('sha256').update(flow).digest('hex');
  const source = `version: 1
execution: [{executor: http, scenario: books}]
instructions: [policy.md]
directives: [Check the response]
scenarios:
  books:
    directives: [Review the inventory]
    steps:
${items.map(item => `      - id: ${item}
        use: lookup
        sha256: ${sha256}
        mode: runtime
        directives: [Verify ${item}]
        with: { base: '${base}', item: ${item} }`).join('\n')}
`;
  await writeFile(join(root, 'api.yaml'), source);
  await writeFile(join(root, 'policy.md'), 'Only use the supplied evidence\n');
  await writeFile(join(root, 'flows', 'inventory.md'), 'Use the inventory rules\n');
  await writeFile(join(root, 'flows', 'lookup.yaml'), flow);
  // Launch one directory above the project. Includes are relative to the declaring file.
  const run = async (...args) => {
    const { stdout } = await promisify(execFile)(process.execPath, [cli, ...args, '--json'], {
      cwd, timeout: 20000, signal: t.signal,
      env: { PATH: process.env.PATH, HOME: cwd, TMPDIR: cwd, ...(k6 && { MINIPERF_K6_PATH: resolve(k6) }) },
    });
    return JSON.parse(stdout);
  };
  return { cwd, root, run };
}

test('native CLI plans and exports two uses of a pinned HTTP flow with ordered scoped directives', async t => {
  const base = 'https://example.invalid';
  const { cwd, root, run } = await project(t, base);
  for (const executor of ['k6', 'jmeter', 'locust', 'gatling']) {
    const args = ['project/api.yaml', '--executor', executor];
    const plan = await run('plan', ...args);
    assert.equal(plan.requests, 2);
    assert.equal(plan.runtimeCalls, 2);
    assert.equal(plan.executor, executor);
    assert.ok(plan.files.includes('reviewed.yaml'));
    assert.doesNotMatch(JSON.stringify(plan), /supplied evidence|Verify atlas/);
    const compiled = await run('compile', ...args, '--output', executor);
    assert.deepEqual(compiled, plan);
    const out = join(cwd, executor);
    assert.deepEqual((await readdir(out)).sort(), [...plan.files].sort());
    for (const file of plan.files) {
      const content = await readFile(join(out, file), 'utf8');
      if (file !== 'reviewed.yaml') {
        assert.doesNotMatch(content, /supplied evidence|Verify atlas|Verify guide|in stock\?/);
        continue;
      }
      const reviewed = parse(content);
      assert.deepEqual(reviewed.scenarios.books.steps, items.flatMap(item => [
        { id: item + '.lookup', request: { url: base + '/books/' + item, status: 200 } },
        { id: item + '.stock', ai: { mode: 'runtime', action: 'assert', instruction: prompt(item) } },
      ]));
      assert.doesNotMatch(content, /inventory\.md|policy\.md|lookup\.yaml|directives:|instructions:/);
    }
  }
  await rm(root, { recursive: true });
  const independent = await run('plan', 'k6/reviewed.yaml', '--executor', 'k6');
  assert.equal(independent.requests, 2);
  assert.equal(independent.runtimeCalls, 2);
});

test('native CLI rejects changed flow contents before planning or writing an export', async t => {
  const { cwd, root, run } = await project(t, 'https://example.invalid');
  await writeFile(join(root, 'flows', 'lookup.yaml'), flow + '# changed\n');
  for (const command of ['plan', 'compile']) {
    const output = command === 'compile' ? ['--output', 'generated'] : [];
    await assert.rejects(run(command, 'project/api.yaml', '--executor', 'k6', ...output),
      error => error.code === 1 && /digest mismatch/i.test(error.stderr));
  }
  assert.deepEqual(await readdir(cwd), ['project']);
});

// feature: cliFlags/runtime-budget
test('k6 runtime receives the same scoped instructions before and after removing source flows',
  { skip: !k6 || process.platform === 'win32', timeout: 60000 }, async t => {
    const requests = [], decisions = [];
    const server = createServer(async (req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.url.startsWith('/books/')) {
        requests.push(req.url);
        return res.end(JSON.stringify({ item: req.url.slice(7), stock: 5 }));
      }
      if (req.url !== '/v1/chat/completions') return res.writeHead(404).end();
      let raw = '';
      for await (const part of req) raw += part;
      const { instruction, evidence } = JSON.parse(JSON.parse(raw).messages[1].content);
      decisions.push({ instruction, body: JSON.parse(evidence.response.body) });
      const decision = { schemaVersion: 2, kind: 'assertion', observationId: evidence.observationId, outcome: 'pass' };
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ decision }) }, finish_reason: 'stop' }] }));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.closeAllConnections(); server.close(); });
    const base = 'http://127.0.0.1:' + server.address().port;
    const { root, run } = await project(t, base);
    const args = ['--executor', 'k6', '--allow-generated', '--runtime-provider', 'local',
      '--runtime-endpoint', base + '/v1', '--runtime-model', 'fixture', '--runtime-budget'];
    await run('compile', 'project/api.yaml', '--executor', 'k6', '--output', 'export');
    await assert.rejects(run('run', 'project/api.yaml', ...args, '1'), error => /runtime-budget/.test(error.stderr));
    const lookup = join(root, 'flows', 'lookup.yaml');
    await writeFile(lookup, flow + '# changed\n');
    await assert.rejects(run('run', 'project/api.yaml', ...args, '2'),
      error => error.code === 1 && /digest mismatch/i.test(error.stderr));
    assert.deepEqual([requests.length, decisions.length], [0, 0]);
    await writeFile(lookup, flow);
    for (const file of ['project/api.yaml', 'export/reviewed.yaml']) {
      if (file.startsWith('export/')) await rm(root, { recursive: true });
      const result = await run('run', file, ...args, '2');
      assert.equal(result.ok, true);
      assert.deepEqual(result.observed, { requests: 2, failed: 0 });
      assert.deepEqual(result.runtime, { passed: 2, failed: 0, errors: 0 });
      assert.deepEqual(requests.splice(0), items.map(item => '/books/' + item));
      assert.deepEqual(decisions.splice(0), items.map(item => ({ instruction: prompt(item), body: { item, stock: 5 } })));
    }
  });
