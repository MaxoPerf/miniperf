import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SlotMetrics } from '../dist/executors/functional/playwright-metrics.js';
import { functionalExecutors } from '../dist/executors/functional.js';
import { RunCriteria } from '../dist/run-criteria.js';

test('sidecars match complete records inside each slot and attempt', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pw-slots-'));
  const append = (slot, text) => appendFile(join(dir, '.maxoperf-netmetrics.pw-' + slot + '.jsonl'), text);
  const line = (slot, status) => JSON.stringify({slot:String(slot), ordinal:0, status, connectTime:0, latency:null, byteCount:10});
  const reader = new SlotMetrics(dir);
  try {
    await append(0, line(0, 301) + '\n');
    reader.begin(0); reader.begin(1);
    await append(0, line(0, 404).slice(0, 15));
    await append(1, line(1, 202) + '\n');
    assert.deepEqual(reader.end(1), {responseCode:'202',connectMs:0,bytes:10});
    await append(0, line(0, 404).slice(15) + '\n');
    assert.deepEqual(reader.end(0), {responseCode:'404',connectMs:0,bytes:10});
    reader.begin(0);
    await append(0, line(0, 501));
    assert.equal(reader.end(0), undefined);
    reader.begin(0);
    await append(0, '\n' + line(0, 204) + '\n');
    assert.equal(reader.end(0).responseCode,'204');
    reader.begin(0);
    assert.equal(reader.end(0), undefined);
    reader.begin(0);
    await append(0, line(1, 419) + '\n');
    assert.equal(reader.end(0), undefined);
    reader.begin(0);
    await append(0, line(0, 418) + '\n' + line(0, 200) + '\n');
    assert.equal(reader.end(0), undefined);
  } finally { await rm(dir, {recursive:true,force:true}); }
});

test('native two-worker navigation metrics keep the functional verdict and HTTP observation independent', {
  skip:!process.env.MINIPERF_TEST_PLAYWRIGHT && 'Set MINIPERF_TEST_PLAYWRIGHT and NODE_PATH for native browser tests',
}, async () => {
  const server = createServer((req,res) => {
    const status = req.url === '/expected' ? 404 : 201;
    res.writeHead(status, {'content-type':'text/plain',connection:'close'});
    res.end(status === 404 ? 'expected absence' : 'created');
  });
  await new Promise(done => server.listen(0,'127.0.0.1',done));
  const root = await mkdtemp(join(tmpdir(), 'pw-network-'));
  const endpoint = 'http://127.0.0.1:' + server.address().port;
  const events = [];
  const ctx = {signal:new AbortController().signal,emit:async e => events.push(e),reportFailure(){}};
  try {
    await writeFile(join(root,'playwright.config.cjs'), 'module.exports = {workers:2, retries:0};');
    const workers = join(root,'workers.jsonl');
    const header = "const {test, expect} = require('@playwright/test');\n" +
      `test.beforeEach(({}, info) => { require('node:fs').appendFileSync(${JSON.stringify(workers)}, JSON.stringify([info.title,info.parallelIndex,info.workerIndex])+'\\n') });\n`;
    await writeFile(join(root,'a.spec.cjs'), header +
      `test('expected absence', async ({page}) => {const r = await page.goto('${endpoint}/expected'); expect(await r.text()).toBe('expected absence')});\n` +
      "test('browserless failure', () => expect(1).toBe(2));\n" +
      `test('after restart', async ({page}) => {const r = await page.goto('${endpoint}/created'); expect(await r.text()).toBe('created')});\n`);
    await writeFile(join(root,'b.spec.cjs'), header +
      `test('other slot', async ({page}) => {const r = await page.goto('${endpoint}/created'); expect(await r.text()).toBe('created')});\n` +
      "test('browserless pass', () => expect(1).toBe(1));\n");
    const instance = await functionalExecutors.playwright.create({scenario:{script:'.'},scenarioName:'net', projectDir:root,
      captureErrorBodies:false, moduleSettings:{command:process.env.MINIPERF_TEST_PLAYWRIGHT}}, ctx);
    try {
      await instance.prepare(ctx); await instance.startup(ctx);
      await assert.rejects(async () => {while (!await instance.check(ctx)) await new Promise(done => setTimeout(done,25));}, /playwright exited 1/);
    } finally { await instance.shutdown(ctx); await instance.postProcess(ctx); }
    const identities = new Map((await readFile(workers,'utf8')).trim().split('\n').map(line => {
      const [label,slot,worker] = JSON.parse(line);
      return [label,{slot,worker}];
    }));
    assert.notEqual(identities.get('expected absence').slot, identities.get('other slot').slot);
    assert.deepEqual(identities.get('browserless failure'),identities.get('expected absence'));
    assert.equal(identities.get('after restart').slot,identities.get('expected absence').slot);
    assert.notEqual(identities.get('after restart').worker,identities.get('expected absence').worker);
    const tx = events.filter(e => e.kind === 'observation' && e.sampleKind === 'transaction');
    assert.equal(tx.length,5, JSON.stringify(events));
    for (const [label,code] of [['expected absence','404'],['other slot','201'],['after restart','201']]) {
      const row = tx.find(item => item.label === label);
      assert.equal(row.outcome,'passed');
      assert.equal(row.responseCode,code,label);
      assert.ok(row.bytes > 0,label);
      assert.ok(row.latencyMs >= 0,label);
      assert.ok(row.connectMs === undefined || row.connectMs >= 0,label);
      assert.equal(row.verdictCode,undefined);
    }
    for (const [label,code] of [['browserless pass','200'],['browserless failure','500']]) {
      const row = tx.find(item => item.label === label);
      assert.equal(row.verdictCode,code,label);
      for (const field of ['responseCode','bytes','latencyMs','connectMs']) assert.equal(row[field],undefined);
    }
    assert.equal(events.filter(e => e.kind === 'failed-exchange').length,0);
    const criteria = new RunCriteria({executions:[],reporting:[],services:[{module:'passfail',criteria:[
      'rc404>0','rc200>0','rc500>0','rc201>1','fail>1']}]},()=>{});
    for (const row of tx) criteria.add(row);
    assert.throws(() => criteria.finish(), /rc404/);
    assert.deepEqual(criteria.reports().map(row => row.triggered), [true,true,true,true,false]);
    if (process.env.MINIPERF_QUALIFICATION_RECEIPT) {
      await writeFile(process.env.MINIPERF_QUALIFICATION_RECEIPT,JSON.stringify(tx.map(
        ({label,outcome,elapsedMs,responseCode,verdictCode,bytes,latencyMs,connectMs}) =>
          ({label,...identities.get(label),outcome,elapsedMs,responseCode,verdictCode,bytes,latencyMs,connectMs})),null,2)+'\n');
    }
  } finally { await rm(root,{recursive:true,force:true}); await new Promise(done => server.close(done)); }
});

