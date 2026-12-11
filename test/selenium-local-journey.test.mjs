import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const journey = fileURLToPath(new URL('./fixtures/selenium-local-journey.yml', import.meta.url));
const {MINIPERF_TEST_SELENIUM_PYTEST: pytest, MINIPERF_TEST_CHROME: chrome, MINIPERF_TEST_CHROMEDRIVER: driver} = process.env;
const skip = !(pytest && chrome && driver) && 'requires matched Chrome and driver plus pytest with Selenium';

test('unchanged generated journey waits for the server and submits values from the page', {skip, timeout: 120_000}, async t => {
  const submitted = [];
  let checks = 0;
  let confirmations = 0;
  let release = true;
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    res.setHeader('content-type', 'text/html; charset=utf-8');
    if (url.pathname === '/check') {
      checks++;
      // The control stays disabled through the first polling interval.
      setTimeout(() => res.end(release ? 'approved' : 'held'), 650);
    } else if (url.pathname === '/book') {
      submitted.push(Object.fromEntries(url.searchParams));
      // A loaded confirmation URL can still be waiting for its booking record.
      res.end(`<title>Confirming</title><main></main><script>
        fetch('/reservation').then(response => response.text()).then(code => {
          document.title = 'Booked';
          const result = document.createElement('div');
          result.id = 'result';
          result.textContent = code;
          document.querySelector('main').append(result);
        });
      </script>`);
    } else if (url.pathname === '/reservation') {
      confirmations++;
      setTimeout(() => res.end('B-417'), 650);
    } else if (url.pathname === '/') {
      res.end(`<title>Trip</title><span id="traveller">O'Brien</span>
        <form action="/book"><input name="code" value="B-417">
        <input id="memo" name="memo"><select name="destination">
        <option value="other">Other</option><option value="DUB">O'Brien</option></select>
        <span id="pending">Awaiting approval</span><button type="button" id="check">Check</button>
        <button id="send" disabled>Book</button></form>
        <script>document.getElementById('check').onclick = async () => {
          if (await (await fetch('/check')).text() === 'approved') {
            document.getElementById('pending').hidden = true;
            document.getElementById('send').disabled = false;
          }
        };</script>`);
    } else {
      res.writeHead(204).end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const dir = await mkdtemp(join(tmpdir(), 'miniperf-chrome-journey-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const run = name => exec(process.execPath, [cli, '-n', journey,
    '-o', 'settings.env.JOURNEY_ORIGIN=http://127.0.0.1:' + server.address().port,
    '-o', 'settings.artifacts-dir=' + join(dir, name),
    '-o', 'modules.selenium.command=' + pytest,
    '-o', 'modules.selenium.chromeBinary=' + chrome,
    '-o', 'modules.selenium.driverPath=' + driver,
    '-o', 'modules.selenium.headless=true', '-o', 'modules.selenium.noSandbox=true'],
    {cwd: dir, env: {...process.env, HOME: dir}, timeout: 55_000});
  async function checkKpi(name, passed) {
    const rows = (await readFile(join(dir, name, 'maxoperf-kpis.ldjson'), 'utf8')).trim().split('\n').map(JSON.parse);
    const outcomes = rows.filter(row => row.outcome === 'all' && row.label !== 'COMBINED')
      .map(row => [row.label, row.count, row.succ, row.fail]).sort();
    assert.deepEqual(outcomes, ['Book a trip', 'Confirm'].map(label => [label, 1, passed ? 1 : 0, passed ? 0 : 1]));
  }
  async function diagnostic(name, error) {
    // Limit diagnostics to native exception types, generated script locations and fixture counters.
    const log = await readFile(join(dir, name, 'miniperf.log'), 'utf8').catch(() => '');
    const native = new Set(log.match(/test_generated\.py:\d+/g) ?? []);
    for (const match of log.matchAll(/(?:^E\s+|:\d+:\s+)(?:[\w.]+\.)?([A-Z]\w*(?:Error|Exception))(?:: (Selenium (?:title|element) assertion failed))?/gm)) {
      native.add(match[2] ?? match[1]);
      native.add(match[1]);
    }
    return `${name} journey exited ${error.code ?? error.signal}, checks=${checks}, submissions=${submitted.length}, confirmations=${confirmations}, native=${[...native].slice(-12).join(', ') || 'unavailable'}`;
  }
  try { await run('released'); }
  catch (error) { assert.fail(await diagnostic('released', error)); }
  await checkKpi('released', true);
  assert.equal(checks, 1);
  assert.equal(confirmations, 1);
  assert.deepEqual(submitted, [{code: 'B-417', memo: "Trip / O'Brien", destination: 'DUB'}]);
  release = false;
  let heldError;
  try { await run('held'); } catch (error) { heldError = error; }
  assert.ok(heldError, 'the held journey must fail');
  const heldDiagnostic = await diagnostic('held', heldError);
  assert.equal(heldError.code, 1, heldDiagnostic);
  assert.match(heldDiagnostic, /TimeoutException/, heldDiagnostic);
  await checkKpi('held', false);
  assert.equal(confirmations, 1);
  assert.equal(checks, 2);
  assert.equal(submitted.length, 1);
});

test('generated Selenium accepts only supported action fields and variable initializers', async () => {
  const {seleniumScenario} = await import('../dist/executors/functional/selenium-actions.js');
  const scenario = action => ({requests: [{actions: [action]}]});
  for (const action of [
    {type: 'storeEval', param: 'data', value: 'expression'},
    {type: 'hostAssertion', param: 'id', value: null},
    {type: 'click', locators: [{script: 'expression'}]},
    {type: 'storeString', param: 'a.b', value: 'invalid destination'},
    {type: 'waitFor', locators: [{id: 'target'}], param: 'unknown'},
    {type: 'select', locators: [{css: '#city'}], param: 'London', actionId: 'untracked'},
  ]) assert.throws(() => seleniumScenario(scenario(action)), /Selenium/);
  const base = scenario('assertTitle(title)');
  assert.throws(() => seleniumScenario({...base, variables: {x: '${unbound}'}}), /variables/);
  assert.throws(() => seleniumScenario({...base, browser: 'Firefox'}), /require Chrome/);
});
