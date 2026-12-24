// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {stringify} from 'yaml';
import {compileJourney, planJourney, runJourney, validate} from '@maxoperf/miniperf';

const retry = {attempts: 2, delayMs: 10, statuses: [503]};
const binary = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'journey-retry-'));
  t.after(() => rm(cwd, {recursive: true, force: true}));
  const calls = [];
  const server = createServer((req, res) => {
    const n = calls.filter(call => call[1] === req.url).length;
    const code = req.url === '/busy' ? 503 : req.url === '/limited' ? 429 :
      req.url === '/recover' && n % 2 === 0 ? 503 : 200;
    calls.push([req.method, req.url, code]);
    if(req.url==='/lost')return req.socket.destroy();
    if(req.url==='/slow')return;
    if(req.url==='/body'){res.writeHead(200).flushHeaders();return;}
    res.writeHead(code).end(code === 200 ? '{"state":"ready"}' : 'unavailable');
  });
  server.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => server.once('listening', resolve).once('error', reject));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const file = join(cwd, 'miniperf.yaml');
  const write = steps => writeFile(file, stringify({
    execution: [{executor: 'http', scenario: 'shop'}],
    scenarios: {shop: {steps}},
  }));
  const cli = (...args) => promisify(execFile)(process.execPath, [binary, ...args, '--json'],
    {cwd, timeout: 20000, signal: t.signal});
  return {file, cwd, base, calls, write, cli};
}

test('SDK measured GET and CLI frozen replay share retry aliases, final extraction and one request sample', async t => {
  const {file, cwd, base, calls, write, cli} = await fixture(t);
  const steps = policy => [
    {id: 'stock', request: {url: base + '/recover', method: 'gEt', retry: policy,
      assert: {status: 200}, extract: {state: '$.state'}}, save: 'reply'},
    {assert: 'reply.attempts === 2 && reply.status === 200 && state === "ready"'},
  ];
  await write(steps(retry));
  const plan = planJourney(file);
  assert.equal(plan[0].steps, 2);
  assert.deepEqual(JSON.parse((await cli('plan')).stdout).scenarios, plan);
  assert.deepEqual(calls, []);
  const samples = [];
  const result = await runJourney(file, {directory: join(cwd, 'sdk'), signal: t.signal,
    sample: sample => samples.push(sample)});
  assert.equal(result.completed, 1);
  const expected = [['GET', '/recover', 503], ['GET', '/recover', 200]];
  assert.deepEqual(calls, expected);
  assert.deepEqual(samples.filter(s => s.sampleKind === 'request').map(s => [s.stepLabel, s.responseCode, s.outcome]),
    [['stock', '200', 'passed']]);

  await write(steps({attempts: 2, 'delay-ms': 10, statuses: [503]}));
  assert.deepEqual(planJourney(file), plan);
  await compileJourney(file, {signal: t.signal});
  assert.deepEqual(calls, expected);
  const replay = JSON.parse((await cli('run', '--frozen', '--output', 'replay')).stdout);
  assert.equal(replay.completed, 1);
  assert.deepEqual(calls, [...expected, ...expected]);
  const rows = (await readFile(join(cwd, 'replay', 'maxoperf-kpis.ldjson'), 'utf8')).trim().split('\n').map(JSON.parse);
  const count = outcome => rows.filter(r => r.sample_kind === 'request' && r.label === 'shop' && r.outcome === outcome)
    .reduce((n, r) => n + r.count, 0);
  assert.equal(count('all'), 1);
  assert.equal(count('passed'), 1);
  const sdk = samples.find(s => s.sampleKind === 'request');
  const cliRow = rows.find(r => r.sample_kind === 'request' && r.outcome === 'all');
  assert.ok(sdk.elapsedMs - sdk.latencyMs >= 8);
  assert.ok(cliRow.elapsed - cliRow.Latency >= 8);
});

test('default GET and mixed-case HEAD retry only listed statuses and expose actual attempts', async t => {
  const {file, cwd, base, calls, write} = await fixture(t);
  await write([
    {request: {url: base + '/recover', method: 'hEaD', retry}, save: 'head'},
    {assert: 'head.attempts === 2 && head.status === 200'},
    {request: {url: base + '/limited', retry, status: 429}, save: 'limited'},
    {assert: 'limited.attempts === 1 && limited.status === 429'},
    {request: {url: base + '/ok', retry}, save: 'ok'},
    {assert: 'ok.attempts === 1'},
  ]);
  await compileJourney(file, {signal: t.signal});
  await runJourney(file, {directory: join(cwd, 'out'), signal: t.signal, frozen: true});
  assert.deepEqual(calls, [
    ['HEAD', '/recover', 503], ['HEAD', '/recover', 200], ['GET', '/limited', 429], ['GET', '/ok', 200],
  ]);
});

