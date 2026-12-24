// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {appendFile,mkdtemp,readFile,writeFile,readdir,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createReplayReader} from '../dist/executors/replay.js';

const example=resolve('examples/performance/functional-replay');
const input=await readFile(join(example,'cases.ldjson'),'utf8');
async function fixture(t,body=input){
  const dir=await mkdtemp(join(tmpdir(),'functional-replay-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'cases.ldjson'),body);
  const config={scenarioId:'scn-0000000001',scenarioName:'checkout',scenario:{},projectDir:dir,artifactsDir:dir,
    'data-file':'cases.ldjson','data-format':'functional-ldjson'};
  const events=[];
  const ctx={signal:new AbortController().signal,emit:event=>events.push(event)};
  return {dir,config,events,ctx};
}

test('load replay counts every row, skips skipped cases and isolates worker concurrency',async t=>{
  const {config,events,ctx}=await fixture(t,input.trimEnd());
  const reader=createReplayReader(config);
  await reader.poll(ctx,true);
  assert.equal(reader.seen,4);
  assert.deepEqual(events.map(e=>[e.label,e.timestampMs,e.elapsedMs,e.responseCode,e.concurrency]),[
    ['open_cart',1700000000000,125,'200',1],['checkout',1700000002000,125,'400',1],['receipt',1700000003000,125,'500',1]]);
  assert.ok(events[0].partitionId);
  assert.equal(events[0].partitionId,events[2].partitionId);
  assert.notEqual(events[0].partitionId,events[1].partitionId);
  assert.deepEqual(events.map(e=>e.outcome),['passed','failed_assertion','failed_error_code']);
});

test('functional replay selects nested transactions and protects captured extras',async t=>{
  const {config,events,ctx}=await fixture(t);
  const reader=createReplayReader({...config,functionalMode:true,captureErrorBodies:true});
  await reader.poll(ctx,true);
  assert.equal(reader.seen,4);
  const cases=events.filter(e=>e.kind==='functional-case');
  assert.deepEqual(cases.map(e=>[e.label,e.status]),[['open_cart','passed'],['later','skipped'],['confirm','failed'],['receipt','broken']]);
  assert.equal(cases[0].timestampMs,1700000000750);
  assert.equal(await readFile(cases[0].extras.requestBody,'utf8'),'café');
  assert.equal(cases[0].extras.responseBody,undefined);
  assert.equal(await readFile(cases[2].extras.responseBody,'utf8'),'declined');
  assert.equal(await readFile(cases[2].extras.requestCookiesRaw,'utf8'),'[REDACTED]');
  if(process.platform!=='win32')assert.equal((await stat(cases[0].extras.requestBody)).mode&0o777,0o600);
  assert.doesNotMatch(JSON.stringify(events),/demo=placeholder|declined/);
});

test('CLI replays functional YAML into JUnit with capture disabled',async t=>{
  const {dir}=await fixture(t);
  await writeFile(join(dir,'run.yml'),await readFile(join(example,'replay.yml')));
  const result=spawnSync(process.execPath,[resolve('dist/cli.js'),'-n','run.yml'],{cwd:dir,encoding:'utf8',env:{...process.env,HOME:dir}});
  assert.equal(result.status,0,result.stderr+result.stdout);
  assert.doesNotMatch(result.stdout+result.stderr,/undefined-scenario|no-script-or-requests/);
  const report=await readFile(join(dir,'checkout.xml'),'utf8');
  assert.match(report,/tests="4" errors="1" failures="1" skipped="1"/);
  assert.match(report,/name="confirm"/);
  assert.doesNotMatch(report,/name="checkout" time=|declined|placeholder/);
  assert.equal((await readdir(join(dir,'replay-output'))).some(file=>file.endsWith('.bin')),false);
});

test('tail buffers incomplete rows and preserves repeated transaction names in order',async t=>{
  const row=JSON.parse(input.split('\n')[2]);
  const confirm=row.subsamples[1].subsamples[0];
  row.subsamples.push({...confirm,status:'PASSED',extras:{}});
  const body=JSON.stringify(row);
  const {config,events,ctx,dir}=await fixture(t,body.slice(0,-8));
  const reader=createReplayReader({...config,functionalMode:true});
  await reader.poll(ctx);
  assert.equal(events.length,0);
  await appendFile(join(dir,'cases.ldjson'),body.slice(-8)+'\n');
  await reader.poll(ctx);
  assert.equal(reader.seen,1);
  assert.deepEqual(events.map(e=>[e.label,e.status]),[['confirm','failed'],['confirm','passed']]);
  assert.deepEqual(await readdir(dir),['cases.ldjson']);
});

test('rejects invalid siblings before creating artifacts or publishing events',async t=>{
  const row=JSON.parse(input.split('\n')[2]);
  row.subsamples.push({...row.subsamples[1].subsamples[0],duration:-1});
  const {config,events,ctx,dir}=await fixture(t,JSON.stringify(row));
  assert.throws(()=>createReplayReader({...config,'errors-file':'unrelated.xml'}),/errors-file/);
  await assert.rejects(createReplayReader({...config,functionalMode:true,captureErrorBodies:true}).poll(ctx,true),/Invalid functional/);
  assert.deepEqual(events,[]);
  assert.deepEqual(await readdir(dir),['cases.ldjson']);
});

test('CLI load replay with kebab-case keys emits the three recorded outcomes',async t=>{
  const {dir}=await fixture(t);
  const yaml=(await readFile(join(example,'replay.yml'),'utf8')).replace('functional-consolidator','consolidator')
    .replace('dataFile','data-file').replace('dataFormat','data-format');
  await writeFile(join(dir,'run.yml'),yaml);
  const result=spawnSync(process.execPath,[resolve('dist/cli.js'),'-n','run.yml'],{cwd:dir,encoding:'utf8',env:{...process.env,HOME:dir}});
  assert.equal(result.status,0,result.stderr+result.stdout);
  const rows=(await readFile(join(dir,'replay-output','maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(rows.filter(r=>r.label!=='COMBINED'&&r.outcome==='all').map(r=>[r.label,r.response_code_counts,r.fail]),
    [['open_cart',{'200':1},0],['checkout',{'400':1},1],['receipt',{'500':1},1]]);
});

test('captured UTF-8 fields are bounded, redacted and exclusive',async t=>{
  const row=JSON.parse(input.split('\n')[0]);
  row.extras={requestBody:'{"password":"never-save"}',responseBody:'é'.repeat(50000)};
  const {config,events,ctx}=await fixture(t,[row,row].map(r=>JSON.stringify(r)).join('\n'));
  await createReplayReader({...config,functionalMode:true,captureErrorBodies:true}).poll(ctx,true);
  assert.notEqual(events[0].extras.requestBody,events[1].extras.requestBody);
  assert.doesNotMatch(await readFile(events[0].extras.requestBody,'utf8'),/never-save/);
  assert.equal(await readFile(events[0].extras.responseBody,'utf8'),'é'.repeat(32768));
});
