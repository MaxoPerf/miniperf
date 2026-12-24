// tier: integration
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';
import {runJourney} from '@maxoperf/miniperf';

// A stand-in k6 that sends one check through the runtime bridge and reports one request.
const fakeK6=(mark,holdMs)=>`#!${process.execPath}
const fs=require('node:fs');
(async()=>{
  fs.writeFileSync(${JSON.stringify(mark)},String(process.pid));
  await new Promise(done=>setTimeout(done,${holdMs}));
  const reply=await fetch('http://127.0.0.1:'+process.env.MINIPERF_RUNTIME_PORT+'/v2/evaluate',{method:'POST',
    headers:{authorization:'Bearer '+process.env.MINIPERF_RUNTIME_TOKEN,'content-type':'application/json','x-miniperf-attempt':'a'.repeat(32)},
    body:JSON.stringify({scenario:'books',stepId:/mp-api-[a-f0-9]+/.exec(fs.readFileSync('main.js','utf8'))[0],vu:1,iteration:0,status:200,body:'ready'})});
  if(!reply.ok)process.exit(1);
  const time='2025-01-01T00:00:00Z';
  fs.writeFileSync(process.argv[process.argv.indexOf('--out')+1].slice(5),[
    {type:'Point',metric:'http_req_duration',data:{time,value:1,tags:{name:'lookup',status:'200',expected_response:'true'}}},
    {type:'Point',metric:'checks',data:{time,value:1,tags:{check:'lookup HTTP 200'}}},
  ].map(JSON.stringify).join('\\n'));
})();
`;
const provider={async decideApi(_instruction,evidence){
  return {schemaVersion:2,kind:'assertion',observationId:evidence.observationId,outcome:'pass'};
}};

async function fixture(t,holdMs){
  const root=await mkdtemp(join(tmpdir(),'native-drain-'));
  const binary=join(root,'k6'),mark=join(root,'started');
  await writeFile(binary,fakeK6(mark,holdMs),{mode:0o700});
  const prior=process.env.MINIPERF_K6_PATH;
  process.env.MINIPERF_K6_PATH=binary;
  t.after(async()=>{
    if(prior===undefined)delete process.env.MINIPERF_K6_PATH;else process.env.MINIPERF_K6_PATH=prior;
    await rm(root,{recursive:true,force:true});
  });
  const file=join(root,'books.yaml');
  await writeFile(file,JSON.stringify({version:1,execution:[{executor:'http',driver:'k6',scenario:'books',concurrency:1,iterations:1}],
    scenarios:{books:{steps:[{id:'lookup',request:{url:'https://example.invalid/',status:200}},
      {id:'checked',ai:{mode:'runtime',action:'assert',instruction:'Ready?'}}]}}}));
  const drain=new AbortController();
  const started=()=>readFile(mark,'utf8').catch(()=>undefined);
  const run=options=>runJourney(file,{allowGenerated:true,provider,signal:t.signal,drainSignal:drain.signal,
    directory:join(root,'results'),...options});
  async function running(){
    for(let i=0;i<500&&!await started();i++)await delay(10);
    return Number(await started());
  }
  return {run,drain,running,started};
}
const posix={skip:process.platform==='win32',timeout:20000};

test('a drained native driver that finishes within the grace reports drained',posix,async t=>{
  const {run,drain,running}=await fixture(t,500);
  const result=run({drainGraceMs:10000});
  await running();
  drain.abort();
  const report=await result;
  assert.deepEqual({completed:report.completed,failed:report.failed,drained:report.drained},{completed:1,failed:0,drained:true});
});

test('a native driver still running after the drain grace reports cancelled users and an uncertain sample, like the built-in engine',posix,async t=>{
  const {run,drain,running}=await fixture(t,15000);
  const samples=[];
  const result=run({drainGraceMs:200,sample:row=>samples.push(row)});
  const pid=await running();
  drain.abort();
  const report=await result;
  assert.deepEqual({completed:report.completed,failed:report.failed,cancelled:report.cancelled,drained:report.drained},
    {completed:0,failed:0,cancelled:1,drained:true});
  assert.equal(samples.at(-1).error.code,'UNCERTAIN');
  assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
});

test('a drain before launch starts no native program',posix,async t=>{
  const {run,drain,started}=await fixture(t,0);
  drain.abort();
  const report=await run({});
  assert.deepEqual({completed:report.completed,drained:report.drained},{completed:0,drained:true});
  assert.equal(await started(),undefined);
});
