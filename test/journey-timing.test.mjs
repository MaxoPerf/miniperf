// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {inferVersion,validate} from '@maxoperf/miniperf/schemas';
import {runJourney} from '@maxoperf/miniperf';
import {externalReport} from '../dist/journey/local-report.js';

async function fixture(t,respond,request={}) {
  const root=await mkdtemp(join(tmpdir(),'journey-timing-'));
  const server=createServer(respond);
  t.after(async()=>{
    server.closeAllConnections();
    server.close();
    await rm(root,{recursive:true,force:true});
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const file=join(root,'shop.yaml'),manifestPath=join(root,'manifest.json');
  const url='http://127.0.0.1:'+server.address().port+'/private-start';
  const steps=[{request:{url,...request}}];
  await writeFile(file,JSON.stringify({version:1,execution:[{executor:'http',scenario:'shop'}],scenarios:{shop:{steps}}}));
  const scenarioId='scn-0000000001';
  await writeFile(manifestPath,JSON.stringify({version:1,scenarios:[
    {scenarioId,scenarioRef:'shop',executionIndex:0,artifactStem:'00-'+scenarioId,executor:'http'},
  ]}));
  return async (managed=false,failure)=>{
    const directory=join(root,managed?'worker':'local'),samples=[];
    const assignment=managed?{runId:'demo',runnerId:'east',manifestPath}:undefined;
    const run=runJourney(file,{directory,signal:t.signal,assignment,frozen:true,sample:s=>samples.push(s)});
    if(failure)await assert.rejects(run,failure);
    else await run;
    const kpi=join(directory,'maxoperf-kpis.ldjson');
    const text=await readFile(kpi,'utf8');
    assert.doesNotMatch(text+JSON.stringify(samples),/private-|127\.0\.0\.1/);
    const rows=text.trim().split('\n').map(JSON.parse);
    for(const row of rows)assert.deepEqual(validate('scenario-kpi',inferVersion('scenario-kpi',row),row),[]);
    const requests=samples.filter(s=>s.sampleKind==='request');
    assert.equal(requests.length,1);
    assert.ok(samples.every(s=>s.sampleKind==='request'||!('latencyMs' in s)));
    assert.ok(rows.every(r=>r.sample_kind==='request'||!('Latency' in r||'avg_lt' in r)));
    if(!managed)assert.equal((await externalReport(directory)).request.count,1);
    return {sample:requests[0],rows,kpi,directory};
  };
}

test('one logical latency sums redirect and retry header waits, excluding backoff and the final body',async t=>{
  const hits=[];
  const run=await fixture(t,async(req,res)=>{
    hits.push(req.url);
    await delay(30);
    if(req.url==='/private-start')return res.writeHead(302,{location:'/private-next'}).end();
    if(hits.length%3===2)return res.writeHead(503).end();
    res.writeHead(200).flushHeaders();
    await delay(150);
    res.end('private-body');
  },{retry:{attempts:2,delayMs:100,statuses:[503]}});
  for(const managed of [false,true]){
    const {sample,rows}=await run(managed);
    assert.deepEqual(hits.slice(-3),['/private-start','/private-next','/private-next']);
    assert.equal(sample.responseCode,'200');
    assert.ok(sample.latencyMs>=80);
    assert.ok(sample.elapsedMs-sample.latencyMs>=150);
    const requests=rows.filter(r=>r.sample_kind==='request');
    assert.ok(requests.length>0);
    for(const row of requests){
      assert.equal(row.avg_lt,sample.latencyMs/1000);
      assert.equal(row.Latency,row.avg_lt*1000);
    }
  }
});

test('manual redirects preserve header latency on failed assertions and reject inconsistent saved latency',async t=>{
  const run=await fixture(t,(_,res)=>res.writeHead(302,{location:'/private-next'}).end(),
    {followRedirects:false,status:200});
  const {sample,rows,kpi,directory}=await run(false,/HTTP assertion failed/);
  assert.equal(sample.outcome,'failed_assertion');
  assert.equal(sample.responseCode,'302');
  assert.ok(sample.latencyMs>=0);
  const save=()=>writeFile(kpi,rows.map(r=>JSON.stringify(r)+'\n').join(''));
  const row=rows.find(r=>r.sample_kind==='request');
  row.Latency++;
  await save();
  await assert.rejects(externalReport(directory));
  row.avg_lt=row.avg_lt===0?0.001:0;
  row.Latency=row.avg_lt*1000;
  await save();
  await assert.rejects(externalReport(directory));
  for(const r of rows)if(r.sample_kind==='request'){
    r.avg_lt=(r.elapsed+1)/1000;
    r.Latency=r.avg_lt*1000;
  }
  await save();
  await assert.rejects(externalReport(directory),/invalid journey latency/);
  for(const r of rows){delete r.Latency;delete r.avg_lt;}
  await save();
  assert.equal((await externalReport(directory)).request.failedAssertion,1);
});

test('a disconnect after a redirect has no terminal latency measurement',async t=>{
  const run=await fixture(t,(req,res)=>req.url==='/private-start'
    ?res.writeHead(302,{location:'/private-next'}).end():res.destroy());
  for(const managed of [false,true]){
    const {sample,rows}=await run(managed,/fetch failed/);
    assert.equal(sample.outcome,'failed_error_code');
    assert.ok(!('latencyMs' in sample));
    assert.ok(rows.every(r=>!('Latency' in r||'avg_lt' in r)));
  }
});
