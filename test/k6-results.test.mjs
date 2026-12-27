// tier: e2e
import assert from 'node:assert/strict';
import test from 'node:test';
import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtemp,readFile,readdir,rm,writeFile,copyFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {createReplayReader} from '../dist/executors/replay.js';
import {loadExecutors} from '../dist/executors/load.js';
import {runSchedule} from '../dist/scheduler.js';
import {ResultAggregator} from '../dist/results.js';
import {summarizeKpiRows} from '../dist/kpi-rows.js';

async function readCsv(path) {
  const events=[];
  const reader=createReplayReader({'data-file':path,scenarioId:'same',scenario:{}});
  await reader.poll({signal:new AbortController().signal,emit:async e=>events.push(e)},true);
  return events;
}
test('k6 CSV binds requests, gauges and durations by producer, second and tags',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'k6-gauges-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const header='metric_name,timestamp,metric_value,error,expected_response,group,name,status,scenario,extra_tags';
  const lines=[
    'http_reqs,1710000000,1,,true,,"fast, /a",200,traffic,t=a',
    'http_reqs,1710000000,1,,false,,slow,503,traffic,t=b',
    'http_req_duration,1710000000,40,,false,,slow,503,traffic,t=b',
    'http_req_duration,1710000000,8,,true,,"fast, /a",200,traffic,t=a',
    'http_reqs,1710000000,1,,true,,isolated,204,traffic,t=c',
    'http_req_duration,1710000000,99,,true,,isolated,204,traffic,t=d',
    'data_received,1710000000,1000,,,,,,,',
    'vus_max,1710000000,30,,,,,,,',
    'vus,1710000000,7,,,,,,,',
    'http_reqs,1710000001,1,,true,::setup,setup,200,,',
  ];
  const input=join(dir,'native.csv');
  await writeFile(input,[header,...lines].join('\n'));
  const [a,b]=await Promise.all([readCsv(input),readCsv(input)]);
  assert.deepEqual(a.map(e=>[e.label,e.concurrency,e.responseCode,e.elapsedMs]),[
    ['fast, /a',7,'200',8],['slow',7,'503',40],['isolated',7,'204',null],['setup',0,'200',null]]);
  // data_received is per second: 1000 bytes spread over the three requests of that second.
  assert.deepEqual(a.map(e=>e.bytes),[333,334,333,0]);
  assert.ok(a.every(e=>e.partitionId===a[0].partitionId));
  assert.notEqual(a[0].partitionId,b[0].partitionId);
  const aggregate=new ResultAggregator(); for(const event of [...a,...b]) aggregate.add(event);
  const totals=aggregate.snapshot({fromMs:1710000000000,toMs:1710000001000});
  assert.equal(totals.concurrency,14);
  assert.deepEqual(totals.responseCodes,{'200':2,'204':2,'503':2});
  assert.equal(totals.knownFailures,2);
});
test('native k6 setup, VU and teardown requests reach live and replay criteria with their own verdict and status',
  {skip:!process.env.MINIPERF_K6_PATH && 'requires native k6'},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'k6-phase-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const hits=[];
  const server=createServer((req,res)=>{
    hits.push(req.url);res.writeHead(req.url==='/accepted'?418:req.url==='/unavailable'?503:200);res.end('fixture');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();return new Promise(done=>server.close(done));});
  const csv=join(dir,'k6.csv'), script=resolve('test/fixtures/k6/gauge-phases.js');
  const cli=resolve('dist/cli.js');
  const criteria=['rc200 of success=1','rc503 of unavailable=1','fail of unavailable=1','rc418 of accepted=1',
    'succ of accepted=1','concurrency of success=1','concurrency of setup=0','concurrency of teardown=0'];
  for(const name of ['native','replayed']) {
    const out=join(dir,name),config=join(dir,name+'.json'),xml=join(out,'criteria.xml');
    const native=name==='native';
    await writeFile(config,JSON.stringify({modules:{k6:{cmdline:'--out csv='+csv}},
      settings:{'artifacts-dir':out,captureErrorBodies:false},scenarios:{fixture:native?{script}:{'data-file':csv}},
      execution:{executor:native?'k6':'external-results-loader',scenario:'fixture',...(native&&{env:{TARGET:'http://127.0.0.1:'+server.address().port}})},
      reporting:[{module:'passfail',criteria:criteria.map(r=>r+', continue as failed')},
        {module:'junit-xml','data-source':'pass-fail',filename:xml}]}));
    await assert.rejects(promisify(execFile)(process.execPath,[cli,'-n',config],{cwd:dir,timeout:30000}),e=>{
      assert.equal(e.code,3,e.stderr+e.stdout);return true;
    });
    const report=await readFile(xml,'utf8');
    assert.equal((report.match(/type="pass\/fail criteria triggered"/g)??[]).length,criteria.length,report);
    const kpis=(await readdir(out)).find(f=>f.startsWith('maxoperf-kpis.'));
    const rows=(await readFile(join(out,kpis),'utf8')).trim().split('\n').map(JSON.parse);
    assert.deepEqual(['passed','failed_error_code'].map(outcome=>summarizeKpiRows(rows,{outcome}).count),[4,1]);
  }
  assert.deepEqual(hits,['/setup','/success','/unavailable','/accepted','/teardown']);
  const actual=await readCsv(csv);
  assert.deepEqual(actual.map(e=>[e.label,e.concurrency,e.responseCode,e.outcome]),[
    ['setup',0,'200','passed'],['success',1,'200','passed'],['unavailable',1,'503','failed_error_code'],
    ['accepted',1,'418','passed'],['teardown',0,'200','passed']]);
  assert.ok(actual.every(e=>Number.isFinite(e.elapsedMs) && Number.isFinite(e.bytes)));
  if(process.env.MINIPERF_QUALIFICATION_RECEIPT) await copyFile(csv,process.env.MINIPERF_QUALIFICATION_RECEIPT);
});

