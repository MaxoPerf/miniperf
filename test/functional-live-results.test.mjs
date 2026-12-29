// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { access, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { functionalExecutors } from '../dist/executors/functional.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const pytest = process.env.MINIPERF_TEST_PYTEST;
const newman = process.env.MINIPERF_TEST_NEWMAN;

// Run to the end. `whileRunning` sees what was emitted while the tool still runs, and then lets it finish.
async function run(executor, dir, scenario, extra = {}, whileRunning) {
  const events = [];
  const context = {signal:new AbortController().signal, emit:async event => { events.push(event); }, reportFailure:() => {}};
  const instance = await functionalExecutors[executor].create({scenario, scenarioName:'live', projectDir:dir, functionalMode:true,
    moduleSettings:{command:executor === 'pytest' ? pytest : newman}, ...extra}, context);
  let error, done = false;
  const check = async () => { done = await instance.check(context); };
  try {
    await instance.prepare(context); await instance.startup(context);
    if (whileRunning) await whileRunning({events, check, instance, context, finished:() => done});
    const deadline = Date.now() + 60000;
    while (!done) { assert.ok(Date.now() < deadline, 'run did not end'); await check(); await new Promise(resolve => setTimeout(resolve, 20)); }
  } catch (caught) { error = caught; }
  finally { await instance.shutdown(context); await instance.postProcess(context); }
  return {events, error};
}

