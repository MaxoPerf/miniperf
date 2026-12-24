// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const exec=promisify(execFile), cli=resolve(import.meta.dirname,'../dist/cli.js');
const tool=process.env.MINIPERF_VEGETA_PATH;
const cap=65536;
const binary=Buffer.from([0,255,1,7,128]);
const large=Buffer.concat([Buffer.alloc(cap-1,97),Buffer.from('💡right-of-cap')]);
const partialSecret=Buffer.from('{"password":"fixture-secret-'+'a'.repeat(cap+32)+'"}');
const resources={
  ok:Buffer.from('success-payload-fixture'),text:Buffer.from('{"password":"response-secret-fixture","result":"retry"}'),
  empty:Buffer.alloc(0),binary,exact:Buffer.alloc(cap,98),large,partialSecret,chunked:large,
};
const labels=[...Object.keys(resources),'reset'];
async function suite(t){
  const root=await mkdtemp(join(tmpdir(),'vegeta-evidence-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const temp=join(root,'raw-private');await mkdir(temp);
  const hits=[];
  const wrapper=join(root,'native-tool');
  await writeFile(wrapper, [
    '#!/bin/sh', 'set -eu', 'case "$1" in',
    'attack) for arg in "$@"; do case "$arg" in -max-body=*) echo "$arg" >> "$VEGETA_CAP_LOG";; esac; done ;;',
    'encode) if [ "$VEGETA_CORRUPT_FINAL_ROW" = 1 ]; then "$MINIPERF_VEGETA_PATH" "$@"; echo incomplete-json; exit 0; fi ;;',
    'esac', 'exec "$MINIPERF_VEGETA_PATH" "$@"', '',
  ].join('\n'),{mode:0o700});
  const server=createServer(async(req,res)=>{
    const label=req.url.slice(1).split('?')[0];const chunks=[];for await(const chunk of req)chunks.push(chunk);
    hits.push({label,method:req.method,request:Buffer.concat(chunks).toString()});
    if(label==='reset'){req.socket.destroy();return;}
    const bytes=resources[label];if(!bytes){res.writeHead(404).end();return;}
    const status=label==='ok'?200:503;
    const type=label==='binary'?'application/octet-stream':label==='text'||label==='partialSecret'?'application/json':'text/plain';
    setTimeout(()=>{
      res.writeHead(status,{'Content-Type':type,...(label!=='chunked'&&{'Content-Length':String(bytes.length)}),
        'Set-Cookie':'session=response-cookie-fixture','X-Origin':'owned-loopback'});
      res.end(bytes);
    },status===200?8:170);
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(r=>server.close(r)));
  const origin='http://127.0.0.1:'+server.address().port;
  async function run(name,capture,{corrupt=false,criteria=['fail>0, continue as failed']}={}){
    const out=join(root,name);
    const plan={settings:{'artifacts-dir':out,captureErrorBodies:capture,'check-interval':'25ms'},modules:{vegeta:{path:wrapper}},
      execution:[{executor:'vegeta',scenario:'exchange','scenario-id':'vegeta-local','scenario-ref':'deployed-exchange',artifactStem:'deployment-7',throughput:labels.length,'hold-for':'1s'}],
      scenarios:{exchange:{requests:labels.map(label=>({label,url:origin+'/'+label+(label==='text'?'?token=query-fixture':''),
        method:'POST',headers:{Authorization:'Bearer synthetic-request'},body:'input-payload'}))}},
      reporting:[{module:'passfail',criteria}]};
    const yaml=join(root,name+'.json');await writeFile(yaml,JSON.stringify(plan));
    let code=0,log='';
    try {({stdout:log}=await exec(process.execPath,[cli,'-n',yaml],{cwd:root,env:{...process.env,TMPDIR:temp,TEMP:temp,TMP:temp,VEGETA_CAP_LOG:join(root,name+'.cap'),VEGETA_CORRUPT_FINAL_ROW:corrupt?'1':'0'}}));}
    catch(error){code=error.code;log=error.stdout+error.stderr;}
    const flag=(await readFile(join(root,name+'.cap'),'utf8')).trim();
    assert.equal(flag,'-max-body='+(capture ? cap+1 : 0));
    return {out,code,log};
  }
  return {root,temp,run,hits};
}

async function inspect(dir,...args){
  const {stdout}=await exec(process.execPath,[cli,'inspect',dir,'--tier=request',...args],{maxBuffer:8*1024*1024});
  return JSON.parse(stdout);
}

test('native Vegeta CLI captures only failed request exchanges with bounded native response evidence', {skip:!tool}, async t=>{
  const f=await suite(t);
  for(const capture of [false,true]){
    f.hits.length=0;
    const {out,code,log}=await f.run(capture?'on':'off',capture);
    assert.equal(code,0,log); // The default pass/fail reporter evaluates transactions.
    assert.deepEqual(f.hits.map(h=>h.label).sort(),[...labels].sort());
    assert.ok(f.hits.every(h=>h.method==='POST' && h.request==='input-payload'));
    assert.deepEqual(await readdir(f.temp),[]);
    const rows=(await readFile(join(out,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
    const named=rows.filter(x=>x.label!=='COMBINED'&&x.sample_kind==='request');
    assert.equal(named.filter(x=>x.outcome==='all').reduce((n,x)=>n+x.count,0),labels.length);
    assert.equal(named.filter(x=>x.outcome==='passed').reduce((n,x)=>n+x.count,0),1);
    const pass=named.find(x=>x.label==='ok'&&x.outcome==='passed'), fail=named.find(x=>x.label==='large'&&x.outcome==='failed_error_code');
    assert.ok(Object.keys(pass.rt_hist).map(Number)[0] < Object.keys(fail.rt_hist).map(Number)[0]);
    assert.ok(!rows.some(x=>x.sample_kind==='transaction' && x.count>0));
    const all=await inspect(out);
    const passed=await inspect(out,'--filter=passed');
    const failed=await inspect(out,'--filter=failed_error_code');
    assert.equal(all.summary.count,labels.length);
    assert.equal(passed.summary.count,1);
    assert.equal(failed.summary.count,labels.length-1);
    assert.ok(passed.summary.p95Ms<all.summary.p95Ms);
    assert.ok(passed.summary.p95Ms<failed.summary.p95Ms);
    const files=await readdir(out);
    assert.ok(!files.some(name=>name.startsWith('vegeta-')||/\.(?:gob|jsonl)$/.test(name)));
    const stream=(prefix)=>files.find(name=>name.startsWith(prefix)&&name.endsWith('.json'));
    const path=stream('miniperf-scoped-error-bodies.v1.');
    const legacy=stream('maxoperf-error-bodies.');
    if(!capture){
      assert.equal(path,undefined);
      assert.equal(legacy,undefined);
      assert.deepEqual((await inspect(out,'--show-evidence')).evidence,[]);
      continue;
    }
    assert.ok(path);
    assert.deepEqual(JSON.parse(await readFile(join(out,legacy),'utf8')),[]);
    const raw=await readFile(join(out,path),'utf8'), items=JSON.parse(raw);
    assert.ok(!raw.includes('success-payload-fixture')&&!raw.includes('response-secret-fixture')&&!raw.includes('response-cookie-fixture')&&!raw.includes('query-fixture'));
    const first=Object.fromEntries(items.filter(x=>x.role==='first').map(x=>[x.sample_label,x]));
    assert.deepEqual(Object.keys(first).sort(),labels.filter(x=>x!=='ok').sort());
    for(const [name,item] of Object.entries(first)){
      assert.equal(item.sample_kind,'request');assert.equal(item.capture_source,'vegeta-json');assert.equal(item.executor,'vegeta');assert.equal(item.scenario_id,'vegeta-local');assert.equal(item.scenario_ref,'deployed-exchange');
      assert.equal(item.request.method,'POST');assert.equal(item.request.body_availability,'unavailable');assert.deepEqual(item.request.headers,{});
      assert.equal(item.response.status,name==='reset'?null:503);
      if(name!=='reset'){assert.equal(item.response.headers['set-cookie'],'[REDACTED]');assert.equal(item.response.headers['x-origin'],'owned-loopback');}
    }
    assert.equal(first.text.response.body_text,'{"password":"[REDACTED]","result":"retry"}');
    assert.equal(first.text.response.body_bytes,resources.text.length);
    assert.equal(first.empty.response.body_availability,'known_empty');assert.equal(first.empty.response.body_text,null);
    assert.equal(first.binary.response.body_encoding,'base64');assert.equal(first.binary.response.body_text,binary.toString('base64'));
    assert.equal(first.exact.response.body_truncated,false);assert.equal(first.exact.response.body_text.length,cap);
    assert.equal(first.large.response.body_truncated,true);assert.equal(first.large.response.body_bytes,large.length);
    assert.equal(first.large.response.body_text,'a'.repeat(cap-1));
    assert.equal(first.partialSecret.response.body_truncated,true);assert.ok(!raw.includes('fixture-secret-'));
    assert.equal(first.chunked.response.body_availability,'unavailable');assert.equal(first.reset.response.body_availability,'unavailable');
    const {evidence}=await inspect(out,'--show-evidence');
    assert.equal(evidence.length,items.length);
    assert.ok(evidence.every(row=>row.sample_kind==='request' && row.response.status!==200 && row.capture_source==='vegeta-json'));
    if(process.env.MINIPERF_VEGETA_RECEIPT){
      const samples=Object.fromEntries(Object.entries(first).map(([label,row])=>[label,{
        status:row.response.status,available:row.response.body_availability,
        encoding:row.response.body_encoding,bodyBytes:row.response.body_bytes,truncated:row.response.body_truncated,
      }]));
      await writeFile(process.env.MINIPERF_VEGETA_RECEIPT,JSON.stringify({
        defaultCriterionExit:code,all:all.summary,passed:passed.summary,failed:failed.summary,
        captureRoles:items.length,sourceMaxBodyBytes:cap+1,sourceWhenDisabled:0,requests:f.hits.length,samples,
        firstText:first.text,firstTransportFailure:first.reset,
      },null,2)+'\n');
    }
  }
});

test('native Vegeta CLI cleans raw native files after a partially decoded attack', {skip:!tool}, async t=>{
  const f=await suite(t);
  const {out,code,log}=await f.run('partial',true,{corrupt:true});
  assert.equal(code,1,log);
  assert.match(log,/Invalid vegeta result/);
  assert.equal(f.hits.length,labels.length);
  assert.deepEqual(await readdir(f.temp),[]);
  assert.ok(!(await readdir(out)).some(name=>name.startsWith('vegeta-')||/\.(?:gob|jsonl)$/.test(name)));
  assert.doesNotMatch(log,/input-payload|response-secret-fixture|session=response-cookie-fixture/);
});

test('native Vegeta CLI request-tier criterion fails the run and retains the measured request population', {skip:!tool}, async t=>{
  const f=await suite(t);
  const criteria=[{tier:'request',subject:'fail',condition:'>',threshold:0,stop:false,message:'native request failures'}];
  const {out,code,log}=await f.run('criteria',true,{criteria});
  assert.equal(code,3,log);
  assert.match(log,/native request failures/);
  const passed=await inspect(out,'--filter=passed');
  const failed=await inspect(out,'--filter=failed_error_code','--show-evidence');
  assert.equal(passed.summary.count,1);
  assert.equal(failed.summary.count,labels.length-1);
  assert.ok(passed.summary.p95Ms<failed.summary.p95Ms);
  assert.equal(failed.evidence.length,3*(labels.length-1));
  assert.ok(failed.evidence.every(row=>row.sample_kind==='request'));
  assert.deepEqual(await readdir(f.temp),[]);
  if(process.env.MINIPERF_VEGETA_CRITERIA_RECEIPT){
    await writeFile(process.env.MINIPERF_VEGETA_CRITERIA_RECEIPT,JSON.stringify({
      rule:criteria[0],exit:code,requests:f.hits.length,passed:passed.summary.count,failed:failed.summary.count,
      passedP95Ms:passed.summary.p95Ms,failedP95Ms:failed.summary.p95Ms,errorRoles:failed.evidence.length,
    },null,2)+'\n');
  }
});
