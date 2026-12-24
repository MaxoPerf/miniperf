// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';

const cli = resolve('dist/cli.js');
const file = resolve('examples/ai/secret-binding/catalog.yaml');
const token = 'example-catalog-token-value';

test('the secret reaches the server and appears nowhere in the project or the results', async t => {
  const seen = [];
  const server = createServer((req, res) => { seen.push(req.headers.authorization); res.end('[]'); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const dir = await mkdtemp(join(tmpdir(), 'secret-binding-'));
  t.after(async () => { server.close(); await rm(dir, {recursive: true, force: true}); });
  const env = {...process.env, SITE: 'http://127.0.0.1:' + server.address().port, CATALOG_TOKEN: token};
  const out = join(dir, 'out');
  await promisify(execFile)(process.execPath, [cli, 'run', file, '--env', 'SITE', '--secret', 'CATALOG_TOKEN', '--output', out, '--json'], {env, timeout: 60000});
  assert.deepEqual(seen, ['Bearer ' + token]);
  assert.ok(!(await readFile(file, 'utf8')).includes(token));
  for (const name of await readdir(out)) {
    if (/\.(json|ldjson|csv|txt|log)$/.test(name)) assert.ok(!(await readFile(join(out, name), 'utf8')).includes(token), name);
  }
});
