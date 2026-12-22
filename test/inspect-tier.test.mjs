import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { inferVersion, validate } from '../dist/schemas/index.js';

const cli = resolve('dist/cli.js');
async function directory(t) {
  const dir = await mkdtemp(join(tmpdir(), 'miniperf-inspect-tier-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  return dir;
}
function inspect(dir, ...args) {
  const result = spawnSync(process.execPath, [cli,'inspect',dir,...args], {encoding:'utf8', timeout:12000});
  assert.equal(result.status, 0, result.stderr + result.stdout);
  return result.stdout;
}

test('saved mixed tiers select exactly one histogram and keep retained exchanges in transaction scope', async t => {
  const dir = await directory(t);
  const identity = {schema_version:1, source_kind:'kpi', scenario_id:'cart', scenario_ref:'checkout', executor:'browser', label:'checkout', step_label:''};
  const populations = [
    {tier:'transaction', passed:2, failed:1, ms:50},
    {tier:'step', passed:3, failed:2, ms:70},
    {tier:'request', passed:7, failed:4, ms:10},
  ];
  const rows = [];
  for (const {tier,passed,failed,ms} of populations) {
    for (const [timestamp,outcome,count,elapsed] of [[1000,'passed',passed,ms],[1001,'failed_error_code',failed,ms*3]]) {
      const row = {...identity, timestamp, sample_kind:tier, count, min_rt_ms:elapsed, max_rt_ms:elapsed,
        sum_rt_ms:count*elapsed, sumsq_rt_ms:count*elapsed**2, rt_hist:{[elapsed]:count}};
      rows.push({...row,outcome:'all'}, {...row,outcome});
    }
  }
  await writeFile(join(dir,'maxoperf-kpis.ldjson'), rows.map(JSON.stringify).join('\n')+'\n');
  const [capture] = JSON.parse(await readFile('test/fixtures/inspect-manifest/maxoperf-error-bodies.browser.json','utf8'));
  const exchange = {...capture, scenario_id:'cart', scenario_ref:'checkout', executor:'browser', sample_label:'checkout', label_id:'checkout'};
  await writeFile(join(dir,'maxoperf-error-bodies.browser.json'), JSON.stringify([exchange]));

  const legacy = JSON.parse(inspect(dir,'--show-evidence'));
  assert.equal(legacy.summary.count,3);
  assert.equal(legacy.evidence.length,1);
  assert.equal('tier' in legacy,false);

  for (const {tier,passed,failed,ms} of populations) {
    const total = passed + failed;
    const result = JSON.parse(inspect(dir,'--tier='+tier,'--show-evidence'));
    assert.equal(result.tier,tier);
    assert.equal(result.summary.count,total);
    assert.equal(result.summary.p95Ms,ms*3);
    assert.equal(result.evidence_retained,true);
    assert.equal(result.evidence.length,tier==='transaction' ? 1 : 0);
    for (const reader of ['1.0.0','1.1.0','1.2.0']) {
      assert.deepEqual(validate('inspect-summary',reader,result),[]);
    }
    assert.equal(inferVersion('inspect-summary',result),'1.3.0');
    assert.deepEqual(result.run_verdict,{status:'unavailable'});
    assert.ok(validate('inspect-summary','1.2.0',{...result,tier:'all'}).length);

    const passing = JSON.parse(inspect(dir,'--exclude-failed-transactions','--tier',tier));
    assert.equal('evidence' in passing,false);
    assert.equal(passing.summary.count,passed);
    assert.equal(passing.summary.p95Ms,ms);

    const plain = inspect(dir,'--show-evidence','--tier',tier,'--plain');
    // Under 20 samples the summary has no percentiles.
    assert.ok(plain.includes(`all ${tier}s ${total}, known failures ${failed}`+(total<20?'\n':`, p95 ${ms*3} ms`)));
    assert.ok(plain.includes(`checkout (browser): ${total} ${tier}s`));
    assert.equal(plain.split('\n').filter(line => line.startsWith('{')).length, tier==='transaction' ? 1 : 0);
  }

  const pty = resolve('test/fixtures/terminal-scope-pty.py');
  const actions = [
    {expect:['SAVED','Requests: All requests','11 samples']},
    {key:'e',expect:['No captured exchange for this selection.']},
    {key:'e',expect:['Requests: All requests']},
    {key:'t',expect:['Transactions: All transactions','3 samples']},
  ];
  const terminal = spawnSync('python3',[pty,process.execPath,cli,'inspect',dir,'--tier=request','--show-evidence'],{
    encoding:'utf8', timeout:30000, input:JSON.stringify({size:[140,42],actions}),
  });
  assert.equal(terminal.status,0,terminal.stderr);
});

// feature: commands/inspect
test('missing, unknown and duplicate inspect tiers are rejected before loading artifacts', () => {
  for (const args of [['--tier'],['--tier='],['--tier=all'],['--tier','requests'],['--tier=request','--tier=step']]) {
    const rejected = spawnSync(process.execPath,[cli,'inspect','missing-artifacts',...args],{encoding:'utf8',timeout:12000});
    assert.notEqual(rejected.status,0);
    assert.match(rejected.stderr+rejected.stdout, /(?:Invalid inspect tier|Duplicate inspect --tier)/);
  }
});

test('native saved Vegeta requests can be inspected with the passing-only override', {
  skip:!process.env.MINIPERF_VEGETA_PATH, timeout:30000,
}, async t => {
  const dir = await directory(t);
  const out = join(dir,'results');
  const statuses = [];
  const server = createServer((_req,res) => {
    const code = statuses.length ? 503 : 200;
    statuses.push(code);
    const body = JSON.stringify({message:code===503 ? 'native-503-response' : 'success-only',token:'native-test-secret'});
    res.writeHead(code,{'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)});
    res.end(body);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => { server.closeAllConnections(); return new Promise(done => server.close(done)); });
  const file = join(dir,'run.json');
  const scenario = {requests:[`http://127.0.0.1:${server.address().port}/probe`]};
  await writeFile(file,JSON.stringify({
    settings:{'artifacts-dir':out,captureErrorBodies:true},
    execution:[{executor:'vegeta',throughput:2,'hold-for':'1s',scenario}],
  }));
  await promisify(execFile)(process.execPath,[cli,'-n',file],{cwd:dir,timeout:18000});
  assert.deepEqual(statuses,[200,503]);
  assert.equal(JSON.parse(inspect(out,'--exclude-failed-transactions')).summary.count,0);
  const all = JSON.parse(inspect(out,'--tier=request')).summary;
  assert.equal(all.count,2);
  assert.equal(all.knownFailures,1);
  const passed = JSON.parse(inspect(out,'--tier','request','--exclude-failed-transactions')).summary;
  assert.equal(passed.count,1);
  assert.equal(passed.knownFailures,0);
  assert.ok(Number.isFinite(passed.p95Ms));
  const names = await readdir(out);
  const legacyFile = names.find(name=>name.startsWith('maxoperf-error-bodies.') && name.endsWith('.json'));
  assert.ok(legacyFile);
  assert.deepEqual(JSON.parse(await readFile(join(out,legacyFile),'utf8')),[]);
  const sidecar = legacyFile.replace('maxoperf-error-bodies.','miniperf-scoped-error-bodies.v1.');
  const raw = await readFile(join(out,sidecar),'utf8');
  assert.doesNotMatch(raw,/native-test-secret|success-only/);
  const measured = JSON.parse(raw);
  assert.deepEqual(measured.map(item=>item.role),['first','last','last_n']);
  for (const item of measured) {
    assert.equal(item.sample_kind,'request');
    assert.equal(item.capture_source,'vegeta-json');
    assert.equal(item.response.status,503);
    assert.deepEqual(JSON.parse(item.response.body_text),{message:'native-503-response',token:'[REDACTED]'});
  }
  for (const filter of ['--tier=transaction','--tier=step','--exclude-failed-transactions']) {
    assert.deepEqual(JSON.parse(inspect(out,filter,'--show-evidence')).evidence,[]);
  }
  const args = ['--tier=request','--filter=failed_error_code','--show-evidence'];
  assert.deepEqual(JSON.parse(inspect(out,'--tier=request','--filter=passed','--show-evidence')).evidence,[]);
  const frequencies = (await readFile(join(out,'maxoperf-errors.ldjson'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  for (const row of frequencies) {
    assert.equal(row.sample_kind,'request');
    assert.equal(row.responseCode,'503');
    assert.equal(row.sample_count,1);
    assert.equal(inferVersion('scenario-error',row),'1.2.0');
    for (const version of ['1.0.0','1.1.0','1.2.0']) assert.deepEqual(validate('scenario-error',version,row),[]);
  }
  assert.equal(frequencies.length,2);
  const expected = measured.map(item=>({...item,evidence_match:'error_group'}));
  assert.deepEqual(JSON.parse(inspect(out,...args)).evidence,expected);
  assert.deepEqual(inspect(out,...args,'--plain').split('\n').filter(line=>line.startsWith('{')).map(line=>JSON.parse(line)),expected);
  const pty = spawnSync('python3',[resolve('test/fixtures/terminal-scope-pty.py'),process.execPath,cli,'inspect',out,...args],{
    encoding:'utf8',timeout:30000,input:JSON.stringify({size:[160,48],actions:[
      {expect:['SAVED','Requests:']},{key:'e',expect:['Matching error group','native-503-response']},
      {key:'t',expect:['Transactions:','No captured exchange']},
    ]}),
  });
  assert.equal(pty.status,0,pty.stderr);
  assert.doesNotMatch(pty.stdout,/native-test-secret|success-only/);
});
