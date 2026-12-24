// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { previewLoadWorkers } from '@maxoperf/miniperf';

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'worker-groups-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await writeFile(join(cwd, 'load.yaml'), `execution:
  - {executor: k6, scenario: cart, concurrency: 9, loadSource: yaml, holdFor: 4s, rampUp: 1s}
  - {executor: jmeter, scenario: books, concurrency: 6, iterations: 3}
scenarios:
  cart: {script: cart.js}
  books: {requests: ['https://shop.invalid/catalog']}
`);
  await writeFile(join(cwd, 'cart.js'), 'throw Error("do not execute")');
  await writeFile(join(cwd, 'regions.json'), regional);
  const cli = async (...args) => JSON.parse((await promisify(execFile)(process.execPath,
    [resolve('dist/cli.js'), 'project', ...args, '--json'], { cwd, signal: t.signal, timeout: 10000 })).stdout);
  const {revision} = await cli('pack', 'load.yaml');
  await cli('pack', 'load.yaml', '--revision', revision, '--output', 'bundle.json');
  return (...args) => cli('inspect', 'bundle.json', ...args);
}

const groups = [{count:2,weight:2},{count:1,weight:1}];
const json = JSON.stringify(groups);
const regional = JSON.stringify(groups.map((group,i)=>({...group,region:i?'eu-west-1':'us-east-1'})));

// feature: cliFlags/regions cliFlags/worker-groups
test('inspects the same ordered placement used for registration without printing private regions', async t => {
  const inspect = await fixture(t);
  const expected = await inspect('--frozen','--worker-groups',json);
  for (const arg of ['@regions.json',regional]) {
    const actual = await inspect('--frozen','-regions',arg);
    assert.deepEqual(actual,expected);
    assert.doesNotMatch(JSON.stringify(actual),/us-east-1|eu-west-1/);
  }
  for(const args of [
    ['--regions','@regions.json'],
    ['--frozen','--regions','@regions.json','--workers','3'],
    ['--frozen','--regions',regional,'-workerGroups',json],
    ['--frozen','--regions',regional,'-regions',regional],
    ['--frozen','--regions','@unknown.json'],
    ['--frozen','--regions',json],
  ]) await assert.rejects(inspect(...args),error=>error.code===1&&!error.stdout&&!/us-east-1|eu-west-1/.test(error.stderr));
});

test('frozen CLI and SDK preview each weighted group in order, preserving times and iteration budgets', async t => {
  const inspect = await fixture(t);
  const result = await inspect('--frozen', '--worker-groups', json);
  const {plan,workers} = result;
  assert.deepEqual(workers, previewLoadWorkers(plan, groups));
  assert.deepEqual(workers, [0,0,1].map((groupIndex,index) => ({
    index,groupIndex,users:5,executions:[
      {name:'cart',executor:'k6',users:3,totalIterations:null,durationMs:4000,rampMs:1000},
      {name:'books',executor:'jmeter',users:2,totalIterations:6},
    ],
  })));
  for (const flag of ['--workerGroups','-worker-groups','-workerGroups'])
    assert.deepEqual(await inspect('-frozen', flag+'='+json), result);
  const weighted = [{count:1,weight:2},{count:1,weight:1}];
  const split = await inspect('--frozen','--worker-groups',JSON.stringify(weighted));
  assert.deepEqual(split.workers.map(w=>[w.groupIndex,w.users,w.executions[1].totalIterations]),
    [[0,10,12],[1,5,6]]);
  const flat = await inspect('--frozen','--workers','2');
  assert.deepEqual(flat.workers,previewLoadWorkers(plan,2));
  assert.deepEqual(flat.workers.map(w=>w.users),[8,7]);
  assert.ok(flat.workers.every(w=>!Object.hasOwn(w,'groupIndex')));
});

test('rejects ambiguous, invalid, non-frozen and underprovisioned group previews', async t => {
  const inspect = await fixture(t);
  const {plan} = await inspect('--frozen');
  for(const args of [
    ['--worker-groups',json],
    ['--frozen','--worker-groups',json,'--workers','3'],
    ['--frozen','--worker-groups',json,'-workerGroups',json],
    ['--frozen','--worker-groups',json,'--worker-groups',json],
    ...['', 'not-json','2','null','{}','[]','[{"count":1,"weight":1,"weight":2}]',
      '[{"count":1,"weight":2,"extra":false}]','[{"count":7,"weight":1}]']
      .map(value=>['--frozen','--worker-groups',value]),
  ]) await assert.rejects(inspect(...args), error => error.code===1 && !error.stdout && /worker/i.test(error.stderr));
  for (const invalid of [[],[{}],[{count:0,weight:1}],[{count:7,weight:1}],[{count:2,weight:1},{count:1,weight:100}]])
    assert.throws(()=>previewLoadWorkers(plan,invalid));
  assert.throws(()=>previewLoadWorkers({...plan,version:1},groups), /worker/i);
});
