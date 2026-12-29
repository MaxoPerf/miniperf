// One small real test per executor. `origin` is a local server that answers /ok and /page.
// A sample returns the files of the project and the name of the file to run. Nothing here installs anything:
// the executor has to bring its own runtime, packages, browser and driver.
const json = value => JSON.stringify(value, null, 1);
const base = {settings: {'artifacts-dir': 'artifacts', 'check-interval': '100ms'}, reporting: [{module: 'final-stats'},
  {module: 'passfail', criteria: [{subject: 'fail', condition: '>', threshold: 0, stop: false}]}]};
const plan = (execution, scenario, modules) => ({...base, ...(modules && {modules}), execution: [execution], scenarios: {s: scenario}});

/** Generated requests for the executors that take a list. */
const requests = (executor, load) => ({origin}) => ({run: 'run.yml', files: {'run.yml': json(plan({executor, scenario: 's', ...load}, {requests: [`${origin}/ok`]}))}});
/** An authored script that sends one request. */
const script = (executor, file, source, load = {iterations: 1}, modules) => ({origin}) =>
  ({run: 'run.yml', files: {[file]: source(origin), 'run.yml': json(plan({executor, scenario: 's', concurrency: 1, ...load}, {script: file}, modules))}});

const wdioOptions = (browser, root) => browser === 'firefox' ? {'moz:firefoxOptions': {args: ['-headless']}}
  : {[browser === 'edge' ? 'ms:edgeOptions' : 'goog:chromeOptions']: {args: ['--headless=new', '--disable-gpu', ...(root ? ['--no-sandbox'] : [])]}};
const browserName = {chrome: 'Chrome', firefox: 'Firefox', edge: 'MicrosoftEdge'};
const wdioName = {chrome: 'chrome', firefox: 'firefox', edge: 'MicrosoftEdge'};

const k6Browser = ({origin, root}) => ({run: 'run.yml', env: {MINIPERF_ALLOW_K6_BROWSER: '1', ...(root && {K6_BROWSER_ARGS: 'no-sandbox'})}, files: {
  'browser.js': `import { browser } from 'k6/browser';
export const options = {scenarios: {ui: {executor: 'shared-iterations', options: {browser: {type: 'chromium'}}}}};
export default async function () {
  const page = await browser.newPage();
  try { await page.goto('${origin}/page'); } finally { await page.close(); }
}
`, 'run.yml': json(plan({executor: 'k6', scenario: 's'}, {script: 'browser.js'}))}});
const k6Plain = requests('k6', {concurrency: 1, iterations: 3});

