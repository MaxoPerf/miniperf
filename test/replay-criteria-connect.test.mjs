// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {RunCriteria, CriteriaExit} from '../dist/run-criteria.js';
import {replayExecutors} from '../dist/executors/replay.js';
import {createRunOutput} from '../dist/run-output.js';

const header = 'timeStamp,label,responseCode,elapsed,bytes,Latency,allThreads,success,responseMessage';
const fields = '1700000000000,cart,200,40,20,10,1,true,OK';
const jtl = connect => header + (connect === undefined ? '' : ',Connect') + '\n' +
  fields + (connect === undefined ? '' : ',' + connect) + '\n';

test('replay criteria count qualified JTL and Gatling samples while inspection retains missing connect time', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'jtl-connect-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const inputs = [
    ['missing', jtl(undefined)], ['zero', jtl(0)], ['measured', jtl(40)], ['blank', jtl('')],
    ['partial', 'timeStamp,elapsed,label,responseCode,success\n1700000000000,40,cart,200,true\n'],
    ['gatling-failed', 'RUN\tfixture\t3.3.1\nREQUEST\t1\t\tcart\t1700000000000\t1700000000040\tKO\tunexpected status\n'],
    ['gatling-unrecognized', 'RUN\tfixture\t3.10.2\nREQUEST\t\tcart\t1700000000000\t1700000000040\tOK\n'],
    ['gatling', 'RUN\tfixture\t3.9.5\nREQUEST\t\tcart\t1700000000000\t1700000000040\tOK\n'],
  ];
  const samples = new Map();
  for (const [id, body] of inputs) {
    const file = join(dir,id);
    await writeFile(file,body);
    const reader = replayExecutors['external-results-loader'].create({scenarioId:id,'data-file':file});
    await reader.check({signal:new AbortController().signal, emit:event => samples.set(id,event)});
  }
  assert.equal(samples.size, inputs.length);
  assert.equal('connectMs' in samples.get('missing'),false);
  assert.equal(samples.get('zero').connectMs,0);
  assert.equal('connectMs' in samples.get('gatling'),false);
  assert.equal('connectMs' in samples.get('gatling-failed'),false);
  assert.equal(samples.get('gatling-failed').failureObserved,true);
  samples.set('native', {...samples.get('missing'), executor:'jmeter', scenarioId:'live-jmeter'});
  samples.set('untimed', {...samples.get('missing'), elapsedMs:null, executor:'pytest', scenarioId:'suite'});

  async function check(ids, rule, {code, unavailable, inspectedConnect}) {
    const directory = join(dir,'out-' + ids.join('-'));
    await mkdir(directory);
    const criteria = new RunCriteria({services:[],executions:[],reporting:[{module:'passfail',criteria:[rule]}]}, () => {});
    const output = await createRunOutput(directory, {}, criteria, 'fixture', true);
    for (const id of ids) await output.accept(samples.get(id));
    await output.finish();
    assert.equal(output.aggregate.snapshot().avgConnectSeconds,inspectedConnect,ids.join('+'));
    const rows = (await readFile(output.writer.kpiPath,'utf8')).trim().split('\n').map(line => JSON.parse(line));
    for (const row of rows) {
      assert.equal('connectMs' in row,false);
      const measured=samples.get(row.scenario_id)?.connectMs;
      if (measured === undefined) assert.equal('avg_ct' in row,false);
      else assert.equal(row.avg_ct,measured/1000);
    }
    if (code === 3) assert.throws(() => criteria.finish(),error => error instanceof CriteriaExit && error.exitCode === 3);
    else assert.doesNotThrow(() => criteria.finish());
    assert.equal(criteria.reports()[0].unavailable,unavailable);
  }

  await check(['missing'],'avg-ct=0',{code:3,unavailable:false,inspectedConnect:null});
  await check(['zero'],'avg-ct=0',{code:3,unavailable:false,inspectedConnect:0});
  await check(['measured'],'avg-ct=40ms',{code:3,unavailable:false,inspectedConnect:.04});
  await check(['missing','measured'],'avg-ct=20ms',{code:3,unavailable:false,inspectedConnect:null});
  await check(['gatling'],'avg-ct=0',{code:3,unavailable:false,inspectedConnect:null});
  await check(['missing','gatling'],'avg-ct=0',{code:3,unavailable:false,inspectedConnect:null});
  await check(['measured','gatling'],'avg-ct=20ms',{code:3,unavailable:false,inspectedConnect:null});
  await check(['gatling-failed','measured'],'avg-ct=20ms',{code:3,unavailable:false,inspectedConnect:null});
  for (const id of ['blank','partial','gatling-unrecognized','native','untimed']) {
    await check(['missing',id],'avg-ct=0',{code:0,unavailable:true,inspectedConnect:null});
  }
});
