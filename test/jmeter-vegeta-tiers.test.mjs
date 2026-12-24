// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { SaxesParser } from 'saxes';

const exec = promisify(execFile), cli = resolve('dist/cli.js');
const native = process.env.MINIPERF_JMETER_PATH && process.env.MINIPERF_VEGETA_PATH;
const lines = text => text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
function parentSamples(xml) {
  const parser=new SaxesParser(), result=[];
  let depth=0;
  parser.on('opentag',tag=>{
    if(++depth===2 && ['sample','httpSample'].includes(tag.name)) result.push(tag.attributes);
  });
  parser.on('closetag',()=>{depth--;});
  parser.write(xml).close();
  return result;
}
function histogram(values) {
  const bins={};
  for(const ms of values) bins[ms]=(bins[ms]??0)+1;
  return bins;
}
function percentile(values,percent) {
  const ranked=[...values].sort((a,b)=>a-b);
  return ranked[Math.ceil(percent*ranked.length/100)-1]??null;
}
function nativeRequestBin(ns) {
  const whole=Math.floor(ns/1e6), fraction=ns%1e6;
  return whole + Number(fraction>500000 || (fraction===500000 && whole%2===1));
}
function nativeTransactionBin(ms) {
  const width=ms<2048?1:2**(Math.floor(Math.log2(ms))-10);
  return Math.floor(ms/width)*width+width-1;
}
async function runCli(cwd,env,args,expected=0) {
  let code=0,stdout='',stderr='';
  try { ({stdout,stderr}=await exec(process.execPath,[cli,...args],{cwd,env,timeout:90000,maxBuffer:8*1024*1024})); }
  catch(e){code=e.code;stdout=e.stdout;stderr=e.stderr;}
  assert.equal(code,expected,stdout+'\n'+stderr);
  return stdout;
}

