// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {stringify} from 'yaml';
import {compileJourney,inspectFrozenJourneyBundle,packJourney,previewJourneyBundle,runJourney} from '@maxoperf/miniperf';
import {reader} from './helpers-reader.mjs';

const secrets={PASS:'sensitive-value+/=42'};
const encoded=Buffer.from('visitor:'+secrets.PASS).toString('base64');
const basic='Basic '+encoded;
function safe(text){
  for(const value of [secrets.PASS,encoded,encodeURIComponent(secrets.PASS)])assert.ok(!text.includes(value));
}

async function setup(t,extra=[]){
  const root=await mkdtemp(join(tmpdir(),'mp-managed-secret-'));
  const traffic=[],samples=[];
  const server=createServer((req,res)=>{
    traffic.push([req.headers['x-private'],req.headers.authorization]);
    res.setHeader('X-Reply',req.headers.authorization??'');
    res.end(JSON.stringify({reply:req.headers['x-private']}));
  });
  t.after(async()=>{
    server.closeAllConnections();
    server.close();
    await rm(root,{recursive:true,force:true});
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port;
  const file=join(root,'shop.yaml'),manifestPath=join(root,'assignment.json'),directory=join(root,'out');
  const signal=AbortSignal.timeout(10000);
  const assignment={runId:'run-1',runnerId:'worker-1',manifestPath};
  await writeFile(manifestPath,JSON.stringify({version:1,scenarios:[
    {executor:'http',executionIndex:0,scenarioRef:'shop',scenarioId:'scn-0000000000',artifactStem:'00-scn-0000000000'}
  ]}));
  await writeFile(file,stringify({execution:[{scenario:'shop',executor:'http'}],headers:{'X-Private':'${secret.PASS}'},
    scenarios:{shop:{steps:[{use:'./echo.yaml'},...extra]}}}));
  await writeFile(join(root,'echo.yaml'),stringify({steps:[
    {request:{url,auth:{username:'visitor',password:'${secret.PASS}'},
      extract:{echo:{header:'X-Reply'},bodyEcho:'$.reply'}},save:'response'},
    {assert:{actual:'${bodyEcho}',equals:'${secret.PASS}'}},
    {assert:{actual:'${response.headers.x-reply}',equals:'${echo}'}}
  ]}));
  const options={directory,signal,assignment,frozen:true,secrets,sample:sample=>samples.push(sample)};
  const run=patch=>runJourney(file,{...options,...patch});
  await compileJourney(file,{signal,secrets});
  async function checkResults(){
    assert.deepEqual(traffic,[[secrets.PASS,basic]]);
    assert.ok(samples.some(s=>s.sampleKind==='request'&&s.responseCode==='200'));
    safe(JSON.stringify(samples));
    for(const name of await readdir(directory))safe(await readFile(join(directory,name),'utf8'));
  }
  return {root,file,signal,traffic,run,checkResults};
}

test('managed headers and echoes can be reused without entering compilation, results or samples',async t=>{
  const {root,file,signal,run,checkResults}=await setup(t);
  const archive=join(root,'bundle.json');
  const {revision}=previewJourneyBundle(file);
  await packJourney(file,archive,revision);
  const report=await inspectFrozenJourneyBundle(archive,revision,signal);
  assert.deepEqual(report.bindings,{secret:['PASS'],env:[]});
  safe(JSON.stringify(report));
  const {files}=JSON.parse(await readFile(archive,'utf8'));
  assert.ok(files['shop.lock.yaml']);
  for(const data of Object.values(files))safe(Buffer.from(data,'base64').toString('utf8'));
  const result=await run();
  assert.equal(result.completed,1);
  safe(JSON.stringify(result));
  await checkResults();
});

// A server can echo transformed authentication data. Exact secret replacement
// cannot sanitize the encoded Authorization header in a later failure.
for(const [name,step] of [
  ['timeout',{request:{url:'https://unused.invalid',timeout:'${echo}'}}],
  ['queue',{pop:{queue:'${echo}',timeoutMs:1}}],
  ['assertion',{assert:{actual:'${echo}',equals:'unexpected'}}],
])test('managed '+name+' failures do not print encoded echoes',async t=>{
  const {run,checkResults}=await setup(t,[step]);
  await assert.rejects(run(),error=>{safe(error.stack);return true;});
  await checkResults();
});

test('managed secrets never reach debug callbacks, trusted execution or runtime AI',async t=>{
  const {run,traffic}=await setup(t);
  let called=false;
  const mark=()=>{called=true;};
  for(const patch of [
    {debug:{beforeStep:mark,afterStep:mark,fixture:mark}},
    {trustTools:true},
    {runtimeProvider:{decide:mark}},
    {frozen:false,compileProvider:{compile:mark}},
  ])await assert.rejects(run(patch),/managed.*secret/i);
  assert.equal(called,false);
  assert.deepEqual(traffic,[]);
});

test('managed secrets reject runtime steps before making earlier requests',async t=>{
  const {run,traffic}=await setup(t,[{ai:{mode:'runtime',action:'assert',instruction:'Check the cart'}}]);
  await assert.rejects(run(),/managed.*secret/i);
  assert.deepEqual(traffic,[]);
});

test('native AI compilation locks the secret reference and keeps its value out of the bundle',async t=>{
  const {root,file,signal,traffic}=await setup(t);
  await writeFile(file,stringify({scenarios:{shop:{steps:[
    {ai:'Type "${secret.PASS}" into #password'}
  ]}}}));
  const receipt=await compileJourney(file,{signal,secrets,provider:reader});
  safe(JSON.stringify(receipt));
  assert.ok(reader.calls.length);
  safe(JSON.stringify(reader.calls));
  const lock=await readFile(join(root,'shop.lock.yaml'),'utf8');
  assert.ok(lock.includes('${secret.PASS}'));
  safe(lock);
  const archive=join(root,'compiled.json');
  const {revision}=previewJourneyBundle(file);
  await packJourney(file,archive,revision);
  const report=await inspectFrozenJourneyBundle(archive,revision,signal);
  assert.deepEqual(report.bindings,{secret:['PASS'],env:[]});
  assert.equal(report.plan.executions[0].runtime,false);
  safe(JSON.stringify(report));
  assert.deepEqual(traffic,[]);
});

test('live browser duration errors exclude typed values before a browser action', {
  skip:!process.env.MINIPERF_TEST_CHROME&&'Set MINIPERF_TEST_CHROME to a Chrome executable',
},async t=>{
  const {file,signal}=await setup(t);
  await writeFile(file,stringify({browser:{name:'chrome',executablePath:process.env.MINIPERF_TEST_CHROME},
    scenarios:{shop:{steps:[{pauseFor:'${secret.PASS}'}]}}}));
  await assert.rejects(compileJourney(file,{signal,secrets,live:true,trustTools:true}),error=>{
    assert.match(error.message,/duration/i);
    safe(error.stack);
    return true;
  });
});
