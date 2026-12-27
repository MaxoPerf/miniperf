// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRunOutput} from '../dist/run-output.js';
import {redactResultText} from '../dist/ldjson.js';
import {shareableText} from '../dist/artifacts.js';

const observation = (timestampMs, extra = {}) => ({kind:'observation',timestampMs,timestamp:timestampMs,scenarioId:'s',scenarioRef:'s',
  executor:'apiritif',label:'cart',sampleKind:'transaction',outcome:'passed',elapsedMs:50,responseCode:'200',...extra});
const rows = async path => (await readFile(path,'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
async function produce(t, platform, events) {
  const dir = await mkdtemp(join(tmpdir(),'run-output-platform-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const output = await createRunOutput(dir,{captureErrorBodies:false},undefined,'r',false,false,undefined,platform);
  for (const event of events) await output.accept(event);
  await output.finish();
  return {dir,kpis:await rows(output.writer.kpiPath),errors:await rows(output.writer.errorPath)};
}
const withEnv = async (values, run) => {
  const before = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  Object.assign(process.env, values);
  try { return await run(); } finally { for (const [key, value] of Object.entries(before)) value === undefined ? delete process.env[key] : process.env[key] = value; }
};

const total = (kpis, executor) => kpis.find(item => item.executor === executor && item.label === 'cart' && item.outcome === 'all');

test('without the platform profile a row keeps what the tool reported',async t=>{
  const {kpis,errors} = await produce(t,false,[observation(1000,{executor:'siege',concurrency:3,partitionId:'p'}),
    observation(1100,{executor:'siege',outcome:'failed_assertion',responseCode:undefined})]);
  const row = total(kpis,'siege');
  assert.equal(row.count,2);
  for (const field of ['bytes','Latency','Connect']) assert.ok(!(field in row),field);
  assert.deepEqual(errors,[]);
});

test('with the platform profile every field is complete and a failed sample has an error row',async t=>{
  const {kpis,errors} = await produce(t,true,[
    observation(1000,{executor:'siege',concurrency:3,partitionId:'p',bytes:10}),
    observation(1100,{executor:'siege',outcome:'failed_assertion',responseCode:undefined}),
    observation(1200,{executor:'gatling',responseCode:undefined}),
  ]);
  const siege = total(kpis,'siege');
  assert.deepEqual([siege.concurrency,siege.bytes,siege.Latency,siege.Connect],[3,10,0,0]);
  const gatling = total(kpis,'gatling');
  assert.deepEqual([gatling.concurrency,gatling.bytes,gatling.Latency,gatling.Connect],[1,0,0,0]);
  const own = errors.filter(row => row.label === 'cart');
  assert.equal(own.length,1);
  assert.equal(own[0].responseMessage,'The tool reported a failed request without details');
});

test('named secrets are hidden in rows, errors, wall times, labels and messages',async t=>{
  const value = 'p@ss word';
  await withEnv({MINIPERF_REDACT_ENV:'FIXTURE_PASS',FIXTURE_PASS:value,MINIPERF_RESULT_PROFILE:'platform'},async()=>{
    const {dir,kpis,errors} = await produce(t,true,[
      observation(1000,{label:'user '+value,wallMs:80}),
      observation(1100,{label:'user '+value,outcome:'failed_assertion',responseCode:'500',
        error:{code:'E',message:'bad https://h.example/p%40ss%20word/x '+value}}),
    ]);
    const text = JSON.stringify([kpis,errors]) + await readFile(join(dir,'wall-times.ldjson'),'utf8');
    assert.ok(!text.includes(value) && !text.includes('p%40ss%20word') && !text.includes('p@ss'),text);
    assert.ok(text.includes('********'));
  });
});

test('result text keeps a path only on the platform, and artifacts always mask it',async()=>{
  const text = 'GET https://h.example/a/b?x=1 failed';
  assert.equal(redactResultText(text),'GET https://h.example/********?x=******** failed');
  assert.equal(shareableText(text),'GET https://h.example/********?x=******** failed');
  await withEnv({MINIPERF_RESULT_PROFILE:'platform'},()=>{
    assert.equal(redactResultText(text),'GET https://h.example/a/b?x=******** failed');
    assert.equal(shareableText(text),'GET https://h.example/********?x=******** failed');
  });
});
