// tier: e2e
// Lifecycle parity: every fixture runs once with its own runner and once through MiniPerf; hook
// executions and saved case counts must match. Concurrency cases need both cases in flight at once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { importNewman } from '../dist/executors/import-newman.js';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const env = process.env, cli = resolve('dist/cli.js');
const gate = (...names) => ({ timeout: 240000, skip: !names.every(n => env[n]) && `Set ${names.join(', ')}` });

const run = (command, args, cwd, extra = {}) => new Promise(done =>
  execFile(command, args, { cwd, env: { ...env, ...extra }, timeout: 150000, maxBuffer: 16 * 1024 * 1024 },
    (error, stdout, stderr) => done({ code: error?.code ?? 0, output: stdout + stderr })));

async function workdir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'lifecycle-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** Runs MiniPerf on `script` and returns transaction counts per label. */
async function miniperf(dir, executor, script, command, { load = {}, scenario = {}, executions, settings = {}, extraEnv } = {}) {
  const out = join(dir, 'out');
  const config = {
    settings: { artifactsDir: out }, modules: { [executor]: { command, ...settings } },
    execution: executions ?? [{ executor, scenario: 's', ...load }], scenarios: { s: { script, ...scenario } },
  };
  await writeFile(join(dir, 'miniperf.json'), JSON.stringify(config));
  const result = await run(process.execPath, [cli, '-n', 'miniperf.json'], dir, extraEnv);
  const source = await readFile(join(out, 'maxoperf-kpis.ldjson'), 'utf8').catch(() => assert.fail(result.output));
  assert.ok(source.trim(), result.output);
  const labels = {};
  for (const row of source.split('\n').filter(Boolean).map(JSON.parse)) {
    if (row.outcome !== 'all' || row.label === 'COMBINED' || row.sample_kind !== 'transaction') continue;
    const at = labels[row.label] ??= [0, 0];
    at[0] += row.succ; at[1] += row.fail;
  }
  const totals = Object.values(labels).reduce((a, [s, f]) => ({ succ: a.succ + s, fail: a.fail + f }), { succ: 0, fail: 0 });
  return { ...totals, labels, exit: result.code, output: result.output };
}

/** Counts and then clears the hook witness file. */
async function hooks(dir) {
  const file = join(dir, 'hooks.log'), counts = {};
  for (const line of (await readFile(file, 'utf8').catch(() => '')).split(/\s+/).filter(Boolean)) counts[line] = (counts[line] ?? 0) + 1;
  await rm(file, { force: true });
  return counts;
}