test('a runner preload can append its reporter alongside JSON, metrics and case isolation', {
  skip:!process.env.MINIPERF_TEST_PLAYWRIGHT,timeout:60000,
},async t=>{
  const {execFile}=await import('node:child_process');
  const {promisify}=await import('node:util');
  const {fileURLToPath}=await import('node:url');
  const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
  const root=await mkdtemp(join(tmpdir(),'pw-reporters-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(join(root,'case.spec.cjs'),`
    const {test}=require('@playwright/test');
    test('Checkout',async()=>{await test.step('Open cart',async()=>{});});
  `);
  const preload=join(root,'preload.cjs');
  await writeFile(preload,`
    if(process.argv.includes('test')&&!process.argv.includes('--list')){
      const index=process.argv.indexOf('--reporter');
      if(index<0)throw Error('Missing appendable reporter list');
      process.argv[index+1]+=','+process.env.RECORDING_REPORTER;
    }
  `);
  const reporter=join(root,'recording.cjs');
  await writeFile(reporter,`
    module.exports=class {
      onStepEnd(test,result,step){
        if(step.category==='test.step')require('node:fs').appendFileSync(process.env.WITNESS,JSON.stringify([test.title,result.parallelIndex,step.title])+'\\n');
      }
    };
  `);
  for(const key of ['caseIsolation','case-isolation']){
    const isolated=key==='case-isolation';
    const file=join(root,key+'.json'),witness=file+'.jsonl';
    await writeFile(file,JSON.stringify({settings:{artifactsDir:key,captureErrorBodies:false},
      modules:{playwright:{command:process.env.MINIPERF_TEST_PLAYWRIGHT,[key]:isolated}},
      execution:[{executor:'playwright',scenario:'cart'}],scenarios:{cart:{script:'case.spec.cjs',reportGranularity:'test'}}}));
    await promisify(execFile)(process.execPath,[cli,'-n',file],{cwd:root,env:{...process.env,HOME:root,
      NODE_OPTIONS:'--require '+JSON.stringify(preload),RECORDING_REPORTER:reporter,WITNESS:witness},timeout:25000});
    assert.deepEqual(JSON.parse(await readFile(witness,'utf8')),['Checkout',0,'Open cart']);
    const rows=(await readFile(join(root,key,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
    assert.equal(rows.find(r=>r.label==='Checkout'&&r.outcome==='all')?.succ,1);
  }
});

test('native managed report directory takes precedence over the old runner variable',async t=>{
  const {managedNetworkDirectory}=await import('../dist/executors/functional/playwright-metrics.js');
  const saved={...process.env};
  t.after(()=>{for(const key of ['MINIPERF_PLAYWRIGHT_REPORT_DIR','TAURUS_PWREPORT_DIR']){
    if(saved[key]===undefined)delete process.env[key];else process.env[key]=saved[key];
  }});
  process.env.TAURUS_PWREPORT_DIR='/legacy';
  process.env.MINIPERF_PLAYWRIGHT_REPORT_DIR='/native';
  assert.equal(managedNetworkDirectory(),'/native');
  delete process.env.MINIPERF_PLAYWRIGHT_REPORT_DIR;
  assert.equal(managedNetworkDirectory(),'/legacy');
});
