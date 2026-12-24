// tier: e2e
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const fixture = fileURLToPath(new URL('./fixtures/selenium-shadow.json', import.meta.url));
const {MINIPERF_TEST_SELENIUM_PYTEST: pytest, MINIPERF_TEST_CHROME: chrome, MINIPERF_TEST_CHROMEDRIVER: driver} = process.env;
const skip = !(pytest && chrome && driver) && 'requires matched Chrome and driver plus pytest with Selenium';

test('shadow paths resolve through nested roots, light descendants and parent; only ordinary clicks are trusted', {skip, timeout: 90_000}, async t => {
  const page = await readFile(new URL('./fixtures/selenium-shadow.html', import.meta.url));
  const visits = [];
  const server = createServer((request, response) => {
    if (request.url === '/') response.writeHead(200, {'Content-Type': 'text/html'}).end(page);
    else {
      if (request.method === 'POST') visits.push(request.url);
      response.writeHead(204).end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const dir = await mkdtemp(join(tmpdir(), 'miniperf-shadow-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const output = join(dir, 'artifacts');
  await assert.rejects(exec(process.execPath, [cli, '-n', fixture,
    '-o', 'settings.env.SHADOW_ORIGIN=http://127.0.0.1:' + server.address().port,
    '-o', 'settings.artifacts-dir=' + output, '-o', 'modules.selenium.command=' + pytest,
    '-o', 'modules.selenium.headless=true', '-o', 'modules.selenium.noSandbox=true',
    '-o', 'modules.selenium.driverPath=' + driver, '-o', 'modules.selenium.chromeBinary=' + chrome],
  {cwd: dir, env: {...process.env, HOME: dir}, timeout: 65_000}), {code: 1});
  assert.deepEqual(visits.slice().sort(), ['deep/false', 'delayed/false', 'light/false', 'native/true', 'sibling/false', 'single/false'].map(hit => '/clicked/' + hit));
  const records = (await readFile(join(output, 'maxoperf-kpis.ldjson'), 'utf8')).trim().split('\n').map(JSON.parse);
  const overall = records.filter(record => record.outcome === 'all' && record.label !== 'COMBINED');
  assert.deepEqual(overall.map(r => [r.label, r.count, r.succ, r.fail]).sort(), [
    ...['Open','Single','Delayed','Nested','Light','Sibling','Absent','Native'].map(label => [label,1,1,0]),
    ...['Missing','Malformed','Slot','Mixed unsupported'].map(label => [label,1,0,1]),
  ].sort());
});

test('empty locator lists and unsupported strategies fail during journey preparation', async () => {
  const {seleniumScenario} = await import('../dist/executors/functional/selenium-actions.js');
  const compile = locators => seleniumScenario({requests: [{actions: [{type: 'click', locators, param: null, value: null}]}]});
  assert.throws(() => compile([]), /requires a locator/);
  assert.throws(() => compile([{unsupported: '#host'}]), /Unsupported Selenium action/);
});
