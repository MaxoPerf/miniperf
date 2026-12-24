// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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
const {MINIPERF_TEST_FIREFOX: firefox, MINIPERF_TEST_GECKODRIVER: gecko} = process.env;
const browsers = [
  {browser: 'Chrome', skip, settings: {chromeBinary: chrome, driverPath: driver, noSandbox: true}},
  {browser: 'Firefox', skip: !(pytest && firefox && gecko) && 'requires Firefox and geckodriver plus pytest with Selenium',
    settings: {firefoxBinary: firefox, geckodriverPath: gecko}},
];

// macOS hosts provide genuine Safari and must enable Remote Automation.
const bookingBrowsers = [...browsers];
if (process.platform === 'darwin') bookingBrowsers.push({browser: 'Safari', skip: !pytest, settings: {}});

for (const {browser, skip, settings} of bookingBrowsers) test(`${browser}: unchanged generated journey waits for the server and submits values from the page`, {skip, timeout: 120_000}, async t => {
  const submitted = [];
  let checks = 0;
  let confirmations = 0;
  let release = true;
  let browserAgent;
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
      browserAgent = req.headers['user-agent'];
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
    '-o', 'scenarios.booking.browser=' + browser, '-o', 'modules.selenium.headless=' + (browser !== 'Safari'),
    ...Object.entries(settings).flatMap(([key, value]) => ['-o', `modules.selenium.${key}=${value}`])],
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
  if (browser === 'Safari') assert.match(browserAgent, /Version\/[\d.]+ Safari\//);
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

// integration feature: stepActions/storeString
test('generated Selenium accepts only supported action fields and variable initializers', async () => {
  const {seleniumScenario} = await import('../dist/executors/functional/selenium-actions.js');
  const scenario = action => ({requests: [{actions: [action]}]});
  const store = {type: 'storeEval', param: 'data', value: 'document.title'};
  assert.deepEqual(seleniumScenario(scenario(store)).transactions[0].actions,
    [{kind: 'storeEval', variable: 'data', value: 'document.title'}]);
  for (const action of [
    {...store, param: 'a.b'},
    {type: 'hostAssertion', param: 'id', value: null},
    {type: 'click', locators: [{script: 'expression'}]},
    {type: 'storeString', param: 'a.b', value: 'invalid destination'},
    {type: 'waitFor', locators: [{id: 'target'}], param: 'unknown'},
    {type: 'select', locators: [{css: '#city'}], param: 'London', actionId: 'untracked'},
  ]) assert.throws(() => seleniumScenario(scenario(action)), /Selenium/);
  const base = scenario('assertTitle(title)');
  assert.throws(() => seleniumScenario({...base, variables: {x: '${unbound}'}}), /variables/);
  assert.equal(seleniumScenario({...base, browser: 'Firefox'}).browser, 'firefox');
  assert.equal(seleniumScenario({...base, browser: 'Safari'}).browser, 'safari');
  assert.throws(() => seleniumScenario({...base, browser: 'webkit'}), /Chrome, Firefox and Safari/);
  for (const capabilities of [{browserName:'chrome'}, {'moz:firefoxOptions':{}}, {'goog:chromeOptions':{}}, {'safari:useTechnologyPreview':true}])
    assert.throws(() => seleniumScenario({...base, browser: 'safari', capabilities}), /Safari/);
});

test('generated Safari refuses incompatible hosts and options before launching a worker', async t => {
  const {functionalExecutors} = await import('../dist/executors/functional.js');
  const create = (moduleSettings = {}, concurrency = 1) => functionalExecutors.selenium.create({
    scenario: {browser:'Safari', requests:['http://localhost/']}, moduleSettings, settings: {concurrency}
  }, {signal:t.signal});
  for (const iterations of [1, 2]) {
    const scenario={browser:'Safari', requests:['http://localhost/'], capabilities:{browserName:'chrome'}};
    await assert.rejects(functionalExecutors.selenium.create({scenario,settings:{iterations}},{signal:t.signal}), /Safari capability/);
  }
  await assert.rejects(create({}, 2), /Safari.*one user/);
  for (const moduleSettings of [{headless:true}, {noSandbox:true}, {driverPath:'/other'}, {chromeBinary:'other'}, {geckodriverPath:'other'}])
    await assert.rejects(create(moduleSettings), /Safari.*(headless|noSandbox|driverPath|chromeBinary|geckodriverPath)/);
  if (process.platform !== 'darwin') await assert.rejects(create(), /Safari.*macOS.*safaridriver/);
});

// feature: stepActions/contextClick stepActions/mouseDown stepActions/mouseUp stepActions/mouseOver
// feature: stepActions/mouseOut stepActions/keys
for (const {browser,skip,settings} of browsers) test(`${browser}: native pointer, keyboard, pause and submit actions retain the browser transaction`, {skip,timeout:120_000}, async t=>{
  const received=[];
  const server=createServer((req,res)=>{
    const url=new URL(req.url,'http://localhost');
    res.setHeader('content-type','text/html');
    if(url.pathname==='/done'){
      received.push(Object.fromEntries(url.searchParams));
      res.end('<title>Submitted</title>');
    } else res.end(`<title>Pointer test</title><form action="/done"><input id="field" name="text" value="a">
      <div id="pad" style="width:200px;height:120px">Events</div>
      <input id="events" name="events" type="hidden"><input id="pause" name="pause" type="hidden">
      <button id="submit">Submit</button></form>
      <script>
      const pad=document.getElementById('pad'), events=document.getElementById('events');
      for (const kind of ['dblclick','contextmenu','mouseup','mousedown','mousemove']) {
        pad.addEventListener(kind,evt=>{events.value+=kind+' '; if(kind==='contextmenu')evt.preventDefault()});
      }
      document.querySelector('#field').addEventListener('keydown',()=>window.started=performance.now());
      document.querySelector('form').addEventListener('submit',()=>document.getElementById('pause').value=performance.now()-window.started);
      </script>`);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const dir=await mkdtemp(join(tmpdir(),'miniperf-browser-gestures-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const config=join(dir,'input.json'),artifacts=join(dir,'out');
  await writeFile(config,JSON.stringify({settings:{'artifacts-dir':artifacts},execution:[{executor:'selenium',scenario:'pointer'}],
    modules:{selenium:{command:pytest,headless:true,...settings}},
    scenarios:{pointer:{browser,requests:[{label:'Canvas input',url:'http://127.0.0.1:'+server.address().port,actions:[
      'mouseOverByID(pad)',{type:'mouseMove',locators:[{id:'pad'}]},'mouseDownByID(pad)','mouseUpByID(pad)',
      'doubleClickByID(pad)','contextClickByID(pad)','mouseOutByID(pad)',
      {type:'keys',locators:[{id:'field'}],param:'bc'},{'keysByID(field)':'KEY_BACKSPACE'},
      // Firefox returns from submit before the next page loads, so the title read follows a pause.
      'pauseFor(150ms)',{type:'submit',locators:[{id:'submit'}]},'pauseFor(1s)','assertTitle(Submitted)']}]}}}));
  await exec(process.execPath,[cli,'-n',config],{cwd:dir,env:{...process.env,HOME:dir},timeout:60_000});
  assert.equal(received.length,1);
  assert.equal(received[0].text,'ab');
  assert.ok(Number(received[0].pause)>=140);
  for(const name of ['dblclick','contextmenu','mouseup','mousedown','mousemove']) assert.ok(received[0].events.includes(name));
  const rows=(await readFile(join(artifacts,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
  const transactions=rows.filter(row=>row.label==='Canvas input' && row.outcome==='all');
  assert.equal(transactions.reduce((sum,row)=>sum+row.succ,0),1);
  assert.equal(transactions.reduce((sum,row)=>sum+row.fail,0),0);
});

// Bug: separate Safari rows each passed the per-worker check and competed for the same Mac.
// Fix: check the whole resolved local schedule before running any services.
test('Safari plan enforces one WebDriver session while allowing serial rows', async () => {
  const {compilePlan} = await import('../dist/plan.js');
  const {resolveBuiltinPlan} = await import('../dist/session.js');
  const plan = (local, concurrency = 1, provisioning = 'local') => {
    const config = {provisioning, modules:{local, ui:{class:'vendor.modules.SeleniumExecutor'}},
      execution:[{executor:'selenium', scenario:'booking'}, {executor:'ui', scenario:'booking', concurrency}],
      scenarios:{booking:{browser:'Safari', requests:['http://localhost/']}}};
    return resolveBuiltinPlan(compilePlan(config),config);
  };
  for (const local of [{},{capacity:2}]) assert.throws(() => plan(local), /Safari.*capacity/);
  assert.throws(() => plan({capacity:1}, {local:2}), /Safari.*one user/);
  assert.equal(plan({capacity:1}).executions.length,2);
  assert.equal(plan({sequential:true}).capacity,1);
  assert.equal(plan({},1,'cloud').executions.length,2);
});