export const samples = {
  k6: args => args.browser ? k6Browser(args) : k6Plain(args),
  jmeter: requests('jmeter', {concurrency: 1, iterations: 3}),
  gatling: requests('gatling', {concurrency: 1, iterations: 3}),
  vegeta: requests('vegeta', {throughput: 2, 'hold-for': '2s'}),
  ab: requests('ab', {concurrency: 1, iterations: 3}),
  siege: requests('siege', {concurrency: 1, iterations: 3}),
  tsung: requests('tsung', {'hold-for': '3s'}),
  locust: requests('locust', {concurrency: 1, 'hold-for': '3s'}),
  apiritif: requests('apiritif', {concurrency: 1, iterations: 3}),
  molotov: script('molotov', 'scenario.py', origin => `from molotov import scenario
@scenario()
async def work(session):
    async with session.get("${origin}/ok") as response:
        assert response.status == 200
`),
  grinder: script('grinder', 'fixture.py', origin => `from net.grinder.script import Test
from java.net import URL
def good():
    return URL("${origin}/ok").openConnection().getResponseCode()
a = Test(1, "ok").wrap(good)
class TestRunner:
    def __call__(self):
        a()
`),
  pytest: script('pytest', 'test_case.py', origin => `from urllib.request import urlopen
def test_request():
    assert urlopen('${origin}/ok').read() == b'ok'
`),
  mocha: script('mocha', 'case.cjs', origin => `it('sends a request', async () => {
  const r = await fetch('${origin}/ok');
  require('node:assert/strict').equal(await r.text(), 'ok');
});
`),
  newman: ({origin}) => ({run: 'run.yml', files: {
    'collection.json': json({info: {name: 'matrix', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json'},
      item: [{name: 'GET ok', request: {method: 'GET', url: origin + '/ok'}}]}),
    'run.yml': json(plan({executor: 'newman', scenario: 's', iterations: 1}, {script: 'collection.json'}))}}),
  robot: script('robot', 'suite.robot', origin => `*** Settings ***
Library    OperatingSystem
*** Test Cases ***
Check the marker
    \${seen}=    Get File    marker.txt
    Should Be Equal    \${seen}    verified
`),
  // Browsers: a generated test that opens the page and reads a text from it.
  // A machine without a screen needs headless. Chrome refuses to start as root without --no-sandbox; a user who is root sets noSandbox.
  // Generated Selenium tests exist for Chrome and Firefox. Edge needs a test of the user's, which names Edge for the executor to find.
  selenium: ({origin, browser, root}) => browser === 'edge'
    ? {run: 'run.yml', files: {'test_edge.py': `from selenium import webdriver
from selenium.webdriver.common.by import By
def test_page():
    options = webdriver.EdgeOptions()
    options.add_argument('--headless=new')${root ? "\n    options.add_argument('--no-sandbox')" : ''}
    driver = webdriver.Edge(options=options)
    try:
        driver.get('${origin}/page')
        assert driver.find_element(By.ID, 'status').text == 'Loaded'
    finally:
        driver.quit()
`, 'run.yml': json(plan({executor: 'selenium', scenario: 's', iterations: 1}, {script: 'test_edge.py'}))}}
    : {run: 'run.yml', files: {'run.yml': json(plan({executor: 'selenium', scenario: 's', iterations: 1},
      {browser: browserName[browser], requests: [{label: 'Page', url: `${origin}/page`, actions: [{type: 'assertText', locators: [{id: 'status'}], param: 'Loaded'}]}]},
      {selenium: {headless: true, ...(root && {noSandbox: true})}}))}},
  // The project has its own Playwright or WebdriverIO packages (`npm`, and their programs on `path`, as with `npm run`); the browsers and drivers are the executor's job.
  playwright: ({origin, browser}) => ({run: 'run.yml', path: ['node_modules/.bin'], npm: ['@playwright/test@1.63.0'], files: {
    'page.spec.cjs': `const {test, expect} = require('@playwright/test');
test('page loads', async ({page}) => {
  await page.goto('${origin}/page');
  await expect(page.locator('#status')).toHaveText('Loaded');
});
`,
    'playwright.config.cjs': `module.exports = {projects: [{name: '${browser}', use: ${{chrome: "{browserName: 'chromium'}", firefox: "{browserName: 'firefox'}", edge: "{browserName: 'chromium', channel: 'msedge'}"}[browser]}}]};\n`,
    'run.yml': json(plan({executor: 'playwright', scenario: 's', concurrency: 1}, {script: 'page.spec.cjs'}))}}),
  wdio: ({origin, browser, root}) => ({run: 'run.yml', path: ['node_modules/.bin'], npm: ['@wdio/cli', '@wdio/local-runner', '@wdio/mocha-framework', '@wdio/junit-reporter'].map(name => name + '@10.2.0'), files: {
    'case.cjs': `describe('page', () => { it('loads', async () => { await browser.url('${origin}/page'); await expect($('#status')).toHaveText('Loaded'); }); });\n`,
    'wdio.conf.mjs': `export const config = {runner: 'local', specs: ['./case.cjs'], maxInstances: 1, framework: 'mocha', mochaOpts: {timeout: 60000}, logLevel: 'error',
  reporters: [['junit', {outputDir: process.env.MINIPERF_REPORT_DIR, outputFileFormat: () => 'cases.xml'}]],
  capabilities: [{browserName: '${wdioName[browser]}', ${JSON.stringify(wdioOptions(browser, root)).slice(1, -1)}}]};\n`,
    'run.yml': json(plan({executor: 'wdio', scenario: 's', concurrency: 1}, {script: 'wdio.conf.mjs'}))}}),
};
// Java: a source file. The user has no JDK and no JUnit or TestNG jar.
samples.junit = () => ({run: 'run.yml', files: {
  'src/MatrixTest.java': 'import org.junit.jupiter.api.Test;\npublic class MatrixTest { @Test void adds() { org.junit.jupiter.api.Assertions.assertEquals(4, 2 + 2); } }\n',
  'run.yml': json(plan({executor: 'junit', scenario: 's', iterations: 1}, {script: 'src'}))}});
samples.testng = () => ({run: 'run.yml', files: {
  'src/demo/MatrixTest.java': 'package demo;\nimport org.testng.Assert;\nimport org.testng.annotations.Test;\npublic class MatrixTest { @Test public void adds() { Assert.assertEquals(2 + 2, 4); } }\n',
  'run.yml': json(plan({executor: 'testng', scenario: 's', iterations: 1}, {script: 'src'}, {testng: {testClass: 'demo.MatrixTest'}}))}});

// .NET: the project is built with the SDK that MiniPerf installs, then the assembly is the script.
for (const framework of ['nunit', 'xunit']) samples[framework] = () => ({run: 'run.yml', dotnet: framework, files: {
  'Fixture.cs': framework === 'nunit'
    ? 'using NUnit.Framework;\npublic class Fixture { [Test] public void Adds() { Assert.That(2 + 2, Is.EqualTo(4)); } }\n'
    : 'using Xunit;\npublic class Fixture { [Fact] public void Adds() { Assert.Equal(4, 2 + 2); } }\n',
  'run.yml': json(plan({executor: framework, scenario: 's', iterations: 1}, {script: 'bin/Debug/net8.0/Fixture.dll'}))}});

export const projectFiles = {robot: {'marker.txt': 'verified'}};