/** `/meet` answers `together` only when two requests are waiting at the same time. */
async function meetingServer(t) {
  const hits = [];
  let waiting;
  const server = createServer((req, res) => {
    hits.push(req.url);
    res.setHeader('connection', 'close');
    if (!req.url.startsWith('/meet')) return res.end('ok');
    if (waiting) { clearTimeout(waiting.timer); waiting.res.end('together'); waiting = undefined; return res.end('together'); }
    waiting = { res, timer: setTimeout(() => { waiting = undefined; res.end('alone'); }, 20000) };
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(done => { server.closeAllConnections(); server.close(done); }));
  return { origin: `http://127.0.0.1:${server.address().port}`, hits };
}

// feature: workloadKeys/robot
test('Robot suite and case hooks, skip and attribution equal a native run', gate('MINIPERF_TEST_ROBOT'), async t => {
  const dir = await workdir(t), robot = env.MINIPERF_TEST_ROBOT;
  await writeFile(join(dir, 'suite.robot'), `*** Settings ***
Library    OperatingSystem
Suite Setup    Log Hook    suite_setup
Suite Teardown    Log Hook    suite_teardown
Test Setup    Log Hook    case_setup
Test Teardown    Log Hook    case_teardown
*** Test Cases ***
Passes
    No Operation
Differs
    Fail    differs
Off
    Skip    off
*** Keywords ***
Log Hook
    [Arguments]    \${name}
    Append To File    ${join(dir, 'hooks.log')}    \${name}\\n
`);
  const native = await run(robot, ['--outputdir', 'native', 'suite.robot'], dir);
  assert.match(native.output, /3 tests, 1 passed, 1 failed, 1 skipped/);
  const nativeHooks = await hooks(dir);
  const saved = await miniperf(dir, 'robot', 'suite.robot', robot);
  assert.deepEqual(await hooks(dir), nativeHooks, saved.output);
  assert.equal(nativeHooks.suite_setup, 1);
  assert.equal(nativeHooks.suite_teardown, 1);
  assert.deepEqual([saved.succ, saved.fail], [1, 1], saved.output);
  assert.deepEqual(Object.keys(saved.labels).map(x => x.split(/::|\./).at(-1)).sort(), ['Differs', 'Passes']);
});

test('Robot parallel executions are in flight together', gate('MINIPERF_TEST_ROBOT'), async t => {
  const dir = await workdir(t), peer = await meetingServer(t);
  await writeFile(join(dir, 'Meet.py'), `from urllib.request import urlopen
def meet(url):
    assert urlopen(url, timeout=40).read() == b'together'
`);
  await writeFile(join(dir, 'suite.robot'), `*** Settings ***
Library    Meet.py
*** Test Cases ***
Together
    Meet    ${peer.origin}/meet
`);
  // As in the reference, `concurrency` does not add Robot users; parallel executions do.
  const execution = { executor: 'robot', scenario: 's' };
  const saved = await miniperf(dir, 'robot', 'suite.robot', env.MINIPERF_TEST_ROBOT, { executions: [execution, execution] });
  assert.deepEqual([saved.succ, saved.fail], [2, 0], saved.output);
});

// feature: workloadKeys/newman
test('Newman collection hooks, skip and attribution equal a native run', gate('MINIPERF_TEST_NEWMAN'), async t => {
  const dir = await workdir(t), peer = await meetingServer(t), newman = env.MINIPERF_TEST_NEWMAN;
  const script = (listen, ...exec) => ({ listen, script: { type: 'text/javascript', exec } });
  const item = (name, code) => ({ name, request: { method: 'GET', url: `${peer.origin}/${name}` }, event: [script('test', code)] });
  await writeFile(join(dir, 'collection.json'), JSON.stringify({
    info: { name: 'lifecycle', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
    event: [script('prerequest', `pm.sendRequest('${peer.origin}/setup');`), script('test', `pm.sendRequest('${peer.origin}/teardown');`)],
    item: [item('passes', "pm.test('passes', () => pm.response.to.have.status(200));"),
      item('differs', "pm.test('differs', () => pm.response.to.have.status(201));"),
      item('off', "pm.test.skip('off', () => {});")],
  }));
  const native = await run(newman, ['run', 'collection.json', '--reporters', 'json', '--reporter-json-export', 'native.json'], dir);
  const { run: report } = JSON.parse(await readFile(join(dir, 'native.json'), 'utf8').catch(() => assert.fail(native.output)));
  assert.deepEqual([report.stats.assertions.total, report.stats.assertions.failed], [3, 1]);
  // The stock report holds one row per request, scripts included; importing it must not triple the items.
  assert.ok(report.executions.length > 3);
  const imported = [...importNewman(await readFile(join(dir, 'native.json')), 'api')];
  assert.equal(imported.filter(event => event.kind === 'observation').length, 3);
  const nativeHits = [...peer.hits].sort();
  peer.hits.length = 0;
  const saved = await miniperf(dir, 'newman', 'collection.json', newman);
  assert.deepEqual([...peer.hits].sort(), nativeHits, saved.output);
  assert.equal(nativeHits.filter(x => x === '/setup').length, 3);
  assert.equal(nativeHits.filter(x => x === '/teardown').length, 3);
  assert.deepEqual([saved.succ, saved.fail], [2, 1], saved.output);
  // A skipped assertion leaves a passed request sample, as in the reference reporter.
  assert.deepEqual(saved.labels, { passes: [1, 0], differs: [0, 1], off: [1, 0] });
});

test('Newman parallel executions are in flight together', gate('MINIPERF_TEST_NEWMAN'), async t => {
  const dir = await workdir(t), peer = await meetingServer(t);
  await writeFile(join(dir, 'collection.json'), JSON.stringify({
    info: { name: 'parallel', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
    item: [{ name: 'meet', request: { method: 'GET', url: `${peer.origin}/meet` },
      event: [{ listen: 'test', script: { type: 'text/javascript', exec: ["pm.test('meet', () => pm.expect(pm.response.text()).to.eql('together'));"] } }] }],
  }));
  const execution = { executor: 'newman', scenario: 's' };
  const saved = await miniperf(dir, 'newman', 'collection.json', env.MINIPERF_TEST_NEWMAN, { executions: [execution, execution] });
  assert.deepEqual([saved.succ, saved.fail], [2, 0], saved.output);
});

// `dotnet test` needs the test SDK and an adapter, which the scheduled-load fixtures leave out.
const dotnetPackages = {
  nunit: [['NUnit', '4.1.0'], ['NUnit3TestAdapter', '4.5.0']],
  xunit: [['xunit', '2.7.0'], ['xunit.runner.visualstudio', '2.5.7']],
};
async function dotnetProject(dir, framework, source) {
  const references = [...dotnetPackages[framework], ['Microsoft.NET.Test.Sdk', '17.9.0']]
    .map(([name, version]) => `<PackageReference Include="${name}" Version="${version}" />`).join('');
  await writeFile(join(dir, 'Fixture.csproj'), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework><CopyLocalLockFileAssemblies>true</CopyLocalLockFileAssemblies></PropertyGroup><ItemGroup>${references}</ItemGroup></Project>`);
  await writeFile(join(dir, 'Fixture.cs'), source);
  const built = await run(env.MINIPERF_TEST_DOTNET, ['build', 'Fixture.csproj', '--disable-build-servers', '-p:NuGetAudit=false'], dir);
  assert.equal(built.code, 0, built.output);
  return 'bin/Debug/net8.0/Fixture.dll';
}
const dotnetHook = dir => `static void Log(string x) { System.IO.File.AppendAllText(${JSON.stringify(join(dir, 'hooks.log'))}, x + "\\n"); }`;
async function dotnetBoth(dir, framework, dll) {
  const native = await run(env.MINIPERF_TEST_DOTNET, ['test', 'Fixture.csproj', '--no-build', '--logger', 'trx;LogFileName=native.trx', '--results-directory', join(dir, 'native')], dir);
  const trx = await readFile(join(dir, 'native', 'native.trx'), 'utf8').catch(() => assert.fail(native.output));
  const counter = name => Number(new RegExp(`<Counters [^>]*\\b${name}="(\\d+)"`).exec(trx)[1]);
  const nativeHooks = await hooks(dir);
  const saved = await miniperf(dir, framework, dll, env.MINIPERF_TEST_DOTNET);
  assert.deepEqual(await hooks(dir), nativeHooks, saved.output);
  assert.deepEqual([saved.succ, saved.fail], [counter('passed'), counter('failed')], saved.output);
  return { nativeHooks, saved };
}

// feature: workloadKeys/nunit
test('NUnit fixture hooks, skip, retry and attribution equal a native run', gate('MINIPERF_TEST_DOTNET'), async t => {
  const dir = await workdir(t);
  const dll = await dotnetProject(dir, 'nunit', `using NUnit.Framework;
public class Fixture {
  ${dotnetHook(dir)}
  static int attempts;
  [OneTimeSetUp] public void SuiteSetup() { Log("suite_setup"); }
  [OneTimeTearDown] public void SuiteTeardown() { Log("suite_teardown"); }
  [SetUp] public void CaseSetup() { Log("case_setup"); }
  [TearDown] public void CaseTeardown() { Log("case_teardown"); }
  [Test] public void Passes() {}
  [Test] public void Differs() { Assert.That(1, Is.EqualTo(2)); }
  [Test, Ignore("off")] public void Off() {}
  [Test, Retry(2)] public void Flaky() { Log("attempt"); Assert.That(System.Threading.Interlocked.Increment(ref attempts) % 2, Is.EqualTo(0)); }
}`);
  const { nativeHooks, saved } = await dotnetBoth(dir, 'nunit', dll);
  assert.deepEqual([nativeHooks.suite_setup, nativeHooks.suite_teardown, nativeHooks.attempt], [1, 1, 2]);
  assert.deepEqual([saved.succ, saved.fail], [2, 1]);
  assert.deepEqual(Object.keys(saved.labels).map(x => x.split(/::|\./).at(-1)).sort(), ['Differs', 'Flaky', 'Passes']);
});

// feature: workloadKeys/xunit
test('xUnit class and case hooks, skip and attribution equal a native run', gate('MINIPERF_TEST_DOTNET'), async t => {
  const dir = await workdir(t);
  const dll = await dotnetProject(dir, 'xunit', `using System; using Xunit;
public class Shared : IDisposable {
  public static void Log(string x) { System.IO.File.AppendAllText(${JSON.stringify(join(dir, 'hooks.log'))}, x + "\\n"); }
  public Shared() { Log("suite_setup"); }
  public void Dispose() { Log("suite_teardown"); }
}
public class Fixture : IClassFixture<Shared>, IDisposable {
  public Fixture() { Shared.Log("case_setup"); }
  public void Dispose() { Shared.Log("case_teardown"); }
  [Fact] public void Passes() {}
  [Fact] public void Differs() { Assert.Equal(2, 1); }
  [Fact(Skip = "off")] public void Off() {}
}`);
  const { nativeHooks, saved } = await dotnetBoth(dir, 'xunit', dll);
  assert.deepEqual(nativeHooks, { suite_setup: 1, suite_teardown: 1, case_setup: 2, case_teardown: 2 });
  assert.deepEqual([saved.succ, saved.fail], [1, 1]);
  assert.deepEqual(Object.keys(saved.labels).map(x => x.split(/::|\./).at(-1)).sort(), ['Differs', 'Passes']);
});

test('Apiritif module and case hooks, skip and attribution equal a native run', gate('MINIPERF_TEST_APIRITIF_PYTEST'), async t => {
  const dir = await workdir(t), pytest = env.MINIPERF_TEST_APIRITIF_PYTEST;
  await writeFile(join(dir, 'test_cases.py'), `import unittest, apiritif
def log(x): open(${JSON.stringify(join(dir, 'hooks.log'))}, 'a').write(x + '\\n')
def setUpModule(): log('suite_setup')
def tearDownModule(): log('suite_teardown')
class Cases(unittest.TestCase):
    def setUp(self): log('case_setup')
    def tearDown(self): log('case_teardown')
    def test_passes(self):
        with apiritif.transaction('passes'): pass
    def test_differs(self):
        with apiritif.transaction('differs'): self.fail('differs')
    @unittest.skip('off')
    def test_off(self): pass
`);
  const native = await run(pytest, ['-q', 'test_cases.py'], dir);
  assert.match(native.output, /1 failed, 1 passed, 1 skipped/);
  const nativeHooks = await hooks(dir);
  const saved = await miniperf(dir, 'apiritif', 'test_cases.py', pytest);
  assert.deepEqual(await hooks(dir), nativeHooks, saved.output);
  assert.deepEqual(nativeHooks, { suite_setup: 1, suite_teardown: 1, case_setup: 2, case_teardown: 2 });
  assert.deepEqual([saved.succ, saved.fail], [1, 1], saved.output);
  assert.equal(Object.keys(saved.labels).length, 2);
});

async function wdioProject(t, dir, specs, extra = '') {
  await symlink(env.MINIPERF_TEST_WDIO_NODE_MODULES, join(dir, 'node_modules'), 'dir');
  const probe = createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening');
  const port = probe.address().port; await new Promise(done => probe.close(done));
  const driver = spawn(env.MINIPERF_TEST_CHROMEDRIVER, ['--port=' + port], { stdio: 'ignore' });
  const closed = once(driver, 'exit');
  t.after(async () => { if (driver.exitCode === null && driver.signalCode === null) driver.kill(); await closed; });
  for (let i = 0; i < 200; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/status`)).ok) break; } catch {}
    await new Promise(done => setTimeout(done, 50));
  }
  for (const [name, source] of Object.entries(specs)) await writeFile(join(dir, name), source);
  await writeFile(join(dir, 'wdio.conf.cjs'), `exports.config = {
  runner: 'local', hostname: '127.0.0.1', port: ${port}, path: '/', specs: ${JSON.stringify(Object.keys(specs).map(n => './' + n))},
  framework: 'mocha', logLevel: 'error', ${extra}
  reporters: [['junit', { outputDir: process.env.MINIPERF_REPORT_DIR || ${JSON.stringify(join(dir, 'native'))} }]],
  capabilities: [{ browserName: 'chrome', 'goog:chromeOptions': { binary: ${JSON.stringify(env.MINIPERF_TEST_CHROME)}, args: ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage'] } }],
};
`);
}
const wdioGate = gate('MINIPERF_TEST_WDIO', 'MINIPERF_TEST_WDIO_NODE_MODULES', 'MINIPERF_TEST_CHROME', 'MINIPERF_TEST_CHROMEDRIVER');

