// tier: integration
// Failed responses are captured the same on one core and on several, and capture never refuses a platform run.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stringify} from 'yaml';
import {runJourney} from '../dist/journey/api.js';
import {readEvidence} from '../dist/evidence.js';

const chrome=process.env.MINIPERF_TEST_CHROME;
const SECRET='sekret-body-value-77';

async function server(t,answer){
  const hits={};
  const app=createServer((req,res)=>{
    hits[req.url]=(hits[req.url]??0)+1;
    const {status,body='ok'}=answer(req.url);
    res.writeHead(status,{'Content-Type':'application/json'}).end(body);
  });
  app.listen(0,'127.0.0.1');
  await once(app,'listening');
  t.after(()=>{app.closeAllConnections();app.close();});
  return {hits,origin:'http://127.0.0.1:'+app.address().port};
}

// A platform run of `execution`, with capture on, on `cores`.
async function platform(t,{origin,steps,execution,cores,extra={},signal=t.signal,onSample,settings={}}){
  const dir=await mkdtemp(join(tmpdir(),'capture-cores-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'shop.yaml'),manifestPath=join(dir,'manifest.json'),out=join(dir,'out');
  const executor=execution.executor??'http';
  await writeFile(file,stringify({version:1,baseURL:origin,...extra,scenarios:{shop:{steps}},execution:[{scenario:'shop',executor,...execution}]}));
  await writeFile(manifestPath,JSON.stringify({version:1,scenarios:[{executor,scenarioRef:'shop',scenarioId:'scn-0000000001',executionIndex:0,artifactStem:'00-scn-0000000001'}]}));
  const samples=[],warnings=[];
  const assignment={runId:'run-1',runnerId:'worker-1',manifestPath,captureErrorBodies:true,platformRun:true};
  let report,error;
  try {report=await runJourney(file,{directory:out,signal,cores,sample:s=>{samples.push(s);onSample?.(samples.length);},onWarning:w=>warnings.push(w),assignment,...settings});}
  catch(e){error=e;}
  const name=(await readdir(out).catch(()=>[])).find(f=>f.startsWith('maxoperf-error-bodies.'));
  return {report,error,samples,warnings,out,dir,items:name?readEvidence(join(out,name)):undefined,name};
}
const bad=(label,path)=>({transaction:label,steps:[{label,request:{url:path,status:200}}]});
const mixed=[bad('ok','/ok'),bad('nf','/missing'),bad('boom','/boom')];
const answer=url=>url==='/ok'?{status:200}:url==='/missing'?{status:404,body:'{"status":404,"error":"Not Found"}'}:{status:500,body:'{"status":500,"error":"Internal Server Error","secret":"'+SECRET+'"}'};
const groups=items=>[...new Set(items.map(i=>[i.scenario_ref,i.step_label??'',i.sample_label,i.response_code,i.error_key].join('|')))].sort();
const counts=samples=>{
  const c={};
  for(const s of samples){const k=[s.sampleKind,s.label,s.outcome].join('|');c[k]=(c[k]??0)+1;}
  return c;
};

test('1 core and 4 cores give the same groups of failures and the same samples',{timeout:90000},async t=>{
  const {origin}=await server(t,answer);
  const execution={iterations:10,concurrency:8,onFailure:'next-transaction'};
  const one=await platform(t,{origin,steps:mixed,execution,cores:1});
  const four=await platform(t,{origin,steps:mixed,execution,cores:4});
  assert.equal(one.error,undefined,one.error?.message);
  assert.equal(four.error,undefined,four.error?.message);
  assert.ok(one.items.length>0);
  assert.deepEqual(groups(four.items),groups(one.items));
  assert.deepEqual(counts(four.samples),counts(one.samples));
  // Never more than the store keeps for an error: the first, the last, the last five.
  assert.ok(four.items.length<=7*groups(four.items).length);
});

test('a target that always fails for 10 s on 4 cores: memory stays bounded and no sample is lost',{timeout:90000},async t=>{
  const {origin,hits}=await server(t,()=>({status:500,body:'{"status":500,"error":"Internal Server Error"}'}));
  let peak=0;
  const timer=setInterval(()=>{peak=Math.max(peak,process.memoryUsage().rss);},200);
  const before=process.memoryUsage().rss;
  const got=await platform(t,{origin,steps:[bad('boom','/boom')],cores:4,execution:{duration:'10s',concurrency:64,onFailure:'next-transaction'}});
  clearInterval(timer);
  assert.equal(got.error,undefined,got.error?.message);
  const requests=got.samples.filter(s=>s.sampleKind==='request');
  assert.ok(requests.length>1000,'requests: '+requests.length);
  assert.equal(requests.length,hits['/boom']);
  assert.ok(requests.every(s=>s.error));
  assert.ok(peak-before<600*1024*1024,'rss grew by '+Math.round((peak-before)/1048576)+' MiB');
  assert.ok(got.items.length>0&&got.items.length<=7);
});

test('a secret in a response body is masked in the capture file and everywhere else',{timeout:60000},async t=>{
  const {origin}=await server(t,answer);
  const got=await platform(t,{origin,steps:[bad('boom','/boom')],cores:2,execution:{iterations:20,concurrency:4,onFailure:'next-transaction'},
    settings:{secrets:{PASS:SECRET}}});
  assert.equal(got.error,undefined,got.error?.message);
  assert.ok(got.items.length>0);
  for(const name of await readdir(got.out,{recursive:true})){
    const bytes=await readFile(join(got.out,name)).catch(()=>Buffer.alloc(0));
    assert.ok(!bytes.includes(SECRET),name);
  }
});

test('a stop during the run leaves a valid capture file',{timeout:60000},async t=>{
  const {origin}=await server(t,()=>({status:500}));
  const stop=new AbortController();
  // Stop once traffic runs: threads may need seconds to start on a busy machine.
  const got=await platform(t,{origin,steps:[bad('boom','/boom')],cores:4,signal:AbortSignal.any([t.signal,stop.signal]),onSample:n=>{if(n===600)stop.abort();},
    execution:{duration:'30s',concurrency:32,onFailure:'next-transaction'}});
  assert.ok(got.name,'the file is written after a stop');
  assert.ok(got.items.length>0);
});

test('a browser-only file: a platform run goes on without a warning, a reviewed run is refused',{timeout:90000,skip:!chrome&&'MINIPERF_TEST_CHROME is not set'},async t=>{
  const {origin}=await server(t,()=>({status:200,body:'<html><body>hi</body></html>'}));
  const dir=await mkdtemp(join(tmpdir(),'capture-browser-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'shop.yaml'),manifestPath=join(dir,'manifest.json');
  await writeFile(file,stringify({version:1,baseURL:origin,scenarios:{shop:{steps:[{go:origin+'/'}]}},
    execution:[{scenario:'shop',executor:'browser',concurrency:1,iterations:1}]}));
  await writeFile(manifestPath,JSON.stringify({version:1,scenarios:[{executor:'browser',scenarioRef:'shop',scenarioId:'scn-0000000001',executionIndex:0,artifactStem:'00-scn-0000000001'}]}));
  const assignment={runId:'run-1',runnerId:'worker-1',manifestPath,captureErrorBodies:true};
  const warnings=[];
  const report=await runJourney(file,{directory:join(dir,'a'),signal:t.signal,assignment:{...assignment,platformRun:true},onWarning:w=>warnings.push(w)});
  assert.equal(report.completed,1);
  assert.equal(warnings.filter(w=>/Failed-exchange capture is off/.test(w)).length,0,warnings.join('\n'));
  await assert.rejects(runJourney(file,{directory:join(dir,'b'),signal:t.signal,frozen:true,assignment}),/Managed capture requires HTTP request steps/);
});