test('periodic native vus overrides the scenario floor for a two-VU process',
  {skip:!process.env.MINIPERF_K6_PATH && 'requires native k6'},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'k6-measured-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const server=createServer((req,res)=>res.end('ok'));
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>{server.closeAllConnections();return new Promise(done=>server.close(done));});
  const script=join(dir,'two.js'),csv=join(dir,'record.csv');
  await writeFile(script,"import http from 'k6/http'; import {sleep} from 'k6'; export default function(){http.get(__ENV.TARGET);sleep(0.1);}");
  const events=[],ctx={signal:new AbortController().signal,emit:async e=>events.push(e),reportFailure(){}};
  const instance=await loadExecutors.k6.create({scenario:{script},projectDir:dir,artifactsDir:dir,scenarioId:'two',
    concurrency:2,'hold-for':'3s',env:{TARGET:'http://127.0.0.1:'+server.address().port},
    moduleSettings:{cmdline:'--out csv='+csv},captureErrorBodies:false},ctx);
  await runSchedule([{modules:[instance]}],{context:ctx,checkIntervalMs:25});
  const replay=await readCsv(csv);
  const gauges=new Map((await readFile(csv,'utf8')).split('\n').filter(l=>l.startsWith('vus,')).map(l=>{
    const [,second,value]=l.split(',');return [Number(second),Number(value)];
  }));
  const live=events.filter(e=>e.kind==='observation');
  assert.equal(live.length,replay.length);
  for(const rows of [live,replay]){
    assert.ok(rows.some(e=>e.concurrency===2));
    assert.equal(new Set(rows.map(e=>e.partitionId)).size,1);
    for(const row of rows) {
      const expected=Math.max(1,gauges.get(Math.floor(row.timestampMs/1000)) ?? 0);
      assert.equal(row.concurrency,expected);
      assert.equal(row.responseCode,'200');
    }
  }
});

test('a successful native k6 process with no request samples fails the CLI run',
  {skip:!process.env.MINIPERF_K6_PATH && 'requires native k6'}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'k6-empty-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  // Without the k6/http import the iterations themselves would be the results.
  await writeFile(join(dir, 'empty.js'), "import http from 'k6/http'; export default function() {}");
  await writeFile(join(dir, 'plan.json'), JSON.stringify({
    settings:{'artifacts-dir':'out'},
    execution:[{executor:'k6', scenario:'quiet', iterations:1}],
    scenarios:{quiet:{script:'empty.js'}},
    modules:{k6:{path:process.env.MINIPERF_K6_PATH}},
  }));
  await assert.rejects(promisify(execFile)(process.execPath, [resolve('dist/cli.js'), '-n', 'plan.json'], {cwd:dir}),
    error => error.code === 1 && /k6 completed without request observations/.test(error.stdout + error.stderr));
  assert.equal((await readFile(join(dir, 'out', 'maxoperf-kpis.ldjson'), 'utf8')).trim(), '');
});
