// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {startShop} from '../examples/ai/flow-control/shop.mjs';

const cli = fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const read = path => readFile(new URL('../'+path,import.meta.url),'utf8');

// feature: errorCodes/RUNTIME_AI_CONTROL_PASSED
test('the guide runs the downloaded example, distinguishes false from failure and skips the other POST', {timeout:60000}, async t => {
  const source = await read('examples/ai/flow-control/branch.yaml');
  const guide = await read('site/guides/http-decisions.md');
  assert.ok(guide.includes(source.trim()), 'the copyable guide must run the same YAML as the download');
  const shop = await startShop();
  t.after(shop.close);
  const cwd = await mkdtemp(join(tmpdir(),'control-guide-'));
  t.after(() => rm(cwd,{recursive:true,force:true}));
  const run = (...args) => promisify(execFile)(process.execPath,[cli,...args],{cwd,timeout:10000});
  const file = 'branch.yaml';
  const command = guide.split('\n').find(line => line.startsWith('miniperf run branch.yaml '));
  const args = command.replace('http://127.0.0.1:41421',shop.origin).split(/\s+/).slice(1);
  await writeFile(join(cwd,file),source.replaceAll('http://127.0.0.1:41421',shop.origin));
  const plan = JSON.parse((await run('plan',file,'--explain','--json')).stdout);
  assert.equal(plan.scenarios[0].runtimeAI.peakDemand,1);
  await run('compile',file);
  await assert.rejects(run('run',file,'--frozen','--strict-replay'),/Strict replay/);
  assert.deepEqual(shop.effects,[]);
  for (const [index,answer] of [false,false,true].entries()) {
    const {stdout} = await run(...args,'--output','out-'+index);
    assert.ok(stdout.includes('attempt 1') && stdout.includes('value '+answer),stdout);
    assert.match(stdout,/RUNTIME_AI_CONTROL_PASSED/);
    assert.ok(stdout.includes('skipped '+(answer?'else':'then')),stdout);
  }
  assert.deepEqual(shop.effects,['notify','notify','receipt']);
});

// These are the diagnostics a client may read after a failed visit, including
// native browser errors that happen before the first usable observation.
// integration feature: errorCodes/RUNTIME_AI_BROWSER_FAILED errorCodes/RUNTIME_AI_CONTROL_FAILED errorCodes/RUNTIME_AI_INVALID_RESPONSE
// integration feature: errorCodes/RUNTIME_AI_PAGE_SNAPSHOT_FAILED errorCodes/RUNTIME_AI_SCREENSHOT_FAILED errorCodes/RUNTIME_AI_MASK_OVERLAY_FAILED
test('offline inspection preserves failed control diagnostics and links each one to recovery guidance', async () => {
  const {inspectControlReceipts} = await import('@maxoperf/miniperf');
  const {describeReceipt} = await import('../dist/terminal/report.js');
  const errors = await read('docs/errors.md');
  for (const reason of ['BROWSER_FAILED','CONTROL_FAILED','INVALID_RESPONSE','PAGE_SNAPSHOT_FAILED',
    'SCREENSHOT_FAILED','MASK_OVERLAY_FAILED']) {
    const reasonCode = 'RUNTIME_AI_'+reason;
    const raw = {mode:'decide', event:'terminal', runId:'run', visitId:'visit', scenario:'shop', browser:'chrome',
      userId:1, iteration:1, path:'steps[1]', loop:[], attempt:0, outcome:'operational_failure', reasonCode,
      chargeStatus:'unbilled', decisions:0, aiMs:0, actionMs:0, bodyCount:0, skippedSlots:[], response:'private'};
    const [receipt] = inspectControlReceipts(JSON.stringify(raw)+'\n').receipts;
    const text = describeReceipt(receipt);
    assert.ok(text.includes(reasonCode) && text.includes('operational_failure'),text);
    assert.doesNotMatch(text,/private|value false/);
    assert.ok(errors.includes('<a id="'+reasonCode.toLowerCase()+'"></a>`'+reasonCode+'`'),reasonCode);
  }
});

test('the native example compiles after adding only the documented HTTP driver', {timeout:30000}, async t => {
  const {compileJourney} = await import('@maxoperf/miniperf');
  const cwd = await mkdtemp(join(tmpdir(),'control-native-guide-'));
  t.after(() => rm(cwd,{recursive:true,force:true}));
  const yaml = await read('examples/ai/flow-control/branch.yaml');
  for (const driver of ['k6','jmeter','gatling','locust']) {
    const file = join(cwd,driver+'.yaml');
    await writeFile(file,yaml.replace('executor: http','executor: http, driver: '+driver));
    await compileJourney(file,{signal:t.signal});
  }
});