test('exhaustion reports the final error once and does not continue the scenario', async t => {
  const {file, cwd, base, calls, write} = await fixture(t);
  await write([{request: {url: base + '/busy', retry}}, {request: {url: base + '/unexpected'}}]);
  const samples = [];
  await assert.rejects(runJourney(file, {directory: join(cwd, 'out'), signal: t.signal,
    sample: sample => samples.push(sample)}), /HTTP 503/);
  assert.deepEqual(calls, [['GET', '/busy', 503], ['GET', '/busy', 503]]);
  assert.deepEqual(samples.filter(s => s.sampleKind === 'request').map(s => [s.responseCode, s.outcome]),
    [['503', 'failed_error_code']]);
});

test('invalid retry policies are rejected by planning and cannot run even earlier side effects', async t => {
  const {file, cwd, base, calls, write, cli} = await fixture(t);
  const project = patch => write([
    {request: {url: base + '/earlier', method: 'POST'}},
    {request: {url: base + '/recover', retry, ...patch}},
  ]);
  for (const patch of [
    {retry: {attempts: 5, delayMs: 60000, statuses: [429, 502, 503, 504]}},
    {retry: {...retry, delayMs: 1}, method: 'HEAD'},
  ]) {
    await project(patch);
    assert.equal(planJourney(file)[0].steps, 2);
  }
  for (const patch of [
    ...[null, false, 2, [], {}, {attempts: 2, delayMs: 10}, {statuses: [503], delayMs: 10},
      {attempts: 2, statuses: [503]}, {...retry, extra: true}, {...retry, 'delay-ms': 10},
      {'delay-ms': 10, ...retry},
      ...[1, 6, 2.5, '2'].map(attempts => ({...retry, attempts})),
      ...[0, 60001, 1.2, '10'].map(delayMs => ({...retry, delayMs})),
      ...[503, [], [503, 503], [500], [503, 200], ['503']].map(statuses => ({...retry, statuses})),
    ].map(retry => ({retry})),
    ...['POST', 'put', 'PATCH', 'DELETE', 'OPTIONS'].map(method => ({method})),
    {body: ''}, {json: null}, {form: {}}, {multipart: {}},
  ]) {
    await project(patch);
    assert.throws(() => planJourney(file), /retry|delayMs|delay-ms/i, JSON.stringify(patch));
  }
  await project({method: 'POST'});
  await assert.rejects(cli('plan'), /retry/i);
  await assert.rejects(cli('run', '--output', 'invalid'), /retry/i);
  await assert.rejects(compileJourney(file, {signal: t.signal}), /retry/i);
  await assert.rejects(runJourney(file, {signal: t.signal, directory: join(cwd, 'invalid-sdk')}), /retry/i);
  assert.deepEqual(calls, []);
});

test('live compilation retries the selected read, exposes only the final value and stops on exhaustion', async t => {
  const {file, base, calls, write} = await fixture(t);
  const read = path => ({request: {url: base + path, retry, status: 200, extract: {state: '$.state'}}, save: 'reply'});
  const options = {live: true, signal: t.signal};
  await write([read('/recover'), {assert: 'reply.attempts === 2 && state === "ready"'}]);
  await compileJourney(file, options);
  assert.deepEqual(calls, [['GET', '/recover', 503], ['GET', '/recover', 200]]);
  await write([read('/busy'), read('/unexpected')]);
  await assert.rejects(compileJourney(file, options), /503/);
  assert.deepEqual(calls.slice(2), [['GET', '/busy', 503], ['GET', '/busy', 503]]);
});

const rows=async(directory,stream)=>(await readFile(join(directory,stream+(stream==='journey-outcomes'?'.jsonl':'.ldjson')),'utf8')).trim().split('\n').map(JSON.parse);
for(const [method,path,outcome] of [['GET','/body','timed_out'],['GET','/slow','timed_out'],['POST','/lost','uncertain'],['POST','/slow','uncertain']]){
  test(method+' '+path+' propagates '+outcome+' once per tier without replay',{timeout:15000},async t=>{
    const {cwd,file,base,calls,write}=await fixture(t);
    await write([
      {transaction:'checkout',steps:[
        {request:{method,url:base+path,timeout:'500ms',headers:{authorization:'private-marker'}}},
        {request:{url:base+'/never'}},
      ]},
      {transaction:'after',steps:[{assert:true}]},
    ]);
    const events=[],samples=[],directory=join(cwd,'out');
    await assert.rejects(runJourney(file,{directory,signal:t.signal,onJourneyOutcome:e=>events.push(e),sample:s=>samples.push(s)}));
    assert.deepEqual(calls.map(c=>c.slice(0,2)),[[method,path]]);
    const tiers=['request','step','transaction'];
    assert.deepEqual(samples.map(s=>[s.sampleKind,s.outcome,s.error?.code]),
      tiers.map(kind=>[kind,'failed_error_code',outcome.toUpperCase()]));
    assert.deepEqual(events.map(e=>[e.sampleKind,e.position,e.outcome]),[
      ['request','1.1',outcome],['step','1.1',outcome],['step','1.2','skipped'],['request','1.2','skipped'],
      ['transaction','1',outcome],['transaction','2','skipped'],['step','2.1','skipped']
    ]);
    assert.deepEqual(await rows(directory,'journey-outcomes'),events);
    for(const e of events)assert.deepEqual(validate('journey-outcome','1.0.0',e),[]);
    const errors=(await rows(directory,'maxoperf-errors')).filter(e=>e.label!=='COMBINED');
    assert.deepEqual(errors.map(e=>[e.sample_kind??'transaction',e.responseCode,e.sample_count]),
      tiers.map(kind=>[kind,outcome.toUpperCase(),1]));
    assert.doesNotMatch(JSON.stringify({events,errors}),/private-marker|127\.0\.0\.1/);
    const all=(await rows(directory,'maxoperf-kpis')).filter(e=>e.outcome==='all'&&e.label!=='COMBINED');
    assert.equal(all.length,3);
    assert.ok(all.every(e=>e.fail===1&&e.count===1));
  });
}

