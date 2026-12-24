// tier: e2e
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, symlink, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { parse } from 'yaml';

async function fixture(t) {
  const cwd = await mkdtemp(join(process.cwd(), '.import-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const file = join(cwd, 'miniperf.yaml');
  const source = join(cwd, '.mcp.json');
  const project =
    '# Keep this note\nscenarios:\n  stock:\n    steps:\n      - call: inventory.lookup\n        with: {sku: book}\n        save: result\n      - assert: {expression: "result.quantity > 0"}\n';
  await writeFile(file, project);
  await writeFile(join(cwd, 'warehouse.mjs'), await readFile('examples/api/journey/warehouse.mjs'));
  const settings = {
    mcpServers: {
      warehouse: { type: 'stdio', command: 'node', args: ['warehouse.mjs'] },
      private: { command: 'do-not-print', env: { TOKEN: 'do-not-print' } },
      remote: { type: 'http', url: 'https://example.test/mcp' },
    },
  };
  const save = () => writeFile(source, JSON.stringify(settings));
  await save();
  const cli = async (...args) => {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [join(process.cwd(), 'dist/cli.js'), ...args],
      { cwd, timeout: 18000 },
    );
    return stdout;
  };
  const review = async (...args) =>
    JSON.parse(await cli('project', 'import-mcp', '--json', ...args));
  const select = ['--server', 'warehouse', '--as', 'inventory', '--method', 'lookup'];
  return { cwd, file, source, project, settings, save, cli, review, select };
}

// feature: cliFlags/as
test('select one workspace MCP server and grant only requested direct calls after reviewing both files', async (t) => {
  const { cwd, file, source, project, settings, save, cli, review, select } = await fixture(t);
  const list = await review();
  assert.doesNotMatch(JSON.stringify(list), /do-not-print|example.test|warehouse.mjs/);
  assert.equal(list.servers.find((s) => s.name === 'private').supported, false);
  const first = await review(...select);
  assert.match(first.revision, /^[0-9a-f]{64}$/);
  assert.equal(first.applied, false);
  const stale = () => review(...select, '--apply', '--revision', first.revision);
  await writeFile(file, project + '# edit\n');
  await assert.rejects(stale(), /changed/);
  await writeFile(file, project);
  const script = join(cwd, 'warehouse.mjs');
  const code = await readFile(script, 'utf8');
  await writeFile(script, code + '\n');
  await assert.rejects(stale(), /changed/);
  await writeFile(script, code);
  settings.mcpServers.remote.url = 'https://other.example.test/mcp';
  await save();
  await assert.rejects(stale(), /changed/);
  const second = await review(...select);
  await assert.rejects(
    review(...select, '--method', 'write', '--apply', '--revision', second.revision),
    /changed/,
  );
  assert.equal(await readFile(file, 'utf8'), project);
  assert.equal((await review(...select, '--apply', '--revision', second.revision)).applied, true);
  const text = await readFile(file, 'utf8');
  assert.match(text, /# Keep this note/);
  assert.doesNotMatch(text, /private|do-not-print|other.example.test/);
  assert.deepEqual(parse(text).tools, {
    inventory: { mcp: 'warehouse', functions: { lookup: { ai: false } } },
  });
  assert.deepEqual(parse(text).mcp.servers, {
    warehouse: { command: 'node', args: ['warehouse.mjs'] },
  });
  await assert.rejects(review(...select), /already/);
  await cli('compile', 'miniperf.yaml');
  assert.equal(
    JSON.parse(await cli('run', 'miniperf.yaml', '--frozen', '--trust-tools', '--json')).completed,
    1,
  );
  assert.deepEqual(JSON.parse(await readFile(source, 'utf8')), settings);
});

// feature: cliFlags/from cliFlags/method
test('reject unsafe imports, credential forwarding, duplicate declarations and file aliases', async (t) => {
  const { file, cwd, project, source, review, select } = await fixture(t);
  for (const args of [
    ['--server', 'private', '--method', 'read'],
    ['--server', 'warehouse'],
    [...select, '--apply'],
    [...select, '--from', '../.mcp.json'],
    [...select, '--method', '__proto__'],
  ]) {
    await assert.rejects(
      review(...args),
      (error) => error.code === 1 && !/do-not-print/.test(error.stdout + error.stderr),
    );
  }
  const remote = ['--server', 'remote', '--method', 'check'];
  const approved = await review(...remote);
  assert.equal(approved.source, 'mcp-http');
  await symlink(source, join(cwd, 'alias.json'));
  await assert.rejects(review(...select, '--from', 'alias.json'));
  await writeFile(
    source,
    '{"mcpServers":{},"mcpServers":{"warehouse":{"command":"node","args":["warehouse.mjs"]}}}',
  );
  await assert.rejects(review(...select));
  assert.equal(await readFile(file, 'utf8'), project);
});
