import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { copyFile, mkdir, mkdtemp, open, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { uploadResources } from '../dist/executors/remote/resources.js';
import { Bridge, FileCursor } from '../dist/executors/remote/bridge.js';
import { CaseJournal, playwrightReporter } from '../dist/executors/remote/cases.js';
import { ResultWatermarks, resultPartition } from '../dist/result-watermarks.js';
import { resultSources } from '../dist/session.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const python = process.env.MINIPERF_REAL_BRIDGE_PYTHON;
const playwright = process.env.MINIPERF_TEST_PLAYWRIGHT;
const jmeter = process.env.MINIPERF_JMETER_PATH;

async function fixture(t, xdist = false) {
  const root = await mkdtemp(join(tmpdir(), 'bridge-range-')),
    worker = join(root, 'worker'),
    project = join(root, 'project'),
    bin = join(root, 'bin');
  for (const path of [worker, project, bin]) await mkdir(path);
  const marker = join(root, 'release'),
    entered = join(root, 'entered'),
    token = randomUUID(),
    calls = [];
  let child,
    workerLog = '';
  const env = {
    ...process.env,
    PATH: bin + ':' + process.env.PATH,
    PYTEST_DISABLE_PLUGIN_AUTOLOAD: '1',
    ...(xdist && { PYTEST_PLUGINS:'xdist.plugin', PYTEST_XDIST_AUTO_NUM_WORKERS:'2' }),
    MINIPERF_TEST_RELEASE: marker,
    MINIPERF_TEST_ENTERED: entered,
    npm_config_offline: 'true',
  };
  if (python)
    await writeFile(join(bin, 'python'), '#!/bin/sh\nexec "$MINIPERF_REAL_BRIDGE_PYTHON" "$@"\n', { mode: 0o700 });
  if (jmeter) await writeFile(join(bin, 'jmeter'), '#!/bin/sh\nexec "$MINIPERF_JMETER_PATH" "$@"\n', { mode: 0o700 });
  if (playwright) {
    const modules = join(worker, 'node_modules');
    await mkdir(join(modules, '@playwright'), { recursive: true });
    await mkdir(join(modules, '.bin'));
    await symlink(dirname(playwright), join(modules, '@playwright', 'test'));
    await symlink(playwright, join(modules, '.bin', 'playwright'));
    await writeFile(join(worker, 'package.json'), '{}');
  }
  const inside = (path) => {
    const real = resolve(path);
    if (!real.startsWith(worker + sep + 'miniperf-')) throw Error('outside owned run');
    return real;
  };
  let disconnected = false,
    previousOffset;
  const bridge = createServer(async (req, res) => {
    const send = (value, status = 200) =>
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    try {
      if (req.headers.authorization !== 'Bearer ' + token) return send({}, 403);
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname === '/info') return send({ os: 'linux', rootPath: worker });
      if (u.pathname === '/upload') {
        const data = await new Request('http://127.0.0.1/upload', {
          method: 'POST',
          headers: { 'content-type': req.headers['content-type'] },
          body: req,
          duplex: 'half',
        }).formData();
        await writeFile(inside(u.searchParams.get('path')), Buffer.from(await data.get('file').arrayBuffer()));
        return send({});
      }
      if (u.pathname === '/file') {
        const path = inside(u.searchParams.get('path')),
          offset = Number(u.searchParams.get('offset')),
          limit = Number(u.searchParams.get('limit'));
        calls.push({ file: basename(path), offset });
        if (!disconnected && offset > 0 && ['kpi.jtl', 'cases.ndjson'].includes(basename(path))) {
          disconnected = true;
          previousOffset = offset;
          req.socket.destroy();
          return;
        }
        let h;
        try {
          h = await open(path, 'r');
          const chunk = Buffer.alloc(Math.min(limit, 91));
          const { bytesRead } = await h.read(chunk, 0, chunk.length, offset);
          return send({ chunk: chunk.subarray(0, bytesRead).toString('base64') });
        } catch (e) {
          if (e.code === 'ENOENT') return send({}, 404);
          throw e;
        } finally {
          await h?.close();
        }
      }
      if (u.pathname === '/command') {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const { command, workingDir } = JSON.parse(Buffer.concat(chunks).toString());
        calls.push({ command });
        if (command.startsWith("mkdir -p '") && command.endsWith("'")) {
          await mkdir(inside(command.slice(10, -1)), { recursive: true });
          return send({ output: '' });
        }
        if (command.startsWith("sh '") && command.endsWith("/run.sh'") && !child) {
          const script = inside(command.slice(4, -1));
          assert.equal(dirname(script), inside(workingDir));
          child = spawn('sh', [script], { cwd: inside(workingDir), env, stdio: ['ignore', 'pipe', 'pipe'] });
          for (const output of [child.stdout, child.stderr])
            output.on('data', (data) => {
              workerLog = (workerLog + data).slice(-4096);
            });
          return send({ pid: child.pid });
        }
        const alive = child && child.exitCode === null && child.signalCode === null;
        if (command === 'ps -p ' + child?.pid + ' -o pid=') return send({ output: alive ? String(child.pid) : '' });
        if (command === 'ps -p ' + child?.pid + ' -o args=')
          return send({ output: alive ? 'sh ' + inside(workingDir) + '/run.sh' : '' });
        if (command === 'kill -TERM ' + child?.pid && alive) {
          child.kill('SIGTERM');
          return send({ output: '' });
        }
      }
      return send({}, 400);
    } catch (error) {
      send({ message: error.message }, 500);
    }
  });
  bridge.listen(0, '127.0.0.1');
  await once(bridge, 'listening');
  t.after(async () => {
    await writeFile(marker, 'release');
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      await exited;
    }
    bridge.closeAllConnections();
    await new Promise((r) => bridge.close(r));
    await rm(root, { force: true, recursive: true });
  });
  const out = join(root, 'out');
  const start = async (id, scenario, criteria = [], files = [], load = {}) => {
    const file = join(project, 'case.json');
    await writeFile(
      file,
      JSON.stringify({
        settings: { 'artifacts-dir': out, 'bridge-url': 'http://127.0.0.1:' + bridge.address().port },
        execution: [{ executor: id, scenario: 'suite', files, ...load }],
        scenarios: { suite: scenario },
        modules: { [id]: xdist ? {bridgeToken:token,remoteOs:'linux'} : { 'bridge-token': token } },
        reporting: [{ module: 'passfail', criteria }],
      }),
    );
    const proc = spawn(process.execPath, [cli, '-n', file], {
      cwd: project,
      env: { ...process.env, HOME: project, REMOTE_OS: 'linux' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let log = '';
    for (const stream of [proc.stdout, proc.stderr])
      stream.on('data', (s) => {
        log += s;
      });
    proc.log = () => log + workerLog;
    const result = once(proc, 'exit').then(([code]) => ({ code, log: log + workerLog }));
    t.after(() => proc.kill());
    return { proc, result };
  };
  const rows = async () => {
    try {
      const file = (await readdir(out)).find((name) => name.startsWith('maxoperf-kpis.'));
      return file ? (await readFile(join(out, file), 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse) : [];
    } catch (e) {
      if (e.code === 'ENOENT') return [];
      throw e;
    }
  };
  return {
    root,
    worker,
    project,
    marker,
    entered,
    start,
    rows,
    calls,
    alive: () => child && child.exitCode === null && child.signalCode === null,
    retried: () => disconnected && calls.filter((call) => call.offset === previousOffset).length >= 2,
  };
}

async function until(fn, proc, timeout = 60000) {
  const expires = Date.now() + timeout;
  do {
    if (await fn()) return;
    assert.equal(proc?.exitCode ?? null, null, 'process exited before live evidence: ' + (proc?.log() ?? ''));
    await sleep(75);
  } while (Date.now() < expires);
  assert.fail('timed out waiting for live evidence: ' + (proc?.log() ?? ''));
}

test('remote Playwright journal preserves duplicate user steps and attaches metadata even with retries', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'remote-reporter-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const reporterFile = join(dir, 'reporter.cjs');
  await writeFile(reporterFile, playwrightReporter(true));
  const {default: Reporter} = await import(pathToFileURL(reporterFile).href);
  const reporter = new Reporter();
  const testInfo = {title: 'cart', expectedStatus: 'passed'};
  const startTime = new Date('2026-01-01T00:00:00Z');
  const step = {title: 'item', category: 'test.step', duration: 1, startTime, steps: []};
  const result = () => ({status: 'passed', duration: 4, startTime, attachments: [], steps: [step, step]});
  const journal = new CaseJournal('playwright-json', {scenarioId: 'suite', executor: 'remote-playwright'},
    {mode: 'step', prefix: 'setup:', args: [], explicit: true});
  const events = [];
  const ctx = {signal: t.signal, emit: async event => events.push(event)};
  reporter.onBegin({}, {allTests: () => [{retries: 0}]});
  reporter.onTestEnd({...testInfo, title: 'setup: skipped'}, result());
  reporter.onTestEnd(testInfo, result());
  const live = await readFile(join(dir, 'cases.ndjson'));
  await journal.append(live, ctx);
  const labels = () => events.filter(event => event.kind === 'observation').map(event => event.label);
  assert.deepEqual(labels(), ['item', 'item']);
  const final = live.toString().trim().split('\n').map(JSON.parse);
  const suites = final.flatMap(report => report.suites);
  await journal.finish(Buffer.from(JSON.stringify({suites})), ctx);
  assert.deepEqual(labels(), ['item', 'item']);

  reporter.onBegin({}, {allTests: () => [{retries: 1}]});
  const retry = result();
  reporter.onTestEnd(testInfo, retry);
  assert.ok(retry.attachments.some(a => a.name === 'miniperf-user-steps' && Buffer.isBuffer(a.body)));
  assert.deepEqual(await readFile(join(dir, 'cases.ndjson')), live);
});

test('remote Playwright reconciles repeated leaf measurements and out-of-step failures', {
  skip: !playwright, timeout: 100000,
}, async (t) => {
  const f = await fixture(t);
  await mkdir(join(f.project, 'suite'));
  await writeFile(join(f.project, 'suite', 'native.spec.js'), `
    const {test, expect} = require('@playwright/test');
    test('setup: ignored', async () => { await test.step('ignored', async () => {}); });
    test('cart', async () => {
      await test.step('setup: load', async () => { await test.step('ignored', async () => {}); });
      await test.step('purchase', async () => {
        await test.step('item', async () => {});
        await test.step('item', async () => {});
      });
      expect(1).toBe(2);
    });
  `);
  const {result} = await f.start('remote-playwright', {
    script: 'suite', reportGranularity: 'step-leaf', 'report-exclude-prefix': 'setup:',
  }, ['fail>0, continue as failed'], [], {concurrency: 1, iterations: 2});
  const ended = await result;
  assert.equal(ended.code, 3, ended.log);
  assert.ok(f.retried(), 'must exercise a retry of the journal range');
  const counts = {};
  for (const row of await f.rows()) {
    if (row.sample_kind !== 'transaction' || row.outcome !== 'all' || row.label === 'COMBINED') continue;
    counts[row.label] = (counts[row.label] ?? 0) + row.count;
  }
  assert.deepEqual(counts, {item: 4, __untracked_failure__: 2});
});

for (const mode of ['pytest', 'criterion', 'playwright'])
  test(
    'live native bridge ' + mode + ' publishes stable results while a later case is held',
    {
      skip: mode === 'playwright' ? !playwright : !python,
      timeout: 100000,
    },
    async (t) => {
      const f = await fixture(t);
      await mkdir(join(f.project, 'suite'));
      await mkdir(join(f.project, 'suite', 'assets'));
      await writeFile(join(f.project, 'suite', 'assets', 'data.txt'), 'ok');
      await mkdir(join(f.project, 'shared'));
      await writeFile(join(f.project, 'shared', 'extra.txt'), 'extra');
      const id =
        mode === 'playwright' ? 'remote-playwright' : mode === 'criterion' ? 'remote-selenium' : 'remote-pytest';
      if (mode === 'playwright') {
        await writeFile(join(f.project, 'suite', 'playwright.config.js'), 'module.exports={workers:1,timeout:90000};');
        await writeFile(
          join(f.project, 'suite', 'native.spec.js'),
          `const {test,expect}=require('@playwright/test');const fs=require('node:fs');
test('first',async()=>{await new Promise(r=>setTimeout(r,3200));await test.step('read fixture',async()=>expect(fs.readFileSync(__dirname+'/assets/data.txt','utf8')).toBe('ok'));});
test('progress',()=>{});
test('second',async()=>{fs.writeFileSync(process.env.MINIPERF_TEST_ENTERED,'1');while(!fs.existsSync(process.env.MINIPERF_TEST_RELEASE)) await new Promise(r=>setTimeout(r,50));});`,
        );
      } else
        await writeFile(
          join(f.project, 'suite', 'test_native.py'),
          `from pathlib import Path
import os, time
def test_first():
    time.sleep(3.2)
    ${
      mode === 'criterion' && process.env.MINIPERF_TEST_CHROME && process.env.MINIPERF_TEST_CHROMEDRIVER
        ? `from selenium import webdriver
    from selenium.webdriver.chrome.service import Service
    options = webdriver.ChromeOptions()
    options.binary_location = os.environ['MINIPERF_TEST_CHROME']
    for arg in ['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-background-networking']:
        options.add_argument(arg)
    with webdriver.Chrome(options=options, service=Service(os.environ['MINIPERF_TEST_CHROMEDRIVER'])) as driver:
        driver.get('data:text/html,<title>local bridge</title>')
        assert driver.title == 'local bridge'`
        : ''
    }
    assert Path(__file__).with_name('assets').joinpath('data.txt').read_text() == 'ok'
    assert (Path(__file__).parent.parent / 'shared' / 'extra.txt').read_text() == 'extra'
def test_progress(): pass
def test_second():
    Path(os.environ['MINIPERF_TEST_ENTERED']).write_text('1')
    while not Path(os.environ['MINIPERF_TEST_RELEASE']).exists():
        time.sleep(0.05)
    ${mode === 'pytest' ? "assert False, 'deliberate failure'" : 'pass'}
${mode === 'pytest' ? "def test_filtered_out(): raise AssertionError('selection ignored')" : ''}
`,
        );
      const { proc, result } = await f.start(
        id,
        {
          script: 'suite',
          ...(mode === 'criterion'
            ? { runner: 'pytest' }
            : mode === 'pytest'
              ? { 'additional-args': '-k "first or progress or second"' }
              : {}),
        },
        mode === 'criterion' ? ['hits>0 for 1s, stop as failed'] : [],
        ['shared'],
      );
      await until(async () => !!(await readFile(f.entered).catch(() => null)), proc);
      if (mode !== 'criterion') {
        await until(async () => (await f.rows()).some((r) => r.label.includes('first') && r.outcome === 'all'), proc);
        assert.ok(f.alive());
        await writeFile(f.marker, 'release');
      }
      const ended = await result;
      assert.equal(ended.code, mode === 'criterion' ? 3 : mode === 'pytest' ? 1 : 0, ended.log);
      const rows = (await f.rows()).filter(
        (r) => r.sample_kind === 'transaction' && r.outcome === 'all' && r.label !== 'COMBINED',
      );
      assert.equal(
        rows.reduce((n, r) => n + r.count, 0),
        mode === 'criterion' ? 2 : 3,
        JSON.stringify(rows),
      );
      assert.ok(f.retried(), 'range read after disconnect');
      if (mode === 'pytest')
        assert.ok((await f.rows()).some((r) => r.label.includes('second') && r.outcome === 'failed_assertion'));
      if (mode === 'playwright')
        assert.ok((await f.rows()).some((r) => r.sample_kind === 'step' && r.step_label === 'read fixture'));
      if (mode === 'criterion') {
        assert.ok(f.calls.some((c) => c.command?.startsWith('kill -TERM ')));
        assert.ok(!f.alive());
      }
      t.diagnostic(
        'bridge-receipt ' +
          JSON.stringify({
            engine: id,
            exit: ended.code,
            stable_before_release: mode !== 'criterion',
            canceled_before_release: mode === 'criterion',
            retried_same_offset: f.retried(),
            native_browser:
              mode === 'criterion' &&
              Boolean(process.env.MINIPERF_TEST_CHROME && process.env.MINIPERF_TEST_CHROMEDRIVER),
            final_transactions: rows.map((r) => ({ label: r.label, count: r.count })),
            worker_alive_after_exit: f.alive(),
          }),
      );
    },
  );

test(
  'native JMeter streams its first request while an independent target holds the second',
  { skip: !jmeter, timeout: 100000 },
  async (t) => {
    const f = await fixture(t),
      seen = [];
    let held;
    const target = createServer((req, res) => {
      seen.push(req.url);
      if (req.url === '/second') held = res;
      else if (req.url === '/first') setTimeout(() => res.end('ok'), 3200);
      else res.end('ok');
    });
    target.listen(0, '127.0.0.1');
    await once(target, 'listening');
    t.after(() => {
      held?.end('release');
      target.closeAllConnections();
      target.close();
    });
    const sampler = (label) =>
      `<HTTPSamplerProxy guiclass="HttpTestSampleGui" testclass="HTTPSamplerProxy" enabled="true" testname="${label}"><elementProp name="HTTPsampler.Arguments" elementType="Arguments"><collectionProp name="Arguments.arguments"/></elementProp><stringProp name="HTTPSampler.protocol">http</stringProp><stringProp name="HTTPSampler.domain">127.0.0.1</stringProp><stringProp name="HTTPSampler.port">${target.address().port}</stringProp><stringProp name="HTTPSampler.method">GET</stringProp><stringProp name="HTTPSampler.path">/${label}</stringProp></HTTPSamplerProxy><hashTree/>`;
    await writeFile(
      join(f.project, 'native.jmx'),
      `<jmeterTestPlan version="1.2" properties="5.0" jmeter="5.6.3"><hashTree><TestPlan guiclass="TestPlanGui" testclass="TestPlan" testname="bridge" enabled="true"><elementProp name="TestPlan.user_defined_variables" elementType="Arguments"><collectionProp name="Arguments.arguments"/></elementProp></TestPlan><hashTree><ThreadGroup guiclass="ThreadGroupGui" testclass="ThreadGroup" testname="actors" enabled="true"><stringProp name="ThreadGroup.on_sample_error">continue</stringProp><stringProp name="ThreadGroup.ramp_time">0</stringProp><elementProp name="ThreadGroup.main_controller" elementType="LoopController" guiclass="LoopControlPanel" testclass="LoopController" testname="Loop" enabled="true"><boolProp name="LoopController.continue_forever">false</boolProp><stringProp name="LoopController.loops">1</stringProp></elementProp><stringProp name="ThreadGroup.num_threads">1</stringProp></ThreadGroup><hashTree>${sampler('first')}${sampler('progress')}${sampler('second')}</hashTree></hashTree></hashTree></jmeterTestPlan>`,
    );
    const { proc, result } = await f.start('remote-jmeter', { script: 'native.jmx' });
    try {
      await until(
        async () => held && (await f.rows()).some((r) => r.label === 'first' && r.outcome === 'passed'),
        proc,
      );
      assert.ok(f.alive());
      held.end('done');
      const ended = await result;
      assert.equal(ended.code, 0, ended.log);
      assert.deepEqual(seen, ['/first', '/progress', '/second']);
      assert.deepEqual(
        (await f.rows()).filter((r) => r.outcome === 'all' && r.label !== 'COMBINED').map((r) => [r.label, r.count]),
        [
          ['first', 1],
          ['progress', 1],
          ['second', 1],
        ],
      );
      assert.ok(f.retried());
      t.diagnostic(
        'bridge-receipt ' +
          JSON.stringify({
            engine: 'remote-jmeter',
            exit: ended.code,
            stable_before_release: true,
            retried_same_offset: f.retried(),
            target_requests: seen,
            worker_alive_after_exit: f.alive(),
          }),
      );
    } finally {
      held?.end('done');
    }
  },
);

test('resource staging rejects links, special collisions and a directory-valued JMX', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'bridge-resources-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'suite'));
  await symlink('/etc', join(dir, 'suite', 'link'));
  const load = (script, id) =>
    uploadResources(
      dir,
      join(dir, script),
      [],
      id,
      new AbortController().signal,
      async () => {},
      async () => {},
    );
  await assert.rejects(load('suite', 'remote-pytest'), /regular file or directory/);
  await assert.rejects(load('suite', 'remote-jmeter'), /JMX file/);
  await assert.rejects(load('run.sh', 'remote-pytest'), /reserved/);
});

test(
  'Jupiter executes an uploaded class directory and reconciles failed cases at suite close',
  {
    skip: !process.env.MINIPERF_TEST_JAVA || !process.env.MINIPERF_TEST_JUNIT_JAR || !process.env.MINIPERF_TEST_ECJ_JAR,
    timeout: 90000,
  },
  async (t) => {
    const f = await fixture(t);
    await mkdir(join(f.project, 'classes'));
    const java = join(f.project, 'BridgeTest.java'),
      consoleJar = join(f.project, 'console.jar');
    await writeFile(
      java,
      'import org.junit.jupiter.api.*; public class BridgeTest { @Test void first(){Assertions.assertEquals(1,1);} @Test void second(){Assertions.fail("assert deliberate");} }',
    );
    await copyFile(process.env.MINIPERF_TEST_JUNIT_JAR, consoleJar);
    await promisify(execFile)(process.env.MINIPERF_TEST_JAVA, [
      '-jar',
      process.env.MINIPERF_TEST_ECJ_JAR,
      '-cp',
      consoleJar,
      '-d',
      join(f.project, 'classes'),
      java,
    ]);
    const { result } = await f.start('remote-junit', { script: 'classes', 'console-jar': 'console.jar' });
    const ended = await result;
    assert.equal(ended.code, 1, ended.log);
    assert.match(ended.log, /remote-junit exited 1/);
    const rows = (await f.rows()).filter((r) => r.outcome === 'all' && r.label !== 'COMBINED');
    assert.equal(
      rows.reduce((n, r) => n + r.count, 0),
      2,
      JSON.stringify(rows),
    );
    assert.ok(rows.some((r) => r.label.includes('first')));
    t.diagnostic(
      'bridge-receipt ' +
        JSON.stringify({
          engine: 'remote-junit',
          exit: ended.code,
          final_transactions: rows.map((r) => ({ label: r.label, count: r.count })),
          worker_alive_after_exit: f.alive(),
        }),
    );
  },
);

test('each poll bounds range requests, preserves byte offsets, and observes cancellation', async () => {
  const cursor = new FileCursor(),
    offsets = [],
    seen = [];
  const bridge = {
    chunk: async (_path, offset, signal) => {
      signal.throwIfAborted();
      offsets.push(offset);
      return Buffer.from('x');
    },
  };
  const controller = new AbortController();
  assert.equal(await cursor.poll(bridge, '/file', controller.signal, async (data) => seen.push(data)), false);
  assert.equal(cursor.offset, 32);
  assert.deepEqual(
    offsets,
    Array.from({ length: 32 }, (_, i) => i),
  );
  controller.abort();
  await assert.rejects(
    cursor.poll(bridge, '/file', controller.signal, async () => assert.fail()),
    { name: 'AbortError' },
  );
  assert.equal(cursor.offset, 32);
});

test('a long unfinished remote bucket waits for event-time progress; ordered Robot closes at the next second', () => {
  const plan = {
    executions: ['remote-jmeter', 'robot'].map((executor) => ({ executor, settings: { scenario: 'suite' } })),
  };
  const sources = resultSources(plan);
  assert.deepEqual(
    sources.map((source) => source.policy),
    ['event-time', 'ordered'],
  );
  const marks = new ResultWatermarks(sources);
  const remote = resultPartition('remote-jmeter', 'suite'),
    robot = resultPartition('robot', 'suite');
  for (const key of [remote, robot]) marks.observe(key, 1000, 0);
  assert.equal(marks.cutoff(remote, 60000, 2000), -1000);
  assert.equal(marks.cutoff(robot, 60000, 2000), 1000);
  marks.observe(robot, 2000, 60001);
  marks.observe(remote, 4000, 60001);
  assert.equal(marks.cutoff(robot, 60002, 2000), 2000);
  assert.equal(marks.cutoff(remote, 60002, 2000), 2000);
});

test('conflicting or incomplete native case journals fail without duplicating the live case', async () => {
  const xml = '<testsuite timestamp="2025-01-01T00:00:00Z"><testcase name="first" time="1"/></testsuite>';
  const bytes = Buffer.from(JSON.stringify(xml) + '\n');
  const events = [];
  const ctx = { signal: new AbortController().signal, emit: async (e) => events.push(e) };
  const journal = new CaseJournal('junit-xml', { scenarioId: 'suite', executor: 'remote-pytest' });
  await journal.append(bytes, ctx);
  await assert.rejects(journal.finish(Buffer.from(xml.replace('name="first"', 'name="other"')), ctx), /conflict/);
  assert.equal(events.filter((e) => e.kind === 'observation').length, 1);
  const partial = new CaseJournal('junit-xml', { scenarioId: 'suite', executor: 'remote-pytest' });
  await partial.append(bytes.subarray(0, bytes.length - 1), ctx);
  await assert.rejects(partial.finish(Buffer.from(xml), ctx), /Incomplete/);
  assert.equal(events.filter((e) => e.kind === 'observation').length, 1);
});

for(const concurrency of [2,'auto'])test('remote pytest xdist reconciles selected cases once with '+concurrency,
  {skip:!python,timeout:35000},async t=>{
    const f=await fixture(t,true);
    await mkdir(join(f.project,'suite'));
    for(const name of ['cart','orders'])await writeFile(join(f.project,'suite','test_'+name+'.py'),`import os
from pathlib import Path
def test_selected_${name}():
    import time
    marker=Path(os.environ["MINIPERF_TEST_ENTERED"])
    with marker.open("a") as out:
        out.write(os.environ["PYTEST_XDIST_WORKER"]+"\\n")
    for _ in range(500):
        if len(marker.read_text().splitlines())==2: break
        time.sleep(0.01)
    else: raise AssertionError("workers did not overlap")
    time.sleep(0.15)
def test_filtered_out():
    raise AssertionError("selection ignored")
`);
    const {result}=await f.start('remote-pytest',{script:'suite',additionalArgs:'-k "selected and not filtered"'},[],[],{concurrency});
    const {code,log}=await result;
    assert.equal(code,0,log);
    assert.deepEqual((await readFile(f.entered,'utf8')).trim().split('\n').sort(),['gw0','gw1']);
    const rows=(await f.rows()).filter(r=>r.sample_kind==='transaction'&&r.outcome==='all'&&r.label!=='COMBINED');
    assert.equal(rows.reduce((n,r)=>n+r.count,0),2);
    assert.ok(rows.every(r=>r.label.includes('selected')));
    assert.deepEqual(rows.map(r=>r.concurrency),[2,2]);
    assert.ok(f.retried(),'must retry the interrupted range');
  });

test('bridge byte cursor resumes after empty ranges and transient errors and cancels backoff',async t=>{
  const data=Buffer.from('é✓end'),seen=[],received=[];
  const server=createServer((req,res)=>{
    const query=new URL(req.url,'http://localhost').searchParams;
    seen.push([Number(query.get('offset')),Number(query.get('limit'))]);
    if(seen.length===3 || seen.length>5){res.writeHead(503).end();return;}
    const chunk=seen.length===1?data.subarray(0,3):seen.length===4?data.subarray(3):Buffer.alloc(0);
    res.end(JSON.stringify({chunk:chunk.toString('base64')}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const bridge=new Bridge('http://127.0.0.1:'+server.address().port),cursor=new FileCursor();
  const poll=signal=>cursor.poll(bridge,'report',signal,async chunk=>{received.push(chunk);});
  assert.equal(await poll(t.signal),true);
  assert.equal(cursor.offset,3);
  assert.equal(await poll(t.signal),true);
  assert.deepEqual(Buffer.concat(received),data);
  assert.deepEqual(seen, [0,3,3,3,data.length].map(n=>[n,1048576]));
  const controller=new AbortController();
  const request=once(server,'request');
  const pending=poll(controller.signal);
  await request;
  controller.abort();
  await assert.rejects(pending,{name:'AbortError'});
  assert.equal(cursor.offset,data.length);
});

test('remote pytest case metrics default zero to one and never double-count final XML',async()=>{
  const xml='<testsuite timestamp="2025-01-01T00:00:00Z"><testcase name="first" time="1"/></testsuite>';
  for(const [input,expected] of [[0,1],[4,4],[undefined,undefined]]){
    const events=[];
    const ctx={emit:async e=>events.push(e)};
    const journal=new CaseJournal('junit-xml',{scenarioId:'suite',executor:'remote-pytest'});
    await journal.append(Buffer.from(JSON.stringify(input===undefined?xml:{xml,concurrency:input})+'\n'),ctx);
    await journal.finish(Buffer.from(xml),ctx);
    const samples=events.filter(e=>e.kind==='observation');
    assert.equal(samples.length,1);
    assert.equal(samples[0].concurrency,expected);
    if(expected)assert.ok(samples[0].partitionId);
  }
  for(const concurrency of [-1,1.5,'4']){
    const journal=new CaseJournal('junit-xml',{scenarioId:'suite',executor:'remote-pytest'});
    await assert.rejects(journal.append(Buffer.from(JSON.stringify({xml,concurrency})+'\n'),{}),/case metrics/);
  }
});
