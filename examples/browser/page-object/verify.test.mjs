// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const bin = fileURLToPath(new URL('../../../dist/cli.js', import.meta.url));
const page = message => `<!doctype html><label>Book <input id="book"></label><button>Reserve</button><p role="status"></p>
<script>document.querySelector('button').onclick = () => {
  document.querySelector('[role=status]').textContent = '${message} ' + document.querySelector('#book').value;
};</script>`;

test('the page object drives the journey page and a wrong status fails the run', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mp-page-'));
  let message = 'Reserved';
  const server = createServer((_, response) => response.setHeader('content-type', 'text/html').end(page(message)));
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(async () => { server.close(); await rm(dir, { recursive: true, force: true }); });
  await cp(fileURLToPath(new URL('.', import.meta.url)), dir, { recursive: true });
  let project = await readFile(join(dir, 'run.yaml'), 'utf8');
  // CI names its installed Chrome. Without it the default browser lookup applies.
  if (process.env.MINIPERF_TEST_CHROME) {
    project = project.replace('browser: chrome', 'browser: ' + JSON.stringify({ executablePath: process.env.MINIPERF_TEST_CHROME }));
  }
  await writeFile(join(dir, 'run.yaml'), project);
  const run = async () => {
    const env = { ...process.env, SHOP_URL: 'http://127.0.0.1:' + server.address().port };
    const result = await promisify(execFile)(process.execPath, [bin, 'run', 'run.yaml', '--env', 'SHOP_URL', '--trust-tools'], { cwd: dir, env, timeout: 60_000 })
      .catch(error => error);
    return { code: result.code ?? 0, output: result.stdout + result.stderr };
  };
  const passed = await run();
  assert.equal(passed.code, 0, passed.output);
  message = 'Sold out';
  const failed = await run();
  assert.notEqual(failed.code, 0, failed.output);
  assert.match(failed.output, /STEP_FAILED/);
});