test('skipped branch and empty loop remain outside KPI totals in SDK and CLI',{timeout:25000},async t=>{
  const {cwd,file,base,calls,write,cli}=await fixture(t);
  await write([
    {if:false,then:[{request:{url:base+'/never'}}],else:[{request:{url:base+'/ok'}}]},
    {repeat:0,steps:[{assert:false}]}
  ]);
  const events=[],samples=[];
  const result=await runJourney(file,{directory:cwd,signal:t.signal,onJourneyOutcome:e=>events.push(e),sample:s=>samples.push(s)});
  assert.equal(result.completed,1);
  assert.deepEqual(events.map(e=>[e.sampleKind,e.position,e.outcome]),[
    ['step','1.then.1','skipped'],['request','1.then.1','skipped'],['step','2.1','skipped']
  ]);
  assert.deepEqual(samples.map(s=>s.outcome),['passed','passed','passed']);
  const replay=await cli('run','--progress','--output','cli');
  assert.equal(JSON.parse(replay.stdout).completed,1);
  const saved=await rows(join(cwd,'cli'),'journey-outcomes');
  assert.deepEqual(replay.stderr.trim().split('\n').map(s=>JSON.parse(s).journeyOutcome),saved);
  assert.deepEqual(saved.map(({timestampMs,...e})=>e),events.map(({timestampMs,...e})=>e));
  assert.deepEqual(calls,[['GET','/ok',200],['GET','/ok',200]]);
});

test('plain CLI warns about uncertain delivery',{timeout:20000},async t=>{
  const {cwd,base,calls,write}=await fixture(t);
  await write([{request:{method:'POST',url:base+'/lost'}}]);
  await assert.rejects(promisify(execFile)(process.execPath,[binary,'run','--plain','--output','out'],{cwd,signal:t.signal}),error=>{
    assert.match(error.stdout,/uncertain/);
    return error.code!==0;
  });
  assert.equal(calls.length,1);
});

test('local and managed workers preserve uncertainty without repeating a write or disclosing inputs',{timeout:15000},async t=>{
  const {cwd,file,base,write,calls}=await fixture(t);
  await write([{request:{url:base+'/lost',method:'POST'}},{assert:true}]);
  const manifestPath=join(cwd,'assignment.json');
  await writeFile(manifestPath,JSON.stringify({version:1,scenarios:[{
    executor:'http',executionIndex:0,scenarioRef:'shop',scenarioId:'scn-0000000000',artifactStem:'00-scn-0000000000'
  }]}));
  const run=async(name,assignment)=>{
    const directory=join(cwd,name);
    await assert.rejects(runJourney(file,{directory,assignment,signal:t.signal,frozen:true,secrets:{KEY:'private-key'}}),
      assignment?/Managed journey action failed/:/uncertain/);
    const events=await rows(directory,'journey-outcomes');
    const errors=(await rows(directory,'maxoperf-errors')).filter(row=>row.label!=='COMBINED');
    assert.doesNotMatch(JSON.stringify({events,errors}),/private-key|127\.0\.0\.1/);
    assert.deepEqual(errors.map(row=>row.responseCode),['UNCERTAIN','UNCERTAIN','UNCERTAIN']);
    return events.map(({timestampMs,...e})=>e);
  };
  const local=await run('local');
  assert.deepEqual(await run('worker',{manifestPath,runId:'demo-1',runnerId:'worker-1'}),local);
  assert.deepEqual(calls.map(c=>c.slice(0,2)),[['POST','/lost'],['POST','/lost']]);
});

test('concurrent skips span batches without running inputs or overwriting earlier results',{timeout:15000},async t=>{
  const {cwd,file}=await fixture(t);
  const directory=join(cwd,'out');
  await writeFile(file,stringify({
    execution:[{executor:'http',scenario:'shop',concurrency:4,iterations:2}],
    scenarios:{shop:{steps:[{repeat:100,steps:[{if:false,then:[{assert:'never.bound'}]}]}]}}
  }));
  for(const name of ['journey-outcomes.jsonl','journey-outcomes.1.jsonl']){
    const events=[];
    await runJourney(file,{directory,signal:t.signal,onJourneyOutcome:e=>events.push(e)});
    assert.equal(events.length,800);
    assert.ok(events.every(e=>e.outcome==='skipped'&&e.position==='1.1.then.1'));
    const bytes=await readFile(join(directory,name),'utf8');
    assert.equal(bytes,events.map(e=>JSON.stringify(e)+'\n').join(''));
  }
});
