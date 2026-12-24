// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { seleniumScenario } from '../dist/executors/functional/selenium-actions.js';
import { seleniumScript } from '../dist/executors/functional/selenium-runtime.js';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const { MINIPERF_TEST_SELENIUM_PYTEST: command, MINIPERF_TEST_SELENIUM_PYTHON: python,
  MINIPERF_TEST_CHROME: chromeBinary, MINIPERF_TEST_CHROMEDRIVER: driverPath } = process.env;
const compile = (action, host) => seleniumScenario({ requests: [{ actions: [action] }] }, host)
  .transactions[0].actions[0];

// integration feature: stepActions/screenshot
test('Selenium accepts explicit viewport capture with optional fixed PNG name only', () => {
  for (const action of ['screenshot', 'screenshot()', { type: 'screenshot', param: null, value: null }])
    assert.deepEqual(compile(action), { kind: 'screenshot' });
  for (const action of ['screenshot(cart.png)', 'screenshot("cart.png")', { screenshot: 'cart.png' },
    { type: 'screenshot', param: 'cart.png', value: null }])
    assert.deepEqual(compile(action), { kind: 'screenshot', name: 'cart.png' });
  for (const param of ['../escape.png', 'outside/shot.png', '/tmp/shot.png', 'a\\b.png', 'C:shot.png',
    'NUL.png', 'con.foo.png', '.hidden.png', 'x.png\n', 'x.jpg', '${SECRET}.png', 1, false, {}]) {
    assert.throws(() => compile({ type: 'screenshot', param }), /Selenium/);
    assert.throws(() => compile({ screenshot: param }), /Selenium/);
  }
  for (const action of [{ type: 'screenshot', value: 'extra.png' }, { type: 'screenshot', locators: [] },
    { 'screenshot(first.png)': 'second.png' }, 'screenshotByID(foo)'])
    assert.throws(() => compile(action), /Selenium/);
  for (const action of ['screenshot', { type: 'screenshot', param: 'cart.png' }])
    assert.throws(() => compile(action, 'maxoperfRuntimeAi'), /Selenium/);
  assert.throws(() => seleniumScenario({ requests: [
    { actions: ['screenshot(cart.png)'] }, { actions: [{ screenshot: 'Cart.png' }] },
  ] }), /duplicate Selenium screenshot/i);
});

test('generated screenshot writer refuses missing roots, existing files and symlink redirection', {
  skip: !python, timeout: 15000,
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'selenium-files-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const probe = seleniumScript(JSON.stringify('{}')) + `
from pathlib import Path
class Driver:
    def get_screenshot_as_png(self):
        return b'\\x89PNG\\r\\n\\x1a\\nprivate-pixels'
driver = Driver()
def rejected(root, name='cart.png'):
    try:
        save_screenshot(driver, root, name)
    except RuntimeError as err:
        assert 'private-pixels' not in str(err)
    else:
        raise AssertionError('unsafe screenshot write')
rejected(None)
root = Path.cwd()
rejected(str(root), '../outside.png')
if os.name != 'nt':
    (root / 'alias').symlink_to(root)
    rejected(str(root / 'alias'))
save_screenshot(driver, str(root), 'cart.png')
folder, = root.glob('selenium-screenshots-*')
file = folder / 'cart.png'
file.write_bytes(b'original')
save_screenshot(driver, str(root), 'cart.png')
assert file.read_bytes() == b'original'
assert (folder / 'cart-2.png').read_bytes().endswith(b'private-pixels')
(folder / 'cart-3.png').write_bytes(b'planted')
rejected(str(root))
assert (folder / 'cart-3.png').read_bytes() == b'planted'
if os.name != 'nt':
    folder.rename(root / 'old')
    folder.symlink_to(root)
    rejected(str(root))
    assert not (root / 'cart.png').exists()
`;
  await exec(python, ['-c', probe], { cwd: dir, timeout: 10000 });
});

test('native Selenium captures after fallback, attributes the assertion and respects the skip boundary', {
  skip: !(command && chromeBinary && driverPath), timeout: 110000,
}, async t => {
  const visits = [];
  const server = createServer((req, res) => {
    if (!['/start', '/selected', '/other', '/next'].includes(req.url)) return res.writeHead(204).end();
    visits.push(req.url);
    res.setHeader('content-type', 'text/html');
    res.end(req.url === '/start' ? '<a id="secondary" href="/selected">Books</a><a id="last" href="/other">Other</a>' :
      '<title>Books</title><h1>Books</h1>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const dir = await mkdtemp(join(tmpdir(), 'selenium-screens-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const origin = 'http://127.0.0.1:' + server.address().port;
  for (const stop of [true, false]) {
    visits.length = 0;
    const out = join(dir, stop ? 'stop' : 'continue');
    const config = join(dir, 'cart.yaml');
    await writeFile(config, `
settings:
  artifacts-dir: ${JSON.stringify(out)}
  captureErrorBodies: false
execution: [{executor: selenium, scenario: books}]
modules:
  selenium: ${JSON.stringify({ command, chromeBinary, driverPath, headless: true, noSandbox: true })}
scenarios:
  books:
    browser: Chrome
    timeout: 2s
    skip-on-failure: ${stop}
    requests:
      - label: Choose
        url: ${origin}/start
        actions:
          - type: click
            locators: [{id: missing}, {id: secondary}, {id: last}]
          - assertTitle(Books)
          - screenshot(cart.png)
      - label: Check
        actions:
          - screenshot
          - assertTitle(Unexpected)
          - screenshot(after.png)
      - label: Next
        url: ${origin}/next
        actions:
          - {type: screenshot, param: next.png}
`);
    await assert.rejects(exec(process.execPath, [cli, '-n', config], {
      cwd: dir, env: { ...process.env, HOME: dir }, timeout: 50000,
    }), { code: 1 });
    assert.deepEqual(visits, stop ? ['/start', '/selected'] : ['/start', '/selected', '/next']);
    const rows = (await readFile(join(out, 'maxoperf-kpis.ldjson'), 'utf8')).trim().split('\n').map(JSON.parse);
    assert.deepEqual(rows.filter(r => r.outcome === 'all' && r.label !== 'COMBINED')
      .map(r => [r.label, r.succ, r.fail]).sort(), [['Check', 0, 1], ['Choose', 1, 0], ...(stop ? [] : [['Next', 1, 0]])]);
    assert.ok(rows.some(r => r.label === 'Check' && r.outcome === 'failed_assertion' && r.count === 1));
    const sessions = (await readdir(out)).filter(name => name.startsWith('selenium-screenshots-'));
    assert.equal(sessions.length, 1);
    const folder = join(out, sessions[0]);
    if (process.platform !== 'win32') assert.equal((await stat(folder)).mode & 0o777, 0o700);
    const files = await readdir(folder);
    assert.equal(files.length, stop ? 2 : 3);
    assert.ok(files.includes('cart.png'));
    assert.ok(files.some(name => /^screenshot-[a-z0-9]+\.png$/.test(name)));
    assert.equal(files.includes('next.png'), !stop);
    for (const name of files) {
      const file = join(folder, name);
      if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
      const bytes = await readFile(file);
      assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      assert.ok(bytes.readUInt32BE(16) > 0 && bytes.readUInt32BE(20) > 0);
    }
  }
});
