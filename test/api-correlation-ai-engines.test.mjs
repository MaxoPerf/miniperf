// tier: integration
// A provider-proposed correlation rule, approved or wrongly matched, replayed on every installed engine.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stringify} from 'yaml';
import {compileNativeApi} from '../dist/journey/api-native-export.js';
import {correlationCommand} from '../dist/journey/api-correlation-cli.js';
import {createProvider} from '../dist/journey/provider.js';
import {runGatling,runJMeter,runK6,runLocust,serve,skipGatling,skipJMeter,skipK6,skipLocust} from './api-intent-fixture.mjs';

/** Both recordings show the same value twice, so `$.book.id` and `$.other` are rival producers. */
async function review(t,pick){
  const cwd=await mkdtemp(join(tmpdir(),'ai-correlation-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  let produced=0,calls=0;
  const pending=new Set(),consumed=[];
  const {base,log}=await serve(t,(req,res,body)=>{
    const url=new URL(req.url,'http://127.0.0.1');
    res.setHeader('content-type','application/json');
    if(url.pathname==='/v1/chat/completions'){
      calls++;
      const {candidates}=JSON.parse(JSON.parse(body).messages[1].content);
      return res.writeHead(200).end(JSON.stringify({choices:[{message:{content:JSON.stringify({ids:[candidates.find(c=>c.path===pick).id]})},finish_reason:'stop'}]}));
    }
    if(url.pathname==='/new'){
      const id='id /?🐝+&% '+(++produced);
      pending.add(id);
      return res.writeHead(200).end(JSON.stringify({book:{id},other:'stale'}));
    }
    const item=url.searchParams.get('item');
    consumed.push(item);
    res.writeHead(pending.delete(item)?200:400).end('{}');
  });
  const file=join(cwd,'api.yaml'),recordings=join(cwd,'visits.json'),output=join(cwd,'approved');
  await writeFile(file,stringify({version:1,execution:[{executor:'http',scenario:'shop',concurrency:1,iterations:2}],
    scenarios:{shop:{steps:['new','lookup'].map(id=>({id,request:{url:base+'/'+id,status:200}}))}}}));
  await writeFile(recordings,JSON.stringify(['recorded-one','recorded-two'].map(id=>[
    {id:'new',url:base+'/new',status:200,body:JSON.stringify({book:{id},other:id})},
    {id:'lookup',url:base+'/lookup?item='+id,status:200,body:'{}'},
  ])));
  const provider=createProvider({provider:'local',model:'fixture',signal:t.signal,endpoint:base+'/v1'});
  const reviewFile=join(cwd,'review.json');
  await correlationCommand({file,recordings,reviewFile,json:true,provider,signal:t.signal});
  const report=JSON.parse(await readFile(reviewFile,'utf8'));
  const approve=acceptAmbiguous=>correlationCommand({file,recordings,json:true,signal:t.signal,
    approval:{digest:report.digest,ids:report.recommended,output,acceptAmbiguous}});
  return {log,consumed,report,approve,output,calls:()=>calls,
    approved:()=>readFile(join(output,'api.yaml'),'utf8')};
}

for(const [engine,skip,run] of [['k6',skipK6,runK6],['locust',skipLocust,runLocust],['jmeter',skipJMeter,runJMeter],['gatling',skipGatling,runGatling]]){
  test(`${engine} replays an approved AI proposal with fresh values and no inference`,{skip,timeout:150000},async t=>{
    const r=await review(t,'$.book.id');
    const [proposal]=r.report.candidates.filter(c=>r.report.recommended.includes(c.id));
    assert.equal(r.report.method,'ai');
    assert.equal(proposal.ambiguous,true);
    assert.match(proposal.evidence,/^[0-9a-f]{64}$/);
    assert.deepEqual(proposal.alternatives,['new $.other']);
    assert.doesNotMatch(JSON.stringify(r.report),/recorded-/);
    await r.approve(true);
    const result=await run(t,compileNativeApi(await r.approved(),engine).files);
    assert.equal(result.code,0,result.stderr+result.stdout);
    assert.deepEqual(r.log.slice(1),[['GET','/new',200],['GET','/lookup',200],['GET','/new',200],['GET','/lookup',200]]);
    assert.deepEqual(r.consumed,['id /?🐝+&% 1','id /?🐝+&% 2']);
    assert.equal(r.calls(),1);
  });
  test(`${engine} rejects a wrong AI match at review and fails it at run time`,{skip,timeout:150000},async t=>{
    const r=await review(t,'$.other');
    await assert.rejects(r.approve(false),/explicit acceptance/);
    await assert.rejects(stat(r.output),{code:'ENOENT'});
    // A reviewer who overrides the gate still cannot get a passing run out of the wrong producer.
    await r.approve(true);
    const result=await run(t,compileNativeApi(await r.approved(),engine).files);
    assert.notEqual(result.code,0,result.stdout);
    assert.deepEqual(r.log.slice(1,3),[['GET','/new',200],['GET','/lookup',400]]);
    assert.deepEqual([...new Set(r.consumed)],['stale']);
    assert.equal(r.calls(),1);
  });
}
