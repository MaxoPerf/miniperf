import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {spawnSync} from 'node:child_process';
import {mkdtemp, readFile, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {attachTerminal, renderTerminal} from '../dist/terminal/index.js';
import {ResultAggregator} from '../dist/results.js';

function population(timestamp, id, tier, outcome, count, ms) {
  const row = {schema_version:1,source_kind:'kpi',timestamp,scenario_id:id,scenario_ref:id === 'a' ? 'checkout' : 'search',
    executor:'browser',label:'checkout',sample_kind:tier,step_label:'',count,sum_rt_ms:count*ms,sumsq_rt_ms:count*ms*ms,
    min_rt_ms:ms,max_rt_ms:ms,rt_hist:{[ms]:count}};
  return [{...row,outcome:'all'}, {...row,outcome}];
}
const mixed = [
  ...population(100,'a','transaction','passed',20,10),
  ...population(200,'a','transaction','failed_error_code',1,800),
  ...population(200,'z','transaction','passed',1,22),
  ...population(100,'a','step','passed',2,700),
  ...population(200,'a','step','failed_error_code',1,40),
  ...population(201,'a','step','passed',1,60),
  ...population(150,'z','request','passed',1,400),
  ...population(220,'z','request','failed_error_code',2,75),
];

test('a pinned tier window uses canonical counts and discloses historic unavailability in every pane', () => {
  const state = {status:'saved',tier:'request',filter:'passed',window:220000,selectedId:'z'};
  const legacy = new ResultAggregator();
  legacy.addHistoricalRows([population(220,'z','request','passed',3,90)[0]]);
  const frame = renderTerminal({...state,aggregator:legacy},120,32);
  assert.match(frame,/samples unavailable/);
  assert.match(frame,/Requests: unavailable/);
  assert.match(frame,/All-run p95 unavailable · p99 unavailable/);
  assert.match(frame,/Latest second p95 unavailable · p99 unavailable/);
});

test('an empty latest cohort keeps the actual latest tier second', () => {
  const aggregate = new ResultAggregator();
  aggregate.addHistoricalRows(mixed);
  const frame = renderTerminal({aggregator:aggregate,status:'saved',tier:'step',window:'latest',
    filter:'failed_error_code',selectedId:'a'},80,24);
  assert.match(frame,/Latest second through 00:03:21 UTC/);
  assert.match(frame,/0 samples/);
  assert.match(frame,/All-run p95 40 ms/);
  assert.match(frame,/Latest second p95 unavailable/);
});

test('read filters and evidence navigation preserve write-target identity', async t => {
  const aggregate = new ResultAggregator();
  aggregate.addHistoricalRows(mixed);
  class Input extends EventEmitter {isTTY=true; setRawMode(){} resume(){} pause(){}}
  class Output extends EventEmitter {isTTY=true; columns=120; rows=30; frame=''; write(text){this.frame=text;return true;}}
  const input = new Input(), output = new Output(), sent = [];
  let reads = 0;
  const target = {actorId:'running-checkout',runId:'r',sessionId:'s',runnerId:'east',scenarioId:'a',revision:4,
    capabilities:[{kind:'concurrency',unit:'vus'}],observed:{vus:2}};
  const ui = attachTerminal({aggregator:aggregate,input,output,evidenceEnabled:true,evidence:()=>{reads++;return [];},
    controls:{targets:()=>[target],command:async(id,command)=>{sent.push({id,command});return {status:'applied',revision:5,observed:{vus:3}};}}});
  t.after(()=>ui.dispose());
  ui.refresh();
  input.emit('data','jtwe');
  assert.match(output.frame,/Selected scenario \/ search/);
  assert.match(output.frame,/Exchanges require whole-run failures/);
  assert.equal(reads,0);
  assert.deepEqual(sent,[]);
  input.emit('data','c');
  assert.match(output.frame,/running-checkout · runner east · scenario a/);
  input.emit('data','3\ry');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(sent.length,1);
  assert.deepEqual(sent[0].command.selector,{runnerId:'east',scenarioId:'a'});
  input.emit('data','\x1b');
  await new Promise(resolve=>setTimeout(resolve,35));
  assert.match(output.frame,/Latest second/);
  assert.match(output.frame,/Steps: All steps/);
  assert.match(output.frame,/Selected scenario \/ search/);
});

test('pinned second and selected scenario survive a later live bucket and an earlier-sorting scenario', t => {
  const aggregate = new ResultAggregator();
  const sample = (scenarioId,timestampMs,kind,ms) => ({scenarioId,scenarioRef:scenarioId,executor:'browser',timestampMs,
    label:'checkout',sampleKind:kind,outcome:'passed',elapsedMs:ms});
  aggregate.add(sample('search',1000,'transaction',11));
  class Input extends EventEmitter {isTTY=true; setRawMode(){} resume(){} pause(){}}
  class Output extends EventEmitter {isTTY=true; columns=80; rows=24; frame=''; write(text){this.frame=text;return true;}}
  const input = new Input(), output = new Output();
  const ui = attachTerminal({aggregator:aggregate,input,output});
  t.after(() => ui.dispose());
  ui.refresh();
  input.emit('data',',');
  aggregate.add(sample('account',4000,'transaction',90));
  aggregate.add(sample('api',5000,'request',200));
  output.emit('resize');
  assert.match(output.frame,/00:00:01 UTC/);
  assert.match(output.frame,/Selected scenario \/ search/);
  assert.match(output.frame,/Window p95 11 ms/);
  assert.match(output.frame,/Latest second p95 90 ms/);
  assert.deepEqual([...aggregate.transactionIndex().scenarios.keys()].sort(),['account','search']);
  assert.deepEqual(aggregate.scopeIndex('request').observedSeconds,[5000]);
  assert.deepEqual([...aggregate.scopeIndex('request').scenarios.keys()].sort(),['account','api','search']);
  input.emit('data','.');
  assert.match(output.frame,/00:00:04 UTC/);
  input.emit('data','.');
  assert.match(output.frame,/RUNNING.*Latest second/);
});

test('shipped inspect CLI scopes all three tiers and observed windows in a resized PTY', async t => {
  const dir = await mkdtemp(join(tmpdir(),'miniperf-scope-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const kpis = join(dir,'maxoperf-kpis.ldjson');
  const data = mixed.map(row => JSON.stringify(row)).join('\n') + '\n';
  await writeFile(kpis,data);
  const actions = [
    {expect:['SAVED','22 samples','All-run p95 22 ms · p99 800 ms','Latest second p95 800 ms','? help']},
    {key:'j',expect:['Selected scenario / search']},
    {key:'t',expect:['Steps: All steps  |  4 samples','All-run p95 700 ms','Latest second p95 60 ms','Steps: 0']},
    {key:'w',expect:['|  Latest second','Steps: All steps  |  1 sample','Selected scenario / search']},
    {key:'w',expect:['Last 30 seconds','2 samples','Window p95 60 ms','Steps: 0']},
    {key:',',expect:['00:03:20 UTC','1 sample','Window p95 40 ms']},
    {key:',',expect:['00:01:40 UTC','2 samples','Window p95 700 ms']},
    {key:'.',expect:['00:03:20 UTC','Window p95 40 ms']},
    {key:'t',expect:['00:03:20 UTC','Requests: All requests  |  0 samples','No requests match this scope.','Latest second p95 75 ms']},
    {key:'w',expect:['Whole run','3 samples','All-run p95 400 ms','Latest second p95 75 ms','Selected scenario / search']},
    {key:'e',expect:['Exchange details hidden; reopen with --show-evidence.']},
    {resize:[160,48],expect:['Selected scenario / search','Exchange details hidden','Requests: 3']},
    {resize:[120,32],expect:['Selected scenario / search','Exchange details hidden','Requests: 3']},
    {key:'?',expect:['Keyboard help','Time window','next observed second']},
    {key:'window',expect:['Search bindings  window','Time window']},
    {key:'\x1b',expect:['Whole run','Requests: All requests','Selected scenario / search']},
    {resize:[60,18],expect:['Requests: All requests','Selected scenario / search','? help']},
    {key:'t',expect:['Whole run','Transactions: All transactions','22 samples','Selected scenario / search']},
    {key:'f',expect:['Transactions: Passed','21 samples','All-run p95 10 ms · p99 22 ms']},
  ];
  const filename = path => fileURLToPath(new URL(path,import.meta.url));
  const run = spawnSync('python3',[filename('fixtures/terminal-scope-pty.py'),process.execPath,filename('../dist/cli.js'),'inspect',dir],
    {input:JSON.stringify({size:[80,24],actions}),encoding:'utf8',timeout:30000,env:{...process.env,NO_COLOR:'1'}});
  assert.equal(run.status,0,run.stderr);
  const frames = JSON.parse(run.stdout);
  assert.equal(frames.length,actions.length);
  assert.doesNotMatch(frames[actions.findIndex(action => action.key === 'window')],/Select a scenario|Open workload controls/);
  let [width,height] = [80,24];
  for (const [i,frame] of frames.entries()) {
    if (actions[i].resize) [width,height] = actions[i].resize;
    const lines = frame.split('\n');
    assert.ok(lines.length<=height);
    assert.ok(lines.every(line => [...line].length<=width));
  }
  assert.equal(await readFile(kpis,'utf8'),data);
});

test('saved PTY opens a long scenario name, scrolls to the error suffix and returns to the selected row',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'miniperf-detail-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const scenario_ref='checkout-'+ '界'.repeat(50)+'-Tokyo';
  const kpis=population(100,'a','transaction','failed_error_code',1,30).map(row=>({...row,scenario_ref}));
  await writeFile(join(dir,'maxoperf-kpis.ldjson'),kpis.map(JSON.stringify).join('\n')+'\n');
  const error={schema_version:1,timestamp:100,scenario_id:'a',scenario_ref,executor:'browser',source_kind:'error',
    aggregation:'1s',label:'checkout',responseCode:'503',responseMessage:'again '.repeat(205)+'quota depleted',
    success:false,sample_count:1,throughput:1,fail:1,elapsed:0,avg_rt:0,errorType:'error'};
  await writeFile(join(dir,'maxoperf-errors.ldjson'),JSON.stringify(error)+'\n');
  const actions=[
    {expect:['SAVED','> checkout-']},
    {key:'\r',expect:['-Tokyo','Error 503']},
    {key:']'.repeat(35),expect:['quota depleted','Selected scenario / checkout-']},
    {resize:[160,48],expect:['-Tokyo','quota depleted']},
    {key:'\x1b',expect:['> checkout-','? help']},
  ];
  const filename=path=>fileURLToPath(new URL(path,import.meta.url));
  const run=spawnSync('python3',[filename('fixtures/terminal-scope-pty.py'),process.execPath,filename('../dist/cli.js'),'inspect',dir],
    {input:JSON.stringify({size:[80,24],actions}),encoding:'utf8',timeout:30000,env:{...process.env,NO_COLOR:'1'}});
  assert.equal(run.status,0,run.stderr);
  const frames=JSON.parse(run.stdout);
  assert.doesNotMatch(frames[1],/quota depleted/);
  assert.doesNotMatch(frames.at(-1),/-Tokyo|quota depleted/);
});