test('WDIO suite and case hooks, skip, retry and attribution equal a native run', wdioGate, async t => {
  const dir = await workdir(t), wdio = env.MINIPERF_TEST_WDIO;
  await wdioProject(t, dir, { 'cases.spec.cjs': `const fs = require('fs'), assert = require('assert');
const log = x => fs.appendFileSync(${JSON.stringify(join(dir, 'hooks.log'))}, x + '\\n');
let attempts = 0;
describe('suite', () => {
  before(() => log('suite_setup')); after(() => log('suite_teardown'));
  beforeEach(() => log('case_setup')); afterEach(() => log('case_teardown'));
  it('passes', () => {});
  it('differs', () => assert.strictEqual(1, 2));
  it.skip('off', () => {});
  it('flaky', function () { this.retries(1); log('attempt'); assert.strictEqual(++attempts, 2); });
});
` });
  const native = await run(wdio, ['run', 'wdio.conf.cjs'], dir);
  assert.equal(native.code, 1, native.output);
  const nativeHooks = await hooks(dir);
  const saved = await miniperf(dir, 'wdio', 'wdio.conf.cjs', wdio);
  assert.deepEqual(await hooks(dir), nativeHooks, saved.output);
  assert.deepEqual([nativeHooks.suite_setup, nativeHooks.suite_teardown, nativeHooks.attempt], [1, 1, 2]);
  assert.deepEqual([saved.succ, saved.fail], [2, 1], saved.output);
  assert.equal(Object.keys(saved.labels).length, 3, JSON.stringify(saved.labels));
});

