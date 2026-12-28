// The cases: one bundle for each executor, with what its results must say. Data only.
import { RULES, SECRET } from './metric-truth-check.mjs';


// ── Cases ────────────────────────────────────────────────────────────────────
// `owner` is the label of a transaction's steps and requests when that is not its own.
// labels: what each label must show. `path` ties its sample count to the server's own
// count, `n` fixes it. `bytes` is the size of one sample, `timed` means the tool splits
// out latency. `fail` is the error row: [code, type, message].
// $OK, $MISSING, $WRONG, $PAGE and $DROP are the URLs of the target; $OK_PATH etc. are their paths.
// These engines take a ramp-up, so they get the one a host platform sends by default. The others refuse it.
const RAMPS = ['apiritif', 'jmeter', 'locust', 'tsung', 'selenium'];
const ramps = (executor, files) => RAMPS.includes(executor) || (executor === 'gatling' && !Object.keys(files).length);
// An authored Gatling simulation owns its injection, so the platform sends it no load settings.
const authoredGatling = (executor, files) => executor === 'gatling' && Object.keys(files).length > 0;
const load = (executor, settings, scenario, files = {}) => ({ executor, ...settings, files: { 'execution.yaml':
  `execution:\n  - executor: ${executor}\n${authoredGatling(executor, files) ? '' : `    concurrency: ${settings.users}\n${ramps(executor, files) ? '    ramp-up: 0s\n' : ''}    ${settings.iterations ? `iterations: ${settings.iterations}` : `hold-for: ${settings.seconds}s`}\n`}    scenario: main\nscenarios:\n  main:\n${scenario}`, ...files } });
const script = (executor, settings, file, text) => load(executor, settings, `    script: ${file}\n`, { [file]: text });
// Apiritif and Tsung report the address of a labelled request, as they always have. The others report the label.
const requests = (withCheck) => `    requests:\n      - url: $OK\n        label: open shop\n      - url: $MISSING\n${withCheck ? '      - url: $WRONG\n        assert: ["expected text"]\n' : ''}`;
const STEADY = { users: 3, seconds: 4 }, PAIR = { users: 2, seconds: 4 }, ONCE = { users: 1, iterations: 1 };

// One rule per KPI field, then one per label. `idle` are the rules that must not fire.
// A rule without data is an <error> in the criteria file too, but it did not fire.
const judged = (spec, label, idle = []) => ({ ...spec, quiet: new Set(['avg-ct>5s', 'stdev-rt>5s', ...idle]), criteria: 'reporting:\n  - module: passfail\n    criteria:\n' +
  RULES.map((rule) => `      - "${rule} for 2s, continue as failed"\n`).join('') +
  `      - {subject: fail, label: "${label}", condition: ">", threshold: 0, timeframe: 2s, stop: false, fail: true}\n` +
  '  - module: junit-xml\n    data-source: pass-fail\n    filename: criteria.xml\n' });
const java = (imports, missing) => `${imports}
import java.net.*;
public class SmokeTest {
  static int get(String url) throws Exception { return ((HttpURLConnection) new URL(url).openConnection()).getResponseCode(); }
  @Test public void ok() throws Exception { assertTrue(get("$OK") == 200); }
  @Test public void missing() throws Exception { ${missing} }
  @Test public void broken() throws Exception { throw new IllegalStateException("exploded"); }
}`;
const tests = (missing, broken) => ({ ok: { n: 1 }, missing: { n: 1, fail: missing }, broken: { n: 1, fail: broken } });

// One .NET test project, built and run by `dotnet test`: a passing and a failing case. Like every other executor the run stays `stopped`: a failed case is a failed sample, not a failed run.
const dotnet = (executor, attribute, using, ok, missing, labels) => ({ ...load(executor, ONCE, '    script: Smoke.csproj\n', {
  'Smoke.csproj': `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup><TargetFramework>net8.0</TargetFramework><IsPackable>false</IsPackable></PropertyGroup>
  <ItemGroup>
    <PackageReference Include="Microsoft.NET.Test.Sdk" Version="17.9.0" />
${executor === 'nunit' ? '    <PackageReference Include="NUnit" Version="4.1.0" />\n    <PackageReference Include="NUnit3TestAdapter" Version="4.5.0" />'
  : '    <PackageReference Include="xunit" Version="2.7.0" />\n    <PackageReference Include="xunit.runner.visualstudio" Version="2.5.7" />'}
  </ItemGroup>
</Project>`,
  'Shop.cs': `using System.Net.Http;
using System.Threading.Tasks;
using ${using};
public class Shop {
  static async Task<int> Get(string url) { using var http = new HttpClient(); return (int)(await http.GetAsync(url)).StatusCode; }
  [${attribute}] public void Ok() { ${ok} }
  [${attribute}] public void Missing() { ${missing} }
}`,
}), labels });

