// tier: integration
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { seleniumScript } from '../dist/executors/functional/selenium-runtime.js';

const exec = promisify(execFile);
// Minimal selenium stand-in that records driver constructions (no browser, no network, no vendor credentials).
const stub = {
  '__init__.py': '',
  'webdriver/__init__.py': `import json
CALLS = []
class _Options:
    def __init__(self): self.caps = {}; self.args = []
    def set_capability(self, n, v): self.caps[n] = v
    def add_argument(self, a): self.args.append(a)
    def add_experimental_option(self, n, v): self.caps.setdefault('exp', {})[n] = v
ChromeOptions = FirefoxOptions = SafariOptions = _Options
def _rec(kind):
    def make(**kw):
        CALLS.append({'kind': kind, 'keys': sorted(kw), 'caps': kw['options'].caps if kw.get('options') else None,
                      'url': kw.get('command_executor')})
        return object()
    return make
Chrome, Firefox, Safari, Remote = _rec('chrome'), _rec('firefox'), _rec('safari'), _rec('remote')
`,
  'webdriver/chrome/__init__.py': '',
  'webdriver/chrome/service.py': 'class Service:\n    def __init__(self, path=None): self.path = path\n',
  'webdriver/common/__init__.py': '',
  'webdriver/common/by.py': 'class _M(type):\n    def __getattr__(c, n): return n\nclass By(metaclass=_M): pass\n',
  'common/__init__.py': '',
  'common/exceptions.py': 'class NoSuchElementException(Exception): pass\nclass StaleElementReferenceException(Exception): pass\nclass TimeoutException(Exception): pass\n',
  'webdriver/remote/__init__.py': '',
  'webdriver/remote/webelement.py': 'class WebElement: pass\n',
  'webdriver/common/action_chains.py': 'class ActionChains: pass\n',
  'webdriver/common/keys.py': 'class Keys: pass\n',
  'webdriver/support/__init__.py': 'from . import expected_conditions\n',
  'webdriver/support/expected_conditions.py': '',
  'webdriver/support/ui.py': 'class Select: pass\nclass WebDriverWait: pass\n',
  'webdriver/firefox/__init__.py': '',
  'webdriver/firefox/service.py': 'class Service:\n    def __init__(self, path=None): self.path = path\n',
};

async function launchWith(config) {
  const dir = await mkdtemp(join(tmpdir(), 'mp-remote-'));
  try {
    for (const [name, text] of Object.entries(stub)) {
      await mkdir(join(dir, 'selenium', name, '..'), { recursive: true });
      await writeFile(join(dir, 'selenium', name), text);
    }
    const base = { browser: 'chrome', capabilities: {}, driverPath: null, chromeBinary: null, firefoxBinary: null,
      headless: false, noSandbox: false, transactions: [], variables: {} };
    const script = seleniumScript(JSON.stringify(JSON.stringify({ ...base, ...config })));
    await writeFile(join(dir, 'probe.py'), `${script}\nimport selenium.webdriver as w\nlaunch(CONFIG, None, None)\nprint(json.dumps(w.CALLS))\n`);
    const { stdout } = await exec('python3', ['-I', '-c', `import sys; sys.path.insert(0, ${JSON.stringify(dir)}); exec(open(${JSON.stringify(join(dir, 'probe.py'))}).read())`]);
    return JSON.parse(stdout.trim().split('\n').pop());
  } finally { await rm(dir, { recursive: true, force: true }); }
}

test('remoteUrl builds webdriver.Remote against the provider endpoint', async () => {
  const calls = await launchWith({ remoteUrl: 'https://hub.example/wd/hub' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].kind, 'remote');
  assert.equal(calls[0].url, 'https://hub.example/wd/hub');
  assert.deepEqual(calls[0].keys, ['command_executor', 'options']);
});

test('remote session carries merged capabilities and skips local-only options', async () => {
  const calls = await launchWith({ remoteUrl: 'https://hub.example/wd/hub', headless: true, noSandbox: true,
    capabilities: { platformName: 'iOS', 'appium:deviceName': 'iPhone 15' } });
  assert.equal(calls[0].kind, 'remote');
  assert.equal(calls[0].caps.platformName, 'iOS');
  assert.equal(calls[0].caps['appium:deviceName'], 'iPhone 15');
});

test('no remoteUrl keeps the local driver branches', async () => {
  const calls = await launchWith({});
  assert.deepEqual(calls.map(call => call.kind), ['chrome']);
  assert.deepEqual((await launchWith({ browser: 'firefox' })).map(call => call.kind), ['firefox']);
});
