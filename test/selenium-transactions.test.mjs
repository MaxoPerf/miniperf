// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { readEvidence } from '../dist/evidence.js';
import { summarizeKpiRows } from '../dist/kpi-rows.js';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const fixture = fileURLToPath(new URL('./fixtures/selenium-transaction-outcomes.yml', import.meta.url));
const {MINIPERF_TEST_SELENIUM_PYTEST: pytest, MINIPERF_TEST_CHROME: chrome, MINIPERF_TEST_CHROMEDRIVER: driver} = process.env;
const skip = !(pytest && chrome && driver) && 'requires matched Chrome and driver plus pytest with Selenium';

test('Selenium CLI measures request transactions and preserves unsegmented script results', {skip, timeout: 240_000}, async t => {
  const visits = [];
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'text/html');
    if (!['/start', '/validation', '/finish', '/legacy'].includes(req.url)) return res.writeHead(204).end();
    visits.push(req.url);
    if (req.url === '/validation') {
      // Only the failing transaction occupies this slow population.
      setTimeout(() => res.writeHead(503).end('<title>Invalid</title>validation unavailable'), 1500);
    } else res.end('<title>' + ({'/start':'Start', '/finish':'Finished', '/legacy':'Legacy'})[req.url] + '</title>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const dir = await mkdtemp(join(tmpdir(), 'miniperf-selenium-transactions-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const origin = 'http://127.0.0.1:' + server.address().port;
  await writeFile(join(dir,'test_legacy.py'), `import os
from selenium import webdriver
from selenium.webdriver.chrome.service import Service

def test_native():
    options = webdriver.ChromeOptions()
    options.binary_location = os.environ['MINIPERF_TEST_CHROME']
    for flag in ('--headless=new','--disable-dev-shm-usage','--disable-gpu','--no-sandbox'):
        options.add_argument(flag)
    with webdriver.Chrome(service=Service(os.environ['MINIPERF_TEST_CHROMEDRIVER']), options=options) as browser:
        browser.get(os.environ['JOURNEY_ORIGIN'] + '/legacy')
        assert browser.title == 'Legacy'
`);
  await writeFile(join(dir,'legacy.yml'), 'execution: [{executor: selenium, scenario: checkout}]\nscenarios: {checkout: {script: test_legacy.py}}\n');
  async function run(name, config, overrides, expectedExit) {
    visits.length = 0;
    const out = join(dir,name);
    const args = [cli,'-n',config,'-o','settings.env.JOURNEY_ORIGIN='+origin,
      '-o','settings.artifacts-dir='+out,'-o','modules.selenium.command='+pytest,
      '-o','modules.selenium.headless=true','-o','modules.selenium.noSandbox=true',
      '-o','modules.selenium.chromeBinary='+chrome,'-o','modules.selenium.driverPath='+driver,
      ...overrides.flatMap(option => ['-o',option])];
    let exit = 0;
    try { await exec(process.execPath,args,{cwd:dir,env:{...process.env,HOME:dir},timeout:65_000}); }
    catch (error) { exit = error.code; }
    assert.equal(exit,expectedExit,await readFile(join(out,'miniperf.log'),'utf8'));
    const rows = (await readFile(join(out,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
    const labels = rows.filter(row => row.outcome === 'all' && row.label !== 'COMBINED').map(row => [row.label,row.count,row.succ,row.fail]);
    const evidenceFile = (await readdir(out)).find(file => file.startsWith('maxoperf-error-bodies.'));
    const evidence = evidenceFile ? readEvidence(join(out,evidenceFile)) : [];
    return {rows, labels, evidence};
  }
  const continued = await run('continue',fixture,['settings.captureErrorBodies=true'],1);
  assert.deepEqual(visits,['/start','/validation','/finish']);
  assert.deepEqual(continued.labels.sort(),[['Finish',1,1,0],['Open',1,1,0],['Validate',1,0,1]]);
  const population = outcome => summarizeKpiRows(continued.rows,{scenarioId:'checkout',outcome});
  assert.equal(population('all').count,3);
  assert.equal(population('passed').count,2);
  assert.equal(population('failed_assertion').count,1);
  const successful = continued.rows.filter(row => row.label !== 'COMBINED' && row.outcome === 'passed');
  const failed = continued.rows.find(row => row.label === 'Validate' && row.outcome === 'failed_assertion');
  assert.ok(failed.sum_rt_ms >= 1500, 'failed timing includes the delayed HTTP response');
  assert.ok(successful.every(row => row.sum_rt_ms > 0));
  assert.equal(population('passed').maxRtMs,Math.max(...successful.map(row => row.max_rt_ms)));
  const passedHistogram = {};
  for (const row of successful) for (const [ms, count] of Object.entries(row.rt_hist)) {
    passedHistogram[ms] = (passedHistogram[ms] ?? 0) + count;
  }
  assert.deepEqual(population('passed').rtHist,passedHistogram);
  assert.equal(population('passed').p95Ms,Math.max(...Object.keys(passedHistogram).map(Number)));
  const validation = continued.evidence.filter(sample => sample.request.url.endsWith('/validation'));
  assert.ok(validation.length > 0);
  assert.ok(validation.every(sample => sample.sample_label === 'Validate' && sample.response_code === '503'));
  assert.ok(validation.some(sample => sample.response.body_text?.includes('validation unavailable')));
  const stopped = await run('stop',fixture,['scenarios.checkout.skip-on-failure=true','settings.captureErrorBodies=false',
    'scenarios.checkout.variables.pageLabel=Open','scenarios.checkout.requests.0.label=${pageLabel}'],1);
  assert.deepEqual(visits,['/start','/validation']);
  assert.deepEqual(stopped.labels.sort(),[['Open',1,1,0],['Validate',1,0,1]]);
  assert.deepEqual(stopped.evidence,[]);
  const inherited = await run('inherited',fixture,['modules.apiritif.skipOnFailure=true'],1);
  assert.deepEqual(visits,['/start','/validation']);
  assert.deepEqual(inherited.labels.sort(),stopped.labels);
  const resumed = await run('resumed',fixture,['modules.apiritif.skip-on-failure=true','scenarios.checkout.skipOnFailure=false'],1);
  assert.deepEqual(visits,['/start','/validation','/finish']);
  assert.deepEqual(resumed.labels.sort(),continued.labels);
  const script = await run('script',join(dir,'legacy.yml'),[],0);
  assert.deepEqual(visits,['/legacy']);
  assert.deepEqual(script.labels,[['test_legacy::test_native',1,1,0]]);
});

test('transaction results retain repeated labels and leave requests outside timed intervals unattributed', async t => {
  const {readSeleniumTransactions,seleniumRequestLabel} = await import('../dist/executors/functional/selenium-results.js');
  const dir = await mkdtemp(join(tmpdir(),'selenium-transaction-reader-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const path = join(dir,'transactions.ldjson');
  const item = (index,start,end) => ({index,start,end,elapsed:end-start,label:'Repeat',error:null,assertion:false});
  const rows = [item(0,100,110),item(1,111,125)];
  await writeFile(path,rows.map(row => JSON.stringify(row)).join('\n')+'\n');
  const cases = await readSeleniumTransactions(path,['Repeat','Repeat'],true);
  assert.deepEqual(cases.map(row => [row.label,row.elapsedMs]),[['Repeat',10],['Repeat',14]]);
  assert.equal(seleniumRequestLabel(cases,100),'Repeat');
  assert.equal(seleniumRequestLabel(cases,110.5),null);
  assert.equal(seleniumRequestLabel(cases,125),null);
  await assert.rejects(readSeleniumTransactions(path,['Repeat','Repeat','missing'],true),/Incomplete/);
  await assert.rejects(readSeleniumTransactions(path,['mismatch','Repeat'],true),/Invalid/);
  await writeFile(path,JSON.stringify(rows[0])+'\n{"index":1');
  const interrupted = await readSeleniumTransactions(path,['Repeat','Repeat'],false);
  assert.deepEqual(interrupted.map(row => row.elapsedMs),[10]);
});