async function until(check, seen) {
  const deadline = Date.now() + 20000;
  while (!seen()) {
    assert.ok(Date.now() < deadline, 'no case arrived while the tool ran');
    await check();
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

// A case without the clock of its own run, so that two runs of one suite can be compared.
const content = events => events.filter(event => event.kind !== 'diagnostic').map(event => {
  const {timestamp, timestampMs, timestampAtEnd, elapsedMs, evidence, stacktrace, ...rest} = event;
  return JSON.stringify({...rest, ...(evidence && {response:evidence.response_code, label:evidence.sample_label})});
}).sort();
const cases = events => events.filter(event => event.kind === 'functional-case');
const exists = path => access(path).then(() => true, () => false);

async function pytestSuite(t, source) {
  const dir = await mkdtemp(join(tmpdir(), 'live-pytest-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const script = join(dir, 'test_cases.py'), release = join(dir, 'release'), waiting = join(dir, 'waiting');
  await writeFile(script, `import time\nfrom pathlib import Path\nimport pytest\n${source}
def test_slow():
    Path(${JSON.stringify(waiting)}).write_text('')
    deadline = time.time() + 30
    while not Path(${JSON.stringify(release)}).exists():
        assert time.time() < deadline
        time.sleep(0.02)
`);
  return {dir, script, release, waiting};
}

const mixed = `
def test_pass():
    pass

def test_fail():
    assert 1 == 2, 'numbers <differ> & "quote"'

@pytest.mark.skip(reason='not today')
def test_skip():
    pass

@pytest.fixture
def broken():
    raise RuntimeError('setup')

def test_setup(broken):
    pass

@pytest.fixture
def leaking():
    yield
    raise RuntimeError('teardown')

def test_teardown(leaking):
    pass

def test_both(leaking):
    assert False, 'call'

@pytest.mark.parametrize('value', ['a b', 'x::y', 'é.[1]'])
def test_values(value):
    pass

class TestGroup:
    def test_member(self):
        pass
`;

// feature: executors/pytest
test('pytest reports each finished case while it runs, and each case once', {skip:!pytest && 'Set MINIPERF_TEST_PYTEST'}, async t => {
  const suite = await pytestSuite(t, mixed);
  await writeFile(suite.release, '');
  // The same suite with all cases read at the end: a repeated name turns early sending off.
  const conftest = join(suite.dir, 'conftest.py');
  await writeFile(conftest, 'def pytest_collection_modifyitems(items):\n    items.append(items[0])\n');
  const atEnd = await run('pytest', suite.dir, {script:suite.script}, {}, async ({events, check, finished}) => {
    while (!finished()) { assert.equal(cases(events).length, 0); await check(); await new Promise(resolve => setTimeout(resolve, 5)); }
  });
  await rm(conftest); await rm(suite.release); await rm(suite.waiting);

  let early;
  const live = await run('pytest', suite.dir, {script:suite.script}, {}, async ({events, check, finished}) => {
    await until(check, () => cases(events).length === 10);
    assert.equal(finished(), false);
    assert.equal(await exists(suite.release), false);
    early = cases(events).map(event => event.label);
    await writeFile(suite.release, '');
  });
  assert.equal(atEnd.error, undefined);
  assert.equal(live.error, undefined);
  assert.equal(new Set(early).size, 10);
  assert.equal(cases(live.events).length, 11);
  assert.deepEqual(content(live.events), content(atEnd.events));
  assert.equal(cases(live.events).find(event => event.label.endsWith('::test_both')).status, 'broken');
});

// Bug: the first attempt of a test was sent as its result.
test('pytest reports a test that is tried again once, with its last result', {skip:!pytest && 'Set MINIPERF_TEST_PYTEST'}, async t => {
  const suite = await pytestSuite(t, `
tries = {'better': 0, 'worse': 0}

def test_better():
    tries['better'] += 1
    assert tries['better'] == 2

def test_worse():
    tries['worse'] += 1
    assert tries['worse'] == 1
`);
  await writeFile(join(suite.dir, 'conftest.py'), `from _pytest.runner import runtestprotocol

def pytest_runtest_protocol(item, nextitem):
    if item.name == 'test_slow':
        return None
    item.ihook.pytest_runtest_logstart(nodeid=item.nodeid, location=item.location)
    runtestprotocol(item, nextitem=nextitem)
    runtestprotocol(item, nextitem=nextitem)
    item.ihook.pytest_runtest_logfinish(nodeid=item.nodeid, location=item.location)
    return True
`);
  let early;
  const live = await run('pytest', suite.dir, {script:suite.script}, {}, async ({events, check}) => {
    await until(check, () => cases(events).length === 2);
    early = cases(events);
    await writeFile(suite.release, '');
  });
  const results = list => Object.fromEntries(list.map(event => [event.label.split('::test_')[1], event.status]));
  assert.deepEqual(results(early), {better:'passed', worse:'failed'});
  assert.equal(cases(live.events).length, 3);
  assert.deepEqual(results(cases(live.events)), {better:'passed', worse:'failed', slow:'passed'});
});

// Bug: pytest-rerunfailures ends each attempt, so the first attempt was sent. Its order of calls, without the package.
test('pytest reports a test only after the attempt that no other one follows', {skip:!pytest && 'Set MINIPERF_TEST_PYTEST'}, async t => {
  const suite = await pytestSuite(t, 'def test_fails():\n    assert False\n');
  await writeFile(join(suite.dir, 'conftest.py'), `from _pytest.runner import runtestprotocol

def pytest_runtest_protocol(item, nextitem):
    if item.name == 'test_slow':
        return None
    for attempt in range(3):
        item.ihook.pytest_runtest_logstart(nodeid=item.nodeid, location=item.location)
        for report in runtestprotocol(item, nextitem=nextitem, log=False):
            if report.failed and attempt < 2:
                report.outcome = 'rerun'
            item.ihook.pytest_runtest_logreport(report=report)
        item.ihook.pytest_runtest_logfinish(nodeid=item.nodeid, location=item.location)
    return True
`);
  const live = await run('pytest', suite.dir, {script:suite.script}, {}, async ({events, check}) => {
    await until(check, () => cases(events).length === 1);
    assert.equal(cases(events)[0].status, 'failed');
    await writeFile(suite.release, '');
  });
  assert.deepEqual(cases(live.events).map(event => event.status), ['failed', 'passed']);
});

// Bug: two files with one name in the report gave the result of the first.
test('pytest reports two tests with one name in the report at the end', {skip:!pytest && 'Set MINIPERF_TEST_PYTEST'}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'live-pytest-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  for (const [folder, body] of [[join('a', 'b'), 'pass'], ['a.b', 'assert False']]) {
    await mkdir(join(dir, folder), {recursive:true});
    await writeFile(join(dir, folder, 'test_c.py'), `def test_x():\n    ${body}\n`);
  }
  await writeFile(join(dir, 'pytest.ini'), '[pytest]\naddopts = --import-mode=importlib\n');
  const {events} = await run('pytest', dir, {script:dir});
  assert.deepEqual(cases(events).map(event => [event.label, event.status]), [['a.b.test_c::test_x', 'failed']]);
});

// Bug: a test that chose the name of an earlier one lost its failure.
test('pytest reports tests that choose their name in the report at the end', {skip:!pytest && 'Set MINIPERF_TEST_PYTEST'}, async t => {
  const suite = await pytestSuite(t, `
def test_a(record_xml_attribute):
    record_xml_attribute('name', 'login')

def test_b(record_xml_attribute):
    record_xml_attribute('name', 'login')
    time.sleep(0.5)
    assert False
`);
  await writeFile(suite.release, '');
  const {events} = await run('pytest', suite.dir, {script:suite.script});
  assert.deepEqual(cases(events).map(event => [event.label, event.status]), [['test_cases::login', 'failed'], ['test_cases::test_slow', 'passed']]);
});

// Bug: a command that sets its own module path ended with "No module named 'miniperf_live_cases'".
test('pytest still runs with a command that sets its own module path', {skip:process.platform === 'win32' ? 'The command is a shell script' : !pytest && 'Set MINIPERF_TEST_PYTEST'}, async t => {
  const suite = await pytestSuite(t, 'def test_pass():\n    pass\n');
  await writeFile(suite.release, '');
  const command = join(suite.dir, 'own-pytest');
  await writeFile(command, `#!/bin/sh\nPYTHONPATH=src exec '${pytest}' "$@"\n`); await chmod(command, 0o755);
  const {events, error} = await run('pytest', suite.dir, {script:suite.script}, {moduleSettings:{command}});
  assert.equal(error, undefined);
  assert.deepEqual(cases(events).map(event => event.status), ['passed', 'passed']);
});

test('pytest reports what was finished when the run is stopped', {skip:!pytest && 'Set MINIPERF_TEST_PYTEST'}, async t => {
  const suite = await pytestSuite(t, 'def test_pass():\n    pass\n');
  const {events} = await run('pytest', suite.dir, {script:suite.script}, {}, async ({check, instance, context}) => {
    const deadline = Date.now() + 20000;
    while (!await exists(suite.waiting)) { assert.ok(Date.now() < deadline); await new Promise(resolve => setTimeout(resolve, 20)); }
    // No check between the case and the stop: the last step of the run reads it.
    await instance.shutdown(context);
    throw new Error('stopped');
  });
  assert.deepEqual(cases(events).map(event => event.label), ['test_cases::test_pass']);
});

async function collection(t, held) {
  const dir = await mkdtemp(join(tmpdir(), 'live-newman-'));
  let release;
  const released = new Promise(resolve => { release = resolve; });
  const server = createServer(async (request, response) => {
    if (request.url === '/slow' && held) await released;
    response.writeHead(request.url === '/bad' ? 503 : 200, {'content-type':'text/plain'}).end('body of ' + request.url);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { release(); server.closeAllConnections(); server.close(); await rm(dir, {recursive:true, force:true}); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const script = join(dir, 'collection.json');
  const tests = lines => [{listen:'test', script:{exec:lines}}];
  await writeFile(script, JSON.stringify({info:{name:'live', schema:'https://schema.getpostman.com/json/collection/v2.1.0/collection.json'}, item:[
    {name:'folder', item:[{name:'bad', request:base + '/bad', event:tests([
      `pm.sendRequest('${base}/nested', () => {});`, `pm.test('is ok', () => pm.response.to.have.status(200));`])}]},
    {name:'slow', request:base + '/slow'},
  ]}));
  return {dir, script, release};
}

// feature: executors/newman
test('Newman reports each finished case while it runs, and each case once', {skip:!newman && 'Set MINIPERF_TEST_NEWMAN'}, async t => {
  const suite = await collection(t, true);
  const settings = {settings:{iterations:2}};
  let early;
  const live = await run('newman', suite.dir, {script:suite.script}, settings, async ({events, check, finished}) => {
    await until(check, () => cases(events).length >= 1);
    assert.equal(finished(), false);
    early = [...events];
    suite.release();
  });
  assert.equal(early.filter(event => event.kind === 'failed-exchange').length, 1);
  assert.equal(cases(early)[0].label, 'folder/bad');
  assert.equal(cases(early)[0].status, 'failed');
  assert.equal(cases(live.events).length, 4);
  assert.equal(live.events.filter(event => event.kind === 'failed-exchange').length, 2);

  // The same run read only at its end, as before.
  const quick = await collection(t, false);
  const atEnd = await run('newman', quick.dir, {script:quick.script}, settings, async ({context, instance}) => {
    // No check until the tool has ended.
    await new Promise(resolve => setTimeout(resolve, 5000));
  });
  const text = events => content(events).map(line => line.replace(/127\.0\.0\.1:\d+/g, 'host'));
  assert.deepEqual(text(live.events), text(atEnd.events));
  assert.equal(live.error?.message, atEnd.error?.message);
});

test('pytest with several workers reports each case once while it runs', {skip:!pytest && 'Set MINIPERF_TEST_PYTEST'}, async t => {
  const names = ['a', 'b', 'c', 'd'].map(name => `def test_${name}():\n    pass\n`).join('\n');
  const suite = await pytestSuite(t, names);
  const live = await run('pytest', suite.dir, {script:suite.script}, {settings:{concurrency:2}}, async ({events, check}) => {
    // One scope goes to one worker, so the slow case holds back none of the others.
    await until(check, () => cases(events).length === 4);
    await writeFile(suite.release, '');
  });
  assert.equal(live.error, undefined);
  assert.deepEqual(cases(live.events).map(event => event.label).sort(), ['a', 'b', 'c', 'd', 'slow'].map(name => 'test_cases::test_' + name));
});

// Bug: the cases reached the console during the run, but the result files stayed empty until the tool ended.
for (const executor of ['newman', 'pytest']) {
  const command = executor === 'pytest' ? pytest : newman;
  // feature: executors/newman, executors/pytest
  test(`${executor} writes finished cases to the result file while it runs`, {skip:!command && `Set MINIPERF_TEST_${executor.toUpperCase()}`}, async t => {
    let release;
    const released = new Promise(resolve => { release = resolve; });
    const server = createServer(async (request, response) => { if (request.url === '/slow') await released; response.end('ok'); });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${server.address().port}`;
    const dir = await mkdtemp(join(tmpdir(), `live-export-${executor}-`)), artifacts = join(dir, 'artifacts');
    t.after(async () => { release(); server.closeAllConnections(); server.close(); await rm(dir, {recursive:true, force:true}); });
    const script = executor === 'pytest' ? 'test_cases.py' : 'collection.json', names = ['one', 'two', 'slow'];
    await writeFile(join(dir, script), executor === 'pytest'
      ? 'import urllib.request\n' + names.map(name => `def test_${name}():\n    urllib.request.urlopen('${url}/${name}').read()\n`).join('')
      : JSON.stringify({info:{name:'live', schema:'https://schema.getpostman.com/json/collection/v2.1.0/collection.json'},
        item:names.map(name => ({name, request:{method:'GET', url:`${url}/${name}`}}))}));
    await writeFile(join(dir, 'run.json'), JSON.stringify({settings:{'artifacts-dir':artifacts},
      execution:[{executor, iterations:1, scenario:'live'}], scenarios:{live:{script}}, modules:{[executor]:{path:command}}}));
    const child = spawn(process.execPath, [cli, 'run', 'run.json'], {cwd:dir, stdio:['ignore', 'pipe', 'pipe']});
    let output = '', code;
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
    const ended = new Promise(resolve => child.on('close', value => { code = value; resolve(); }));
    t.after(() => child.kill());
    const rows = async () => (await readFile(join(artifacts, 'maxoperf-kpis.ldjson'), 'utf8').catch(() => '')).split('\n').slice(0, -1)
      .map(line => JSON.parse(line)).filter(row => row.label === 'COMBINED' && row.outcome === 'all');
    const count = list => list.reduce((sum, row) => sum + row.count, 0);
    const deadline = Date.now() + 60000;
    while (count(await rows()) < 2) {
      assert.equal(code, undefined, output);
      assert.ok(Date.now() < deadline, 'the result file stayed empty while the tool ran\n' + output);
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    const early = await rows();
    assert.equal(count(early), 2);
    release();
    await ended;
    assert.equal(code, 0, output);
    const all = await rows();
    assert.equal(count(all), 3);
    assert.ok(all.at(-1).timestamp >= early.at(-1).timestamp + 5, 'the slow case has the time when it ended');
  });
}

// Bug: a case of its own process was written with the start of that process, after later seconds were closed.
test('a slow isolated pytest case is written in the second when it ended', {skip:!pytest && 'Set MINIPERF_TEST_PYTEST'}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'live-isolated-')), artifacts = join(dir, 'artifacts');
  t.after(() => rm(dir, {recursive:true, force:true}));
  await writeFile(join(dir, 'test_cases.py'), `import time
def test_slow():
    time.sleep(9)
    open(${JSON.stringify(join(dir, 'ended'))}, 'w').write(str(time.time()))
${[1, 2, 3].map(number => `def test_f${number}():\n    time.sleep(0.2)\n`).join('')}`);
  await writeFile(join(dir, 'run.json'), JSON.stringify({settings:{'artifacts-dir':artifacts}, scenarios:{live:{script:'test_cases.py'}},
    execution:[{executor:'pytest', concurrency:2, iterations:1, scenario:'live'}], modules:{pytest:{path:pytest, caseIsolation:true}}}));
  const child = spawn(process.execPath, [cli, 'run', 'run.json'], {cwd:dir, stdio:['ignore', 'pipe', 'pipe']});
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
  assert.equal(await new Promise(resolve => child.on('close', resolve)), 0, output);
  const rows = (await readFile(join(artifacts, 'maxoperf-kpis.ldjson'), 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    .filter(row => row.outcome === 'all' && row.label !== 'COMBINED');
  const slow = rows.filter(row => row.label.includes('test_slow'));
  assert.ok(slow.length > 0, output);
  const ended = Math.floor(Number(await readFile(join(dir, 'ended'), 'utf8')));
  // The test runs once for each user, and the file has the time of the last one.
  assert.ok(Math.abs(Math.max(...slow.map(row => row.timestamp)) - ended) <= 2, JSON.stringify({ended, rows:rows.map(row => [row.label, row.timestamp])}));
});

// Bug: a case that early sending left out was written with the start of the suite.
test('a pytest case that was not sent early has the time of the report', {skip:!pytest && 'Set MINIPERF_TEST_PYTEST'}, async t => {
  // The broken line ends the early sending. The rest is only in the report.
  const suite = await pytestSuite(t, `
def test_early():
    pass

def test_breaks():
    import miniperf_live_cases
    with open(miniperf_live_cases.PATH, 'a') as stream:
        stream.write('broken\\n')
`);
  let released;
  const live = await run('pytest', suite.dir, {script:suite.script}, {}, async ({events, check}) => {
    await until(check, () => cases(events).length === 1);
    while (!await exists(suite.waiting)) await new Promise(resolve => setTimeout(resolve, 20));
    await check();
    await new Promise(resolve => setTimeout(resolve, 1500));
    released = Date.now();
    await writeFile(suite.release, '');
  });
  assert.equal(live.error, undefined);
  assert.deepEqual(cases(live.events).map(event => [event.label.split('::test_')[1], event.timestampMs >= released, event.timestampAtEnd]),
    [['early', false, true], ['breaks', true, true], ['slow', true, true]]);
});