test('WDIO spec workers are in flight together', wdioGate, async t => {
  const dir = await workdir(t), peer = await meetingServer(t);
  const spec = `describe('pair', () => it('meets', async () => { const r = await fetch(${JSON.stringify(peer.origin + '/meet')}); require('assert').strictEqual(await r.text(), 'together'); }));\n`;
  await wdioProject(t, dir, { 'a.spec.cjs': spec, 'b.spec.cjs': spec }, 'maxInstances: 2,');
  const saved = await miniperf(dir, 'wdio', 'wdio.conf.cjs', env.MINIPERF_TEST_WDIO);
  assert.deepEqual([saved.succ, saved.fail], [2, 0], saved.output);
});

test('JUnit parallel cases are in flight together', gate('MINIPERF_TEST_JAVA', 'MINIPERF_TEST_JUNIT_JAR'), async t => {
  const dir = await workdir(t), peer = await meetingServer(t), jar = env.MINIPERF_TEST_JUNIT_JAR;
  await mkdir(join(dir, 'src'));
  for (const name of ['ATest', 'BTest']) await writeFile(join(dir, 'src', name + '.java'), javaMeet(name, 'org.junit.jupiter.api.Test', 'org.junit.jupiter.api.Assertions.assertEquals("together", body)', peer.origin));
  const saved = await miniperf(dir, 'junit', 'src', env.MINIPERF_TEST_JAVA, { settings: { consoleJar: jar },
    scenario: { properties: { 'junit.jupiter.execution.parallel.enabled': true, 'junit.jupiter.execution.parallel.mode.default': 'concurrent',
      'junit.jupiter.execution.parallel.mode.classes.default': 'concurrent', 'junit.jupiter.execution.parallel.config.strategy': 'fixed',
      'junit.jupiter.execution.parallel.config.fixed.parallelism': 2 } } });
  assert.deepEqual([saved.succ, saved.fail], [2, 0], saved.output);
});