test('native JMeter and Vegeta keep root and request cohorts separate through inspect and replay', {skip:!native,timeout:150000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'jmeter-vegeta-tier-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  // Capture fixture-owned native output before the adapters remove their private streams.
  const env={...process.env,HOME:dir,USERPROFILE:dir,TEST_NATIVE_RAW:dir};
  const jmeter=join(dir,'jmeter'), vegeta=join(dir,'vegeta');
  await writeFile(jmeter,`#!/bin/sh
set -eu
sample=''
previous=''
for arg in "$@"; do
  if [ "$previous" = '-l' ]; then sample="$arg"; fi
  previous="$arg"
done
"$MINIPERF_JMETER_PATH" "$@"
if [ -n "$sample" ]; then cp "$sample" "$TEST_NATIVE_RAW/source.jtl"; fi
`,{mode:0o700});
  await writeFile(vegeta,`#!/bin/sh
set -eu
if [ "$1" = encode ]; then
  "$MINIPERF_VEGETA_PATH" "$@" > "$TEST_NATIVE_RAW/source.jsonl"
  cat "$TEST_NATIVE_RAW/source.jsonl"
else
  exec "$MINIPERF_VEGETA_PATH" "$@"
fi
`,{mode:0o700});
  const hits=[];
  const server=createServer((req,res)=>{
    hits.push(req.url);
    const bad=req.url==='/unavailable';
    const body=bad?'{"token":"authored-fixture-value","message":"try again"}':'ok';
    setTimeout(()=>res.writeHead(bad?503:200,{'Content-Type':bad?'application/json':'text/plain',
      'Content-Length':Buffer.byteLength(body),'Set-Cookie':'session=authored-cookie'}).end(body),bad?600:10);
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(()=>{server.closeAllConnections();return new Promise(done=>server.close(done));});
  const base='http://127.0.0.1:'+server.address().port;
  const live=join(dir,'live'), replay=join(dir,'replay');
  const rule={tier:'request',subject:'fail',label:'checkout',condition:'>',threshold:0,stop:false,message:'request failure observed'};
  const common={settings:{'artifacts-dir':live,captureErrorBodies:true},reporting:[{module:'passfail',criteria:[rule]}]};
  const input={...common,modules:{jmeter:{path:jmeter},vegeta:{path:vegeta}},execution:[
    {executor:'jmeter',scenario:'root','scenario-id':'root','scenario-ref':'checkout',iterations:1,concurrency:1},
    {executor:'vegeta',scenario:'requests','scenario-id':'http','scenario-ref':'checkout',throughput:5,'hold-for':'4s'}],
    scenarios:{root:{'force-parent-sample':true,requests:[{transaction:'checkout',do:[{url:base+'/root',label:'parent probe'}]}]},
      requests:{requests:Array.from({length:20},(_,i)=>({url:base+(i===19?'/unavailable':'/ok'),label:'checkout'}))}}};
  await writeFile(join(dir,'live.json'),JSON.stringify(input));
  assert.match(await runCli(dir,env,['-n','live.json'],3),/request failure observed/);
  assert.deepEqual(histogram(hits),{'/root':1,'/ok':19,'/unavailable':1});
  const xml=await readFile(join(dir,'source.jtl'),'utf8'), jt=parentSamples(xml);
  const ve=lines(await readFile(join(dir,'source.jsonl'),'utf8'));
  assert.equal(jt.length,1); assert.equal(jt[0].lb,'checkout'); assert.equal(jt[0].s,'true');
  assert.equal(ve.length,20); assert.equal(ve.filter(row=>row.code===200).length,19);
  const failed=ve.filter(row=>row.code===503);assert.equal(failed.length,1);
  assert.equal(Buffer.from(failed[0].body,'base64').toString(),'{"token":"authored-fixture-value","message":"try again"}');
  const nativeRows=[
    {tier:'transaction',sec:Math.floor(Number(jt[0].ts)/1000),ms:nativeTransactionBin(Number(jt[0].t)),outcome:'passed'},
    ...ve.map(row=>({tier:'request',sec:Math.floor(Date.parse(row.timestamp)/1000),ms:nativeRequestBin(row.latency),
      outcome:row.code===200?'passed':'failed_error_code'}))];
  const before=[...hits];
  const paths=await readdir(live);
  const bodyFile=paths.find(f=>f.startsWith('miniperf-scoped-error-bodies.v1.'));
  const bodyText=await readFile(join(live,bodyFile),'utf8'), roles=JSON.parse(bodyText);
  assert.doesNotMatch(bodyText,/authored-fixture-value|authored-cookie/);
  assert.deepEqual(roles.map(row=>row.role).sort(),['first','last','last_n']);
  for(const item of roles){
    assert.equal(item.sample_kind,'request');assert.equal(item.scenario_id,'http');assert.equal(item.response.status,503);
    assert.deepEqual(JSON.parse(item.response.body_text),{token:'[REDACTED]',message:'try again'});
    assert.equal(item.response.headers['set-cookie'],'[REDACTED]');
  }
  await writeFile(join(dir,'replay.json'),JSON.stringify({...common,settings:{...common.settings,'artifacts-dir':replay},
    execution:[{executor:'external-results-loader','data-file':join(live,'maxoperf-kpis.ldjson'),'errors-file':join(live,'maxoperf-errors.ldjson')}]}));
  assert.match(await runCli(dir,env,['-n','replay.json'],3),/request failure observed/);
  assert.deepEqual(hits,before);
  const summaries={}, records={};
  for(const [name,out] of [['live',live],['replay',replay]]){
    const allRows=lines(await readFile(join(out,'maxoperf-kpis.ldjson'),'utf8'));
    const rows=allRows.filter(row=>row.label==='checkout');
    const combined=allRows.filter(row=>row.label==='COMBINED');
    assert.equal(rows.length,combined.length);
    for(const row of rows) {
      const match=combined.filter(other=>other.sample_kind===row.sample_kind && other.executor===row.executor &&
        other.scenario_id===row.scenario_id && other.timestamp===row.timestamp && other.outcome===row.outcome);
      assert.equal(match.length,1);
      assert.equal(match[0].count,row.count);
      assert.deepEqual(match[0].rt_hist,row.rt_hist);
    }
    const errors=lines(await readFile(join(out,'maxoperf-errors.ldjson'),'utf8')).filter(row=>row.label==='checkout');
    assert.equal(errors.reduce((n,row)=>n+row.sample_count,0),1);
    assert.equal(errors[0].responseCode,'503');assert.equal(errors[0].executor,'vegeta');
    assert.equal(errors[0].sample_kind,'request');assert.equal(errors[0].scenario_id,'http');
    assert.equal(errors[0].step_label,'');
    records[name]={rows,errors,combinedRows:combined.length};
    for(const tier of ['transaction','request','step']){
      summaries[name]??={};
      const scope=nativeRows.filter(r=>r.tier===tier);
      for(const outcome of ['all','passed','failed_error_code']){
        const selected=scope.filter(r=>outcome==='all'||r.outcome===outcome);
        const bins=histogram(selected.map(row=>row.ms));
        const retained=rows.filter(r=>r.sample_kind===tier&&r.outcome===outcome);
        assert.equal(retained.reduce((n,r)=>n+r.count,0),selected.length);
        for(const second of new Set(selected.map(r=>r.sec))) {
          const bucket=retained.filter(r=>r.timestamp===second);
          assert.equal(bucket.length,1);
          assert.deepEqual(bucket[0].rt_hist,histogram(selected.filter(r=>r.sec===second).map(r=>r.ms)));
        }
        const flags=['inspect',out,'--tier='+tier,outcome==='passed'?'--exclude-failed-transactions':'--filter='+outcome,'--show-evidence'];
        const result=JSON.parse(await runCli(dir,env,flags));
        const summary=result.summary, expected=selected.map(row=>row.ms);
        assert.equal(summary.count,expected.length);
        const failures=selected.filter(row=>row.outcome==='failed_error_code').length;
        assert.equal(summary.knownFailures,failures);
        assert.equal(summary.errors.reduce((count,error)=>count+error.count,0),failures);
        assert.equal(summary.p95Ms,percentile(expected,95));
        assert.equal(summary.p99Ms,percentile(expected,99));
        if(expected.length)assert.deepEqual(summary.rtHist,bins);
        assert.equal(result.evidence.length,name==='live'&&tier==='request'&&outcome!=='passed'?3:0);
        summaries[name][tier+'/'+outcome]={count:summary.count,p95:summary.p95Ms,p99:summary.p99Ms,bins:summary.rtHist};
      }
      const plain=await runCli(dir,env,['inspect',out,'--tier='+tier,'--plain']);
      assert.ok(plain.includes('all '+tier+'s '+scope.length+', known failures '+scope.filter(s=>s.outcome!=='passed').length),plain);
    }
  }
  assert.deepEqual(summaries.live,summaries.replay);
  assert.ok(summaries.live['request/all'].p99 > summaries.live['request/passed'].p99);
  assert.deepEqual(hits,before);
  if(process.env.MINIPERF_CROSS_TIER_RECEIPT){
    await mkdir(process.env.MINIPERF_CROSS_TIER_RECEIPT,{recursive:true});
    const receipt={nativeJmeterXml:xml,nativeJmeter:jt,nativeFailedRequest:failed[0],nativeVegeta:ve.map(r=>({seq:r.seq,timestamp:r.timestamp,latency:r.latency,code:r.code,method:r.method,
      path:new URL(r.url).pathname,body:r.body})),hits:histogram(hits),addedDuringReplay:0,rule,roles,records,summaries};
    await writeFile(join(process.env.MINIPERF_CROSS_TIER_RECEIPT,'native-to-saved.json'),JSON.stringify(receipt,null,2)+'\n');
  }
});
