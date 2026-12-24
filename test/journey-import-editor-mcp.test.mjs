// tier: e2e
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { parse } from 'yaml';

async function fixture(t) {
  const cwd = await mkdtemp(join(process.cwd(), '.editor-mcp-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, '.vscode'));
  const config = '.vscode/mcp.json';
  const file = join(cwd, 'miniperf.yaml');
  const script = join(cwd, 'warehouse.mjs');
  const initial =
    '# My project\nscenarios:\n  stock:\n    steps:\n      - call: inventory.lookup\n        with: {sku: book}\n';
  await writeFile(file, initial);
  const marker = join(cwd, 'started');
  const code = await readFile('examples/api/journey/warehouse.mjs', 'utf8');
  await writeFile(script, "import { writeFileSync } from 'node:fs'; writeFileSync('started', 'yes');\n" + code);
  const save = (data) => writeFile(join(cwd, config), JSON.stringify(data));
  async function cli(...args) {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [join(process.cwd(), 'dist/cli.js'), 'project', ...args, '--json'],
      { cwd, timeout: 10000 },
    );
    return JSON.parse(stdout);
  }
  const review = (...args) => cli('import-mcp', '--from', config, ...args);
  const select = ['--server', 'warehouse', '--as', 'inventory', '--method', 'lookup'];
  return { file, initial, marker, script, save, cli, review, select };
}

const stdio = { type: 'stdio', command: 'node', args: ['${workspaceFolder}/warehouse.mjs'] };

// feature: cliFlags/connect
test('import a workspace servers map and connect to the reviewed local script only on request', async (t) => {
  const { file, initial, marker, script, save, cli, review, select } = await fixture(t);
  await save({ servers: { warehouse: stdio }, inputs: [] });
  assert.deepEqual((await review()).servers, [
    { name: 'warehouse', supported: true, source: 'mcp-stdio' },
  ]);
  const preview = await review(...select);
  const apply = () => review(...select, '--apply', '--revision', preview.revision);
  const code = await readFile(script, 'utf8');
  await writeFile(script, code + '\n');
  await assert.rejects(apply(), /changed/);
  assert.equal(await readFile(file, 'utf8'), initial);
  await writeFile(script, code);
  assert.equal((await apply()).applied, true);
  const project = parse(await readFile(file, 'utf8'));
  assert.deepEqual(project.mcp.servers.warehouse, { command: 'node', args: ['warehouse.mjs'] });
  assert.deepEqual(project.tools.inventory.functions, { lookup: { ai: false } });
  await assert.rejects(readFile(marker), { code: 'ENOENT' });
  const result = await cli('tools', '--connect', 'inventory', '--trust-tools');
  assert.equal(await readFile(marker, 'utf8'), 'yes');
  assert.equal(result.server.methods[0].name, 'inventory.lookup');
  assert.equal(result.server.methods[0].ai, false);
});

test('accept httpUrl as an alternate field while retaining strict endpoint and launcher checks', async (t) => {
  const { file, save, review, select } = await fixture(t);
  const httpUrl = 'https://host.example.test/mcp';
  await save({
    mcpServers: {
      warehouse: { httpUrl },
      both: { httpUrl, url: httpUrl },
      headers: { httpUrl, headers: { Authorization: 'private' } },
      insecure: { httpUrl: 'http://host.example.test' },
      query: { httpUrl: httpUrl + '?token=private' },
      env: { ...stdio, args: ['${env:SECRET}/warehouse.mjs'] },
      traversal: { ...stdio, args: ['${workspaceFolder}/../warehouse.mjs'] },
      legacy: { httpUrl, type: 'sse' },
    },
  });
  const list = await review();
  assert.equal(list.servers.length, 8);
  assert.doesNotMatch(JSON.stringify(list), /private|host.example/);
  assert.deepEqual(list.servers.filter((s) => s.supported), [
    { name: 'warehouse', source: 'mcp-http', supported: true },
  ]);
  const preview = await review(...select);
  await review(...select, '--apply', '--revision', preview.revision);
  const project = parse(await readFile(file, 'utf8'));
  assert.deepEqual(project.mcp.servers, { warehouse: { url: httpUrl } });
});

test('reject ambiguous configuration roots before preview or mutation', async (t) => {
  const { file, initial, save, review, select } = await fixture(t);
  await save({ mcpServers: { warehouse: { command: 'node', args: ['warehouse.mjs'] } }, servers: {} });
  await assert.rejects(review(...select), /configuration/);
  assert.equal(await readFile(file, 'utf8'), initial);
});