test('TestNG parallel classes are in flight together', gate('MINIPERF_TEST_JAVA', 'MINIPERF_TEST_TESTNG_CP'), async t => {
  const dir = await workdir(t), peer = await meetingServer(t);
  await mkdir(join(dir, 'src'));
  for (const name of ['ATest', 'BTest']) await writeFile(join(dir, 'src', name + '.java'), javaMeet(name, 'org.testng.annotations.Test', 'org.testng.Assert.assertEquals(body, "together")', peer.origin));
  await writeFile(join(dir, 'testng.xml'), '<suite name="s" parallel="classes" thread-count="2"><test name="t"><classes><class name="ATest"/><class name="BTest"/></classes></test></suite>');
  const saved = await miniperf(dir, 'testng', 'src', env.MINIPERF_TEST_JAVA, { settings: { testngClasspath: env.MINIPERF_TEST_TESTNG_CP }, load: { iterations: 1 } });
  assert.deepEqual([saved.succ, saved.fail], [2, 0], saved.output);
});

function javaMeet(name, annotation, assertion, origin) {
  return `public class ${name} {
  @${annotation} public void meets() throws Exception {
    java.net.HttpURLConnection c = (java.net.HttpURLConnection) java.net.URI.create("${origin}/meet").toURL().openConnection();
    c.setReadTimeout(40000);
    String body = new java.io.BufferedReader(new java.io.InputStreamReader(c.getInputStream())).readLine();
    ${assertion};
  }
}
`;
}
