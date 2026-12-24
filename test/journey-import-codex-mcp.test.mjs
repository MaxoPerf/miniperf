// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const bin = new URL('../dist/cli.js', import.meta.url).pathname;

// feature: cliFlags/server
// feature: cliFlags/from
test('imports a Codex config.toml server and leaves credential settings for review', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'mp-codex-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'server.mjs'), '');
  await writeFile(join(root, 'miniperf.yaml'), 'scenarios: {}\n');
  await writeFile(join(root, 'config.toml'), [
    'model = "any"',
    '[mcp_servers.stock]', 'command = "node"', 'args = ["server.mjs"]',
    '[mcp_servers.remote]', 'url = "https://tools.example/mcp"', 'bearer_token_env_var = "TOKEN"',
    '[mcp_servers.secret]', 'command = "node"', 'args = ["server.mjs"]', 'env = { TOKEN = "DUMMY" }',
  ].join('\n'));
  const cli = async (...args) =>
    JSON.parse((await run(process.execPath, [bin, 'project', 'import-mcp', '--from', 'config.toml', '--json', ...args], { cwd: root })).stdout);
  assert.deepEqual((await cli()).servers.map((s) => [s.name, s.supported]), [['remote', false], ['secret', false], ['stock', true]]);
  const selected = ['--server', 'stock', '--method', 'lookup'];
  const preview = await cli(...selected);
  await cli(...selected, '--apply', '--revision', preview.revision);
  assert.match(await readFile(join(root, 'miniperf.yaml'), 'utf8'), /mcp: stock/);
  await writeFile(join(root, 'config.toml'), '[mcp_servers.stock]\n[mcp_servers.stock]\n');
  await assert.rejects(cli());
});
