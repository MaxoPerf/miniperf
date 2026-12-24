// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {stringify} from 'yaml';
import {runJourney} from '@maxoperf/miniperf';

const trace={
  v:1,samplePercent:100,baggage:'maxoperf.run_id=run-1111111111,maxoperf.test_id=tst-1111111111',
  tracestate:'maxoperf=run-1111111111',dynatraceTest:'SI=MaxoPerf;LTN=Cart',
};
const traceFields=['traceparent','tracestate','baggage','x-dynatrace-test'];

async function fixture(t) {
  const root=await mkdtemp(join(process.cwd(),'.journey-http-trace-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const calls=[];
  const redirects=new Map();
  async function listen(){
    const server=createServer((req,res)=>{
      const headers=Object.fromEntries(traceFields.filter(key=>Object.hasOwn(req.headers,key))
        .map(key=>[key,req.headers[key]]));
      calls.push({path:req.url,headers});
      if(redirects.has(req.url))res.writeHead(302,{location:redirects.get(req.url)});
      res.end('ok');
    });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(()=>new Promise(done=>server.close(done)));
    return 'http://127.0.0.1:'+server.address().port;
  }
  const base=await listen();
  const file=join(root,'shop.yaml'),manifestPath=join(root,'assignment.json');
  await writeFile(manifestPath,JSON.stringify({version:1,scenarios:[{
    executor:'http',scenarioRef:'shop',executionIndex:0,scenarioId:'scn-0000000000',artifactStem:'00-scn-0000000000',
  }]}));
  async function run(requests,config){
    const steps=requests.map(({path,headers})=>({request:{url:base+path,...(headers&&{headers})}}));
    await writeFile(file,stringify({execution:[{executor:'http',scenario:'shop'}],scenarios:{shop:{steps}}}));
    return runJourney(file,{
      directory:join(root,'out'),signal:AbortSignal.timeout(10000),
      assignment:{runId:'run-1111111111',runnerId:'worker-1',manifestPath,...(config&&{trace:config})},
    });
  }
  return {run,calls,redirects,base,listen};
}

test('managed HTTP tracing creates fresh same-origin spans and stops at a foreign redirect, even on return',async t=>{
  const {run,calls,redirects,base,listen}=await fixture(t);
  const other=await listen();
  redirects.set('/start','/same');
  redirects.set('/same',other+'/foreign');
  redirects.set('/foreign',base+'/back');
  await run([{path:'/start'},{path:'/next'}],trace);
  assert.deepEqual(calls.map(c=>c.path),['/start','/same','/foreign','/back','/next']);
  const parents=new Set();
  for(const index of [0,1,4]){
    const {headers}=calls[index];
    assert.match(headers.traceparent,/^00-(?!0{32})[0-9a-f]{32}-(?!0{16})[0-9a-f]{16}-01$/);
    parents.add(headers.traceparent);
    assert.equal(headers.tracestate,trace.tracestate);
    assert.equal(headers.baggage,trace.baggage);
    assert.equal(headers['x-dynatrace-test'],trace.dynatraceTest);
  }
  assert.equal(parents.size,3);
  assert.deepEqual(calls[2].headers,{});
  assert.deepEqual(calls[3].headers,{});
});

test('managed HTTP preserves explicit trace values and deletions regardless of header casing',async t=>{
  const {run,calls}=await fixture(t);
  const parent='00-'+'a'.repeat(32)+'-'+'b'.repeat(16)+'-00';
  await run([
    {path:'/omit',headers:{TraceParent:null}},
    {path:'/parent',headers:{TraceParent:parent,BAGGAGE:'custom=1'}},
    {path:'/custom',headers:{traceParent:parent,TraceState:'custom=2','X-Dynatrace-Test':'mine',Baggage:null}},
  ],trace);
  assert.deepEqual(calls[0].headers,{baggage:trace.baggage,'x-dynatrace-test':trace.dynatraceTest});
  assert.deepEqual(calls[1].headers,{traceparent:parent,baggage:'custom=1','x-dynatrace-test':trace.dynatraceTest});
  assert.deepEqual(calls[2].headers,{traceparent:parent,tracestate:'custom=2','x-dynatrace-test':'mine'});
});

// feature: projectKeys/headers scenarioKeys/headers toolKeys/headers
test('managed HTTP does not inject trace headers without opt-in',async t=>{
  const {run,calls}=await fixture(t);
  await run([{path:'/plain'}]);
  assert.deepEqual(calls,[{path:'/plain',headers:{}}]);
});
