// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const cli = process.env.MINIPERF_CONTROL_CLI ?? fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const installed = pathToFileURL(cli);
const { orderScenario } = await import(new URL('../examples/ai/flow-control/scenario-v1.mjs',installed));
const { startShop } = await import(new URL('../examples/ai/flow-control/shop.mjs',installed));
const { inspectControlReceipts, planJourney } = await import(new URL('./index.js',installed));
const browsers = ['k6-browser','playwright','selenium'];
const supported = ['k6','jmeter','locust','gatling',...browsers];
const drivers = process.env.MINIPERF_CONTROL_DRIVERS?.split(',') ?? supported;
assert.ok(drivers.every(driver => supported.includes(driver)) && new Set(drivers).size === drivers.length,
  'Select unique supported drivers with MINIPERF_CONTROL_DRIVERS');
const live = process.env.MINIPERF_LIVE_CONTROLS === 'codex';
if (live) assert.ok(process.env.LIVE_MODEL?.trim(),'Select a model for the live provider');

for (const driver of drivers) {
  test(driver + ' executes the versioned order scenario', {timeout:240000}, async t => {
    const shop = await startShop();
    t.after(shop.close);
    const cwd = await mkdtemp(join(tmpdir(),'order-'));
    t.after(() => rm(cwd,{recursive:true,force:true}));
    const run = (...args) => promisify(execFile)(process.execPath,[cli,...args],{cwd,timeout:180000,signal:t.signal});
    const browser = browsers.includes(driver);
    const {steps,events,visits,demand} = orderScenario(shop,browser);
    const execution = [{scenario:'shop',executor:browser?'browser':'http',driver}];
    const file = 'order.yaml';
    await writeFile(join(cwd,file),JSON.stringify({version:1,execution,scenarios:{shop:{steps}}}));
    const [plan] = planJourney(join(cwd,file),{explain:true});
    assert.equal(plan.runtimeAI.peakDemand,demand);
    await run('compile',file);
    assert.deepEqual(shop.events,[]);
    const provider = live ? ['--runtime-provider','codex','--runtime-model',process.env.LIVE_MODEL] :
      ['--runtime-provider','local','--runtime-model','fixture','--runtime-endpoint',shop.origin+'/v1'];
    await run('run',file,'--executor',driver,'--allow-generated','--frozen','--output','out','--json',...provider);
    assert.deepEqual(shop.events,events);
    const traces = (await readdir(join(cwd,'out'))).filter(name=>name.endsWith('.ai.ldjson'));
    assert.equal(traces.length,1);
    const {receipts} = inspectControlReceipts(await readFile(join(cwd,'out',traces[0]),'utf8'));
    assert.equal(receipts.length,visits.reduce((count,visit)=>count+visit.values.length+1,0));
    for (const visit of visits) {
      const index = steps.findIndex(step => step.id === visit.id);
      const rows = receipts.filter(row => row.path === `steps[${index}]`);
      const terminal = rows.at(-1);
      assert.deepEqual(rows.slice(0,-1).map(row=>[row.event,row.value]),visit.values.map(value=>['decision',value]),visit.id);
      assert.equal(terminal.event,'terminal');
      assert.equal(terminal.outcome,'passed');
      assert.deepEqual(terminal.skippedSlots,visit.skipped ?? []);
      assert.equal(terminal.bodyCount,visit.bodyCount ?? 0);
    }
  });
}
