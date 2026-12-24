// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {runJourney} from '@maxoperf/miniperf';

const executablePath=process.env.MINIPERF_TEST_CHROME;
const native={skip:!executablePath && 'Set MINIPERF_TEST_CHROME to a Chrome executable',timeout:45000};
const trace={v:1,samplePercent:100,baggage:'maxoperf.run_id=run-0000000001,maxoperf.test_id=tst-0000000001',
  tracestate:'maxoperf=run-0000000001',dynatraceTest:'SI=MaxoPerf;LTN=Cart'};
const manual='00-11111111111111111111111111111111-2222222222222222-01';

test('managed browser traces fresh first-party requests and preserves user headers across a redirect boundary',native,async t=>{
  const root=await mkdtemp(join(process.cwd(),'.browser-trace-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const seen=new Map();
  async function serve(handler) {
    const server=createServer((req,res)=>{
      if(req.url==='/favicon.ico')return res.writeHead(204).end();
      seen.set(req.url,req.headers);
      handler(req,res);
    });
    await new Promise((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',ok));
    t.after(()=>{server.closeAllConnections();server.close();});
    return 'http://127.0.0.1:'+server.address().port;
  }
  const external=await serve((req,res)=>res.end('external'));
  const origin=await serve((req,res)=>{
    if(req.url==='/redirect') return res.writeHead(302,{location:external+'/other'}).end();
    if(req.url==='/script') return res.writeHead(200,{'content-type':'application/javascript'}).end(
      "fetch('/app',{headers:{traceparent:'"+manual+"'}}).then(()=>document.title='ready');");
    res.writeHead(200,{'content-type':'text/html'}).end(req.url==='/'?'<script src="/script"></script>':'ok');
  });
  const file=join(root,'shop.yaml'),manifestPath=join(root,'assignment.json');
  await writeFile(manifestPath,JSON.stringify({version:1,scenarios:[{
    executor:'journey',executionIndex:0,scenarioId:'scn-0000000001',scenarioRef:'shop',artifactStem:'00-scn-0000000001'
  }]}));
  const steps=[
    {go:origin+'/'},{assertTitle:'ready'},
    {go:origin+'/manual',headers:{TraceParent:manual,Baggage:'cart=1','X-Dynatrace-Test':'SI=Manual'}},
    {go:origin+'/redirect',headers:{'X-Private':'only here'}},
    {go:external+'/direct'}
  ];
  await writeFile(file,JSON.stringify({browser:{name:'chrome',executablePath},
    execution:[{scenario:'shop',executor:'journey'}],scenarios:{shop:{steps}}}));
  const result=await runJourney(file,{frozen:true,signal:AbortSignal.timeout(30000),trustTools:true,
    directory:join(root,'out'),assignment:{runId:'run-0000000001',runnerId:'runner-0000000001',manifestPath,trace}});
  assert.equal(result.completed,1);
  const generated=['/','/script','/redirect'].map(path=>seen.get(path));
  for(const headers of generated) {
    assert.match(headers.traceparent,/^00-[a-f0-9]{32}-[a-f0-9]{16}-01$/);
    assert.equal(headers.tracestate,trace.tracestate);
    assert.equal(headers.baggage,trace.baggage);
    assert.equal(headers['x-dynatrace-test'],trace.dynatraceTest);
  }
  assert.equal(new Set(generated.map(h=>h.traceparent)).size,3);
  assert.equal(seen.get('/app').traceparent,manual);
  assert.equal(seen.get('/app').tracestate,undefined);
  assert.equal(seen.get('/app').baggage,trace.baggage);
  assert.equal(seen.get('/manual').traceparent,manual);
  assert.equal(seen.get('/manual').tracestate,undefined);
  assert.equal(seen.get('/manual').baggage,'cart=1');
  assert.equal(seen.get('/manual')['x-dynatrace-test'],'SI=Manual');
  assert.equal(seen.get('/redirect')['x-private'],'only here');
  for(const path of ['/other','/direct']) {
    for(const name of ['traceparent','tracestate','baggage','x-dynatrace-test','x-private'])
      assert.equal(seen.get(path)[name],undefined,path+' received '+name);
  }
});
