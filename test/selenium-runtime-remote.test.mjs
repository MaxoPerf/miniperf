// tier: integration
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { seleniumScenario } from '../dist/executors/functional/selenium-actions.js';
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
ChromeOptions = FirefoxOptions = SafariOptions = EdgeOptions = _Options
def _rec(kind):
    def make(**kw):
        CALLS.append({'kind': kind, 'keys': sorted(kw), 'caps': kw['options'].caps if kw.get('options') else None,
                      'args': kw['options'].args if kw.get('options') else None,
                      'binary': getattr(kw.get('options'), 'binary_location', None),
                      'url': kw.get('command_executor')})
        return object()
    return make
Chrome, Firefox, Safari, Remote, Edge = _rec('chrome'), _rec('firefox'), _rec('safari'), _rec('remote'), _rec('edge')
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
  'webdriver/edge/__init__.py': '',
  'webdriver/edge/service.py': 'class Service:\n    def __init__(self, path=None): self.path = path\n',
  'webdriver/firefox/__init__.py': '',
  'webdriver/firefox/service.py': 'class Service:\n    def __init__(self, path=None): self.path = path\n',
};

async function launchWith(config,probe='launch(CONFIG, None, None)\nprint(json.dumps(w.CALLS))',env={}) {
  const dir = await mkdtemp(join(tmpdir(), 'mp-remote-'));
  try {
    for (const [name, text] of Object.entries(stub)) {
      await mkdir(join(dir, 'selenium', name, '..'), { recursive: true });
      await writeFile(join(dir, 'selenium', name), text);
    }
    const base = { browser: 'chrome', capabilities: {}, driverPath: null, chromeBinary: null, firefoxBinary: null,
      headless: false, noSandbox: false, transactions: [], variables: {} };
    const script = seleniumScript(JSON.stringify(JSON.stringify({ ...base, ...config })));
    await writeFile(join(dir, 'probe.py'), `${script}\nimport selenium.webdriver as w\n${probe}\n`);
    const { stdout } = await exec('python3', ['-I', '-c', `import sys; sys.path.insert(0, ${JSON.stringify(dir)}); exec(open(${JSON.stringify(join(dir, 'probe.py'))}).read())`], { env: { PATH: process.env.PATH, ...env } });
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

// feature: workloadKeys/remoteCapabilities
test('one remote launch builds exactly one Remote session with the provider capabilities', async () => {
  const calls = await launchWith({ remoteUrl: 'http://127.0.0.1:4723', capabilities: { browserName: 'Chrome', 'appium:automationName': 'UiAutomator2' } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].caps['appium:automationName'], 'UiAutomator2');
});

// feature: executors/selenium
test('edge builds the Edge driver with its native options and no fixed path', async () => {
  const [call] = await launchWith({ browser: 'edge', headless: true, noSandbox: true,
    capabilities: { 'ms:edgeOptions': { args: ['--lang=de'], binary: '/opt/edge/bin', prefs: { a: 1 } } } });
  assert.equal(call.kind, 'edge');
  assert.deepEqual(call.keys, ['options', 'service']);
  assert.ok(call.args.includes('--lang=de') && call.args.includes('--headless=new') && call.args.includes('--no-sandbox'));
  assert.equal(call.binary, '/opt/edge/bin');
  assert.deepEqual(call.caps.exp, { prefs: { a: 1 } });
  const remote = await launchWith({ browser: 'edge', remoteUrl: 'http://127.0.0.1:4444' });
  assert.equal(remote[0].kind, 'remote');
});

const journey = `
def run_actions(driver, actions, *rest):
    if actions != 'ok':
        raise AssertionError(actions)
class D: pass
run_journey(D(), CONFIG, None, None)
`;
async function failedRow(message, { profile, env = {}, privateValues } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'mp-journey-'));
  try {
    const transactionPath = join(dir, 'transactions.ldjson');
    const probe = `try:\n    ${journey.split('\n').join('\n    ')}\nexcept AssertionError:\n    pass\nprint('[]')`;
    await launchWith({ scenarioName: 's', transactionPath, timeout: 1, stopAfterFailure: false, variables: {},
      ...(privateValues && { privateValues }),
      transactions: [{ label: 'one', actions: 'ok' }, { label: 'two', actions: message }] }, probe,
    { ...env, ...(profile && { MINIPERF_RESULT_PROFILE: 'platform' }) });
    return (await readFile(transactionPath, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  } finally { await rm(dir, { recursive: true, force: true }); }
}
const SECRET = 's3 cr*t!~';
const forms = [SECRET, 's3%20cr*t!~', 's3%20cr%2At%21~', 's3+cr%2At%21~', 's3+cr%2At%21%7E', 's3+cr*t%21%7E'];
const redactEnv = { MINIPERF_REDACT_ENV: 'API_TOKEN', API_TOKEN: SECRET };

// feature: executors/selenium
test('a failed step carries its masked error text on the platform profile only', async () => {
  const on = await failedRow('token ' + SECRET, { profile: true, env: redactEnv });
  assert.deepEqual(Object.keys(on[1]).length, 7);
  assert.equal(on[0].error, null);
  assert.equal(on[1].error, 'AssertionError: token ********');
  const off = await failedRow('token ' + SECRET, { env: redactEnv });
  assert.equal(off[1].error, 'AssertionError');
  const long = await failedRow('x'.repeat(6000), { profile: true });
  assert.equal(long[1].error.length, 4096);
  const fixed = await failedRow('token ' + SECRET, { profile: true, env: redactEnv, privateValues: true });
  assert.equal(fixed[1].error, 'AssertionError: Selenium assertion failed');
});

// feature: workloadKeys/credentialsRef
test('no form of a redact-list value reaches the transaction file', async () => {
  for (const form of forms) {
    const rows = await failedRow(`GET http://h/?q=${form}&z=1 failed`, { profile: true, env: redactEnv });
    assert.equal(rows[1].error, 'AssertionError: GET http://h/?q=********&z=1 failed', form);
    assert.ok(!JSON.stringify(rows).includes(form), form);
  }
});

// feature: executors/selenium
test('scenarios accept edge and check its native options', () => {
  const ok = seleniumScenario({ browser: 'Edge', requests: ['http://x.test/'], capabilities: { 'ms:edgeOptions': { args: ['--a'], binary: '/b' } } });
  assert.equal(ok.browser, 'edge');
  assert.throws(() => seleniumScenario({ browser: 'edge', requests: ['http://x.test/'], capabilities: { 'ms:edgeOptions': { args: 'a' } } }), /ms:edgeOptions option: args/);
  assert.throws(() => seleniumScenario({ browser: 'opera', requests: ['http://x.test/'] }), /Edge/);
});