const cases = {
  apiritif: { ...judged(load('apiritif', STEADY, requests(true)), '$MISSING'), labels: {
    $OK: { path: '/ok', bytes: [1100, 1200], timed: true },
    $MISSING: { path: '/missing', bytes: [100, 200], timed: true, fail: ['404', 'error', /^Request to \S+ didn't succeed \(404\)$/] },
    $WRONG: { path: '/wrong', bytes: [100, 200], timed: true, fail: ['200', 'assertion', /^Regex 'expected text' didn't find anything in text '/] } } },
  apiritifScript: { ...script('apiritif', { users: 2, iterations: 3 }, 'test_shop.py', `import os, time, unittest, apiritif
from apiritif import http
class Shop(unittest.TestCase):
    def test_shop(self):
        with apiritif.transaction('01 open'):
            http.get('$OK')
        with apiritif.transaction('02 think ' + os.environ.get('SHOP_TOKEN', '********')):
            time.sleep(0.5)  # keeps both users overlapping
        http.get('$MISSING').assert_ok()
`), labels: {
    $OK: { path: '/ok', n: 6, bytes: [1100, 1200], timed: true }, '02 think ********': { n: 6, bytes: [2, 2] },
    $MISSING: { path: '/missing', n: 6, bytes: [100, 200], timed: true, fail: ['404', 'error', /didn't succeed \(404\)$/] } } },
  jmeter: { ...judged(load('jmeter', STEADY, requests(true)), '$MISSING'), connects: true, labels: {
    'open shop': { path: '/ok', bytes: [1100, 1200], timed: true },
    $MISSING: { path: '/missing', bytes: [100, 200], timed: true, fail: ['404', 'error', /^Not Found$/] },
    $WRONG: { path: '/wrong', bytes: [100, 200], timed: true, fail: ['200', 'assertion', /^Test failed: text expected to contain \/expected text\/$/] } } },
  // k6 reports received bytes per second, not per request.
  k6: { ...judged(load('k6', STEADY, requests(false)), '$MISSING'), connects: true, labels: {
    'open shop': { path: '/ok', bytes: [300, 1200], timed: true },
    $MISSING: { path: '/missing', bytes: [100, 1200], timed: true, fail: ['404', 'error', /^Response code: 404$/] } } },
  // An iteration that throws is a failure in the script, not of the run.
  k6Throws: { ...script('k6', PAIR, 'script.js', `import http from 'k6/http';
export default function () {
  http.get('$OK');
  throw new Error('exploded');
}`), connects: true, labels: { $OK: { path: '/ok', bytes: [300, 1200], timed: true } } },
  // Without a single request there is nothing to judge.
  k6Broken: { ...script('k6', PAIR, 'script.js', `import { sleep } from 'k6';
export default function () { sleep(1); throw new Error('exploded'); }`), fails: /k6 script errors/, labels: {} },
  // A script that only records its own metrics is a complete run.
  k6NoRequest: { ...script('k6', PAIR, 'script.js', `import http from 'k6/http';
import { sleep } from 'k6';
import { Counter } from 'k6/metrics';
const orders = new Counter('orders');
export default function () { orders.add(1); sleep(1); if (__ENV.NEVER) http.get('$OK'); }`), empty: true, labels: {} },
  // Its log has no code for a passed request, so rc2?? cannot be judged. The code of a failed one is enough for rc404>0.
  gatling: { ...judged(load('gatling', STEADY, requests(true)), '$MISSING', ['rc2??>0', 'bytes>10', 'avg-lt>1ms']), labels: {
    'open shop': { path: '/ok' },
    $MISSING: { path: '/missing', fail: ['404', 'error', /^status\.find\.in\(\[200, 209\], 304\), found 404$/] },
    $WRONG: { path: '/wrong', fail: ['', 'assertion', /^substring\(expected text\)\.find\.exists, found nothing$/] } } },
  // Authored Scala is compiled offline, so it needs the repository that holds the Scala compiler.
  gatlingScript: { env: { MINIPERF_GATLING_MAVEN_REPOSITORY: process.env.MINIPERF_GATLING_SCALA_MAVEN_REPOSITORY }, ...script('gatling', PAIR, 'Smoke.scala', `import io.gatling.core.Predef._
import io.gatling.http.Predef._
class Smoke extends Simulation {
  val scn = scenario("s").forever(exec(http("open").get("$OK")).group("checkout") { exec(http("inner").get("$MISSING")) })
  setUp(scn.inject(atOnceUsers(2))).maxDuration(4)
}`), labels: { open: { path: '/ok' }, checkout: { path: '/missing', fail: ['404', 'error', /found 404$/] } },
    // A group cut off by the end of the run fails without a request of its own.
    also: /^group failed$/ },
  locust: { ...judged(load('locust', STEADY, requests(true)), '$MISSING_PATH', ['avg-lt>1ms']), labels: {
    'open shop': { path: '/ok', bytes: [1000, 1000] },
    $MISSING_PATH: { path: '/missing', bytes: [24, 24], fail: ['404', 'error', /^Not Found for url: \/\S+$/] },
    $WRONG_PATH: { path: '/wrong', bytes: [18, 18], fail: ['500', 'assertion', /^Assertion failed on body$/] } } },
  // tsung starts users at an arrival rate, so how many overlap varies.
  tsung: { ...judged(load('tsung', STEADY, requests(false)), '$MISSING_HOST', ['avg-lt>1ms']), arrivals: true, labels: {
    $OK_HOST: { path: '/ok', bytes: [1100, 1200] },
    $MISSING_HOST: { path: '/missing', bytes: [100, 200], fail: ['404', 'error', /^HTTP 404$/] } } },
  // A slow server that closes each connection, and users that the time limit cuts short, are both normal.
  tsungCut: { ...load('tsung', STEADY, requests(false)), closes: true, labels: {} },
  // Sessions that go on after the last arrival. Tsung 1.8 lost their last requests when it stopped at its time limit.
  tsungSlow: { ...load('tsung', { users: 3, seconds: 1 }, `    think-time: 2s\n${requests(false)}`), arrivals: true, labels: {
    $OK_HOST: { path: '/ok', bytes: [1100, 1200] },
    $MISSING_HOST: { path: '/missing', bytes: [100, 200], fail: ['404', 'error', /^HTTP 404$/] } } },
  // A request that never gets an answer is one failed request.
  tsungDropped: { ...load('tsung', STEADY, '    requests:\n      - url: $OK\n      - url: $DROP\n'), arrivals: true, labels: {
    $OK_HOST: { path: '/ok', bytes: [1100, 1200] },
    $DROP_HOST: { path: '/drop', fail: ['', 'error', /^The server closed the connection without a response$/] } } },
  // Tsung records nothing for a user that cannot connect, so the run itself must fail.
  tsungRefused: { ...load('tsung', { users: 3, seconds: 5 }, requests(false)), refuses: true, fails: /./, labels: {} },
  ab: { ...load('ab', { users: 2, iterations: 20 }, '    requests:\n      - url: $OK\n        label: open shop\n'), labels: { 'open shop': { path: '/ok', timed: true } } },
  abFailed: { ...load('ab', { users: 2, seconds: 3 }, '    requests:\n      - $MISSING\n'), labels: {
    $MISSING: { path: '/missing', timed: true, fail: ['', 'error', /^The tool reported a failed request without details$/] } } },
  siege: { ...load('siege', PAIR, '    requests:\n      - $OK\n      - $MISSING\n'), labels: {
    $OK: { path: '/ok', bytes: [1000, 1000] }, $MISSING: { path: '/missing', bytes: [24, 24], fail: ['404', 'error', /./] } } },
  molotov: { ...script('molotov', PAIR, 'smoke.py', `from molotov import scenario
@scenario(weight=50)
async def ok(session):
    async with session.get('$OK') as response:
        assert response.status == 200
@scenario(weight=50)
async def missing(session):
    async with session.get('$MISSING') as response:
        assert response.status == 200
`), labels: { ok: { path: '/ok' }, missing: { path: '/missing', fail: ['AssertionError', 'assertion', /^/] } } },
  // A command that is not a load tool: it sends no samples, but the run must start it and end well.
  external: { executor: 'external', served: '/ok', empty: true, labels: {}, files: { 'execution.yaml':
    'execution:\n  - executor: external\n    scenario: main\n    iterations: 1\n    cmdline: node -e "fetch(\'$OK\').then(r=>r.text())"\nscenarios:\n  main: {}\n' } },
  // Grinder needs its own Java 8 and home: the label is the name of the Test.
  grinder: { executor: 'grinder', users: 1, files: { 'execution.yaml':
    'execution:\n  - executor: grinder\n    concurrency: 1\n    iterations: 10\n    scenario: main\nscenarios:\n  main:\n    script: smoke.py\n', 'smoke.py': `from net.grinder.script import Test
from net.grinder.script.Grinder import grinder
from net.grinder.plugin.http import HTTPRequest
test = Test(1, "open shop")
request = test.wrap(HTTPRequest())
class TestRunner:
    def __call__(self):
        request.GET("$OK")
` }, labels: { 'open shop': { path: '/ok', timed: true, bytes: [1000, 1000] } } },
  // Vegeta reports each request on its own, without transactions, so the platform keeps them in the request tier. An unlabelled request carries its address.
  vegeta: { executor: 'vegeta', tier: 'request', users: 1, arrivals: true, files: { 'execution.yaml':
    'execution:\n  - executor: vegeta\n    throughput: 5\n    hold-for: 4s\n    scenario: main\nscenarios:\n  main:\n    requests:\n      - url: $OK\n        label: open shop\n      - $MISSING\n' }, labels: {
    'open shop': { path: '/ok' }, $MISSING: { path: '/missing', fail: ['404', 'error', /./] } } },
  // The project's own WebdriverIO config. The config names Chrome and its driver, so nothing comes from the network.
  wdio: { executor: 'wdio', users: 1, files: { 'execution.yaml': 'execution:\n  - executor: wdio\n    iterations: 1\n    scenario: main\nscenarios:\n  main:\n    script: wdio.conf.mjs\n', 'wdio.conf.mjs': `export const config = {
  runner: 'local', specs: ['./smoke.mjs'], maxInstances: 1, framework: 'mocha', logLevel: 'error',
  capabilities: [{ browserName: 'chrome', 'wdio:chromedriverOptions': { binary: process.env.MINIPERF_TEST_CHROMEDRIVER },
    'goog:chromeOptions': { binary: process.env.MINIPERF_TEST_CHROME, args: ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage'] } }],
  reporters: [['junit', { outputDir: process.env.MINIPERF_REPORT_DIR ?? '.', outputFileFormat: () => 'wdio.xml' }]],
};
`, 'smoke.mjs': `describe('shop', () => {
  it('open page', async () => { await browser.url('$PAGE'); await expect(browser).toHaveTitle('Shop'); });
});
` }, labels: { 'shop::open page': { path: '/page' } } },
  junit: { ...script('junit', ONCE, 'SmokeTest.java', java('import org.junit.Test; import static org.junit.Assert.assertTrue;', 'assertTrue("wanted 200", get("$MISSING") == 200);')),
    labels: tests(['', 'assertion', /AssertionError: wanted 200\s+at /], ['', 'assertion', /IllegalStateException: exploded\s+at /]) },
  testng: { ...script('testng', ONCE, 'SmokeTest.java', java('import org.testng.annotations.Test; import static org.testng.Assert.assertTrue;', 'assertTrue(get("$MISSING") == 200, "wanted 200");')),
    labels: tests(['400', 'error', /^AssertionError: wanted 200/], ['400', 'error', /^IllegalStateException: exploded$/]) },
  mocha: { ...script('mocha', ONCE, 'smoke.js', `const assert = require('assert');
describe('shop', () => {
  it('ok', async () => assert.equal((await fetch('$OK')).status, 200));
  it('missing', async () => assert.equal((await fetch('$MISSING')).status, 200));
  it('broken', () => { throw new TypeError('exploded'); });
});`), labels: tests(['400', 'error', /404/], ['400', 'error', /exploded/]) },
  robot: { ...script('robot', { users: 2, iterations: 4 }, 'smoke.robot', `*** Test Cases ***
ok
    Log    fine
missing
    Should Be Equal    404    200
`), labels: { ok: { n: 4, step: /^Log$/ }, missing: { n: 4, step: /^Should Be Equal$/, fail: ['400', 'error', /404 != 200/] } } },
  pytest: { ...script('pytest', ONCE, 'test_smoke.py', `import urllib.request
def test_ok(): assert urllib.request.urlopen('$OK').status == 200
def test_wrong(): assert 1 == 2
def test_broken(): raise ValueError('exploded')
`), labels: { test_ok: { n: 1 }, test_wrong: { n: 1, fail: ['400', 'error', /assert 1 == 2/] }, test_broken: { n: 1, fail: ['400', 'error', /exploded/] } } },
  newman: { ...script('newman', ONCE, 'collection.json', JSON.stringify({ info: { name: 'shop', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
    item: ['ok', 'missing'].map((name) => ({ name, request: { method: 'GET', url: '$' + name.toUpperCase() },
      event: [{ listen: 'test', script: { type: 'text/javascript', exec: ["pm.test('status is 200', function () { pm.response.to.have.status(200); });"] } }] })) })),
    labels: { ok: { path: '/ok', bytes: [1000, 1000] }, missing: { path: '/missing', bytes: [24, 24], fail: ['404', 'error', /^expected response to have status code 200 but got 404$/] } } },
  nunit: dotnet('nunit', 'Test', 'NUnit.Framework', 'Assert.That(Get("$OK").Result, Is.EqualTo(200));', 'Assert.That(Get("$MISSING").Result, Is.EqualTo(200));',
    { 'Shop::Ok': { n: 1 }, 'Shop::Missing': { n: 1, fail: ['400', 'error', /Expected: 200\s+But was:\s+404/] } }),
  xunit: dotnet('xunit', 'Fact', 'Xunit', 'Assert.Equal(200, Get("$OK").Result);', 'Assert.Equal(200, Get("$MISSING").Result);',
    { 'Shop::Shop.Ok': { n: 1 }, 'Shop::Shop.Missing': { n: 1, fail: ['400', 'error', /Values differ\s+Expected: 200\s+Actual:\s+404/] } }),
  // The step and request rows of a Selenium run come from the browser recording of the host platform. The engine alone saves the transactions.
  selenium: { ...load('selenium', { users: 1, iterations: 2 }, `    browser: Chrome
    requests:
      - label: open shop
        actions:
          - go($PAGE)
      - label: wrong title
        actions:
          - assertTitle(Nope)
`), labels: { 'open shop': { n: 2, path: '/page' }, 'wrong title': { n: 2, fail: ['', 'assertion', /^AssertionError: .* != 'Nope'/] } } },
  seleniumScript: { ...script('selenium', PAIR, 'test_ui.py', `import unittest, apiritif
from selenium import webdriver
class Ui(unittest.TestCase):
    def setUp(self):
        options = webdriver.ChromeOptions()
        for flag in ('--headless=new', '--no-sandbox', '--disable-dev-shm-usage'): options.add_argument(flag)
        self.driver = webdriver.Chrome(options=options)
    def tearDown(self): self.driver.quit()
    def test_page(self):
        with apiritif.transaction('open page'):
            self.driver.get('$PAGE')
        with apiritif.transaction('check title'):
            self.assertEqual(self.driver.title, 'Nope')
`), labels: { 'open page': { path: '/page', bytes: [2, 2] }, 'check title': { path: '/page', bytes: [2, 2], instant: true, fail: ['', 'assertion', /^AssertionError: '.*' != 'Nope'/] } } },
  // The navigation steps and the browser requests of a Playwright run come from the browser recording of the host platform. The engine alone saves the transactions.
  playwright: { ...script('playwright', { users: 2, iterations: 2 }, 'shop.spec.ts', `import { test, expect } from '@playwright/test';
test('open page', async ({ page }) => { const response = await page.goto('$PAGE'); expect(response!.status()).toBe(200); });
test('missing page', async ({ page }) => { const response = await page.goto('$MISSING'); expect(response!.status()).toBe(200); });
`), labels: { 'open page': { path: '/page', bytes: [150, 300], timed: true }, 'missing page': { path: '/missing', bytes: [100, 300], timed: true, fail: ['404', 'assertion', /^Error: expect\(received\)\.toBe/] } } },
};

// ── Secret cases ─────────────────────────────────────────────────────────────
// The secret is only in the environment (SHOP_TOKEN), never in a file that the test writes, so any copy of it in the
// results came from the run. SHOP_PAGE is a plain setting: it is not named in MINIPERF_REDACT_ENV and must stay readable.
const secret = (executor, settings, file, text, extra = {}) => ({ ...script(executor, settings, file, text), secrets: true, ...extra });
Object.assign(cases, {
  // Label (a transaction named after the secret), error text (Apiritif names the URL of a refused request) and
  // URL forms (path with quote(safe=''), query with quote_plus, path with quote()). The Python process writes the rows first.
  secretApiritif: secret('apiritif', { users: 1, iterations: 1 }, 'test_secret.py', `import os, time, unittest, apiritif
from urllib.parse import quote, quote_plus
from apiritif import http
token = os.environ['SHOP_TOKEN']
class Shop(unittest.TestCase):
    def test_shop(self):
        with apiritif.transaction('02 think ' + token):
            time.sleep(0.2)
        http.get('$BASE/secret/' + quote(token, safe='') + '?t=' + quote_plus(token)).assert_ok()
`, { python: true }),
  secretPytest: secret('pytest', ONCE, 'test_secret.py', `import os
from urllib.parse import quote_plus
def test_value(): assert os.environ['SHOP_TOKEN'] == 'nope'
def test_form(): raise ValueError('bad ' + quote_plus(os.environ['SHOP_TOKEN']))
`),
  secretMocha: secret('mocha', ONCE, 'secret.js', `const assert = require('assert');
describe('secret', () => {
  it('value', () => assert.equal(process.env.SHOP_TOKEN, 'nope'));
  it('form', () => { throw new Error('bad ' + encodeURIComponent(process.env.SHOP_TOKEN)); });
});`),
  secretK6: secret('k6', PAIR, 'script.js', `import http from 'k6/http';
export default function () {
  const t = __ENV.SHOP_TOKEN;
  http.get('$BASE/secret/' + encodeURIComponent(t), { tags: { name: 'open ' + t } });
  http.get('$BASE/secret/' + encodeURIComponent(t) + '?t=' + encodeURIComponent(t));
}`),
  secretSelenium: secret('selenium', ONCE, 'test_secret.py', `import os, unittest, apiritif
from urllib.parse import quote_plus
from selenium import webdriver
class Ui(unittest.TestCase):
    def setUp(self):
        options = webdriver.ChromeOptions()
        for flag in ('--headless=new', '--no-sandbox', '--disable-dev-shm-usage'): options.add_argument(flag)
        self.driver = webdriver.Chrome(options=options)
    def tearDown(self): self.driver.quit()
    def test_page(self):
        token = os.environ['SHOP_TOKEN']
        with apiritif.transaction('open ' + token):
            self.driver.get('$PAGE')
        with apiritif.transaction('check ' + quote_plus(token)):
            self.assertEqual(self.driver.title, token)
`, { browser: true, python: true }),
});

// These tools read their own plan or address file and keep raw logs, so a secret in an address reaches files that no reader writes.
for (const executor of ['siege', 'tsung', 'ab', 'vegeta', 'jmeter', 'locust'])
  {
  const made = load(executor, PAIR, `    requests:\n      - url: $BASE/secret/${encodeURIComponent(SECRET)}\n`);
  if (executor === 'vegeta') made.files['execution.yaml'] = made.files['execution.yaml'].replace('concurrency: 2', 'throughput: 5');
  cases['secretUrl-' + executor] = { ...made, secrets: true };
}


// The Selenium runner takes the Chrome and the driver of this machine, headless and without a sandbox (CI containers refuse it).
const seleniumModule = 'modules:\n  selenium:\n    headless: true\n    noSandbox: true\n' +
  [['chromeBinary', process.env.MINIPERF_TEST_CHROME], ['driverPath', process.env.MINIPERF_TEST_CHROMEDRIVER]]
    .map(([key, value]) => (value ? `    ${key}: ${JSON.stringify(value)}\n` : '')).join('');
if (process.env.MINIPERF_TEST_PLAYWRIGHT) cases.playwright.files['execution.yaml'] = `modules:\n  playwright:\n    command: ${JSON.stringify(process.env.MINIPERF_TEST_PLAYWRIGHT)}\n` + cases.playwright.files['execution.yaml'];
if (process.env.MINIPERF_TEST_WDIO) cases.wdio.files['execution.yaml'] = `modules:\n  wdio:\n    command: ${JSON.stringify(process.env.MINIPERF_TEST_WDIO)}\n` + cases.wdio.files['execution.yaml'];
for (const name of ['selenium', 'seleniumScript', 'secretSelenium']) cases[name].files['execution.yaml'] = seleniumModule + cases[name].files['execution.yaml'];

export { cases, STEADY, PAIR, ONCE };
