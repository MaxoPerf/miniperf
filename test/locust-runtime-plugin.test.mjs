// tier: integration
import {test} from 'node:test';
import {startApiRuntimeBridge} from '../dist/journey/api-runtime-bridge.js';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {locustRuntimePlugin} from '../dist/executors/load/locust-runtime-plugin.js';

const binary=process.env.MINIPERF_LOCUST_PATH;
const native={skip:!binary && 'Requires native Locust',timeout:45000};

test('Locust export requires a fixed list of steps and a bounded deadline',()=>{
  const module=locustRuntimePlugin(['order.confirm','check-2'],120000);
  assert.equal(module,locustRuntimePlugin(['order.confirm','check-2'],120000));
  for(const ids of [[],Array(1),['a','a'],[''],['a\nb'],['*'],['x'.repeat(129)],[1]])
    assert.throws(()=>locustRuntimePlugin(ids,1));
  for(const ms of [0,-1,Infinity,NaN,1.5,120001,'1'])assert.throws(()=>locustRuntimePlugin(['a'],ms));
});

async function fixture(t){
  const cwd=await mkdtemp(join(tmpdir(),'locust-runtime-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const token=randomBytes(32).toString('base64url');
  const decisions=[],visits=[];
  const server=createServer(async(req,res)=>{
    if(req.url!=='/evaluate'){
      visits.push(req.url);
      if(req.url==='/json')return res.writeHead(201,{'Content-Type':'Application/Vnd.Book+JSON; charset=UTF-8'}).end('{"title":"Forest"}');
      if(req.url==='/invalid-json')return res.writeHead(201,{'Content-Type':'application/json'}).end('not json');
      if(req.url==='/html')return res.writeHead(201,{'Content-Type':'text/html'}).end('unsupported');
      res.writeHead(201,{'Set-Cookie':'session=test-only; HttpOnly','X-Api-Key':'response-key'});
      if(req.url==='/header')return res.end('{"text":"response\\u002dkey"}');
      if(req.url==='/cookie')return res.end('test-only');
      if(req.url==='/auth')return res.end(req.headers.authorization.slice(7));
      if(req.url==='/large')return res.end('é'.repeat(16385));
      if(req.url==='/expanded')return res.end('\0'.repeat(32768));
      return res.end('book 🦉');
    }
    const chunks=[];
    for await(const part of req)chunks.push(part);
    const input=JSON.parse(Buffer.concat(chunks));
    decisions.push({input,method:req.method,authorized:req.headers.authorization==='Bearer '+token,cookie:req.headers.cookie});
    if(input.stepId==='timeout')return;
    if(input.stepId==='truncated')return res.writeHead(200,{'Content-Length':64,Connection:'close'}).end('{"outcome":"pass"}');
    if(input.stepId==='redirect')return res.writeHead(307,{Location:'/redirected'}).end();
    res.writeHead(input.stepId==='error'?503:200,{'Content-Type':'application/json'});
    if(input.stepId==='invalid')return res.end('invalid private detail');
    if(input.stepId==='duplicate')return res.end('{"outcome":"fail","outcome":"pass"}');
    if(input.stepId==='extra')return res.end('{"outcome":"pass","error":"private detail"}');
    res.end(JSON.stringify({outcome:input.stepId==='fail'?'fail':'pass'}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const port=String(server.address().port);
  const run=async(step,{client='HttpUser',iterations=1,vus=1,path='/book',env={},scenario='read'}={})=>{
    visits.length=decisions.length=0;
    const plugin=locustRuntimePlugin(['order.confirm','fail','truncated','redirect','invalid','duplicate','extra','error','timeout'],step==='timeout'?150:3000);
    await writeFile(join(cwd,'runtime.py'),plugin);
    await writeFile(join(cwd,'events.jsonl'),'');
    await writeFile(join(cwd,'locustfile.py'),`import itertools, json, gevent
from locust import ${client}, task, events
from locust.exception import StopUser
from runtime import evaluate

ids = itertools.count(1)
completed = 0

@events.request.add_listener
def observe(name, exception, **kw):
    with open('events.jsonl', 'a') as f:
        print(json.dumps([name, type(exception).__name__, str(exception)]), file=f)

class Reader(${client}):
    def on_start(self):
        self.vu = next(ids)
        self.iteration = 0

    @task
    def read(self):
        global completed
        iteration = self.iteration
        if iteration >= ${iterations}:
            raise StopUser()
        self.iteration += 1
        try:
            if '${path}' == '/closed':
                with self.client.get('/closed', catch_response=True) as stale:
                    pass
                evaluate('order.confirm', stale, self.vu, iteration, 'read')
            if '${path}' == '/no-context':
                evaluate('order.confirm', self.client.get('/no-context'), self.vu, iteration, 'read')
            with self.client.get('${path}', headers={'Authorization':'Bearer request-key'}, stream='${path}'=='/stream', catch_response=True) as response:
                evaluate(${JSON.stringify(step)},response,self.vu,iteration,${JSON.stringify(scenario)})
            self.client.get('/next')
        finally:
            completed += 1
            if completed == ${iterations*vus}:
                gevent.spawn(self.environment.runner.quit)
`);
    const args=['--headless','--only-summary','--users',String(vus),'--spawn-rate','100',
      '--run-time','6s','--exit-code-on-error','1','--host','http://127.0.0.1:'+port];
    const result=await promisify(execFile)(binary,args,{cwd,signal:t.signal,env:{
      PATH:process.env.PATH,HOME:cwd,PYTHONDONTWRITEBYTECODE:'1',MINIPERF_RUNTIME_PORT:port,
      MINIPERF_RUNTIME_TOKEN:token,...env,
    }}).then(out=>({...out,code:0}),error=>error);
    const raw=await readFile(join(cwd,'events.jsonl'),'utf8');
    assert.ok(![plugin,raw,result.stdout,result.stderr].some(text=>text.includes(token)||/request-key|response-key|test-only|private detail/.test(text)));
    return {code:result.code,stderr:result.stderr,events:raw.trim().split('\n').filter(Boolean).map(line=>JSON.parse(line))};
  };
  return {run,decisions,visits};
}

for(const client of ['HttpUser','FastHttpUser']){
  test('native '+client+' submits four decisions without polluting native request events',native,async t=>{
    const {run,visits,decisions}=await fixture(t);
    const {code,stderr,events}=await run('order.confirm',{client,vus:2,iterations:2});
    assert.equal(code,0,stderr);
    assert.equal(visits.filter(path=>path==='/next').length,4);
    assert.deepEqual(decisions.map(d=>[d.input.vu,d.input.iteration]).sort(),[[1,0],[1,1],[2,0],[2,1]]);
    for(const {input,method,authorized,cookie} of decisions){
      assert.equal(method,'POST');
      assert.equal(authorized,true);
      assert.equal(cookie,undefined);
      assert.deepEqual(input,{stepId:'order.confirm',scenario:'read',iteration:input.iteration,vu:input.vu,status:201,body:'book 🦉'});
    }
    assert.equal(events.length,8);
    assert.ok(events.every(([name,error])=>['/book','/next'].includes(name)&&error==='NoneType'));
  });

  test('native '+client+' records negative assertions once and ends each affected task',native,async t=>{
    const {run,visits,decisions}=await fixture(t);
    const {code,stderr,events}=await run('fail',{client,iterations:2});
    assert.equal(code,1,stderr);
    assert.equal(decisions.length,2);
    assert.deepEqual(visits,['/book','/book']);
    assert.deepEqual(events,Array(2).fill(['/book','CatchResponseError','MiniPerf runtime assertion failed']));
  });
}

test('Locust aborts on invalid identity or credentials, unsafe evidence and oversized payloads',native,async t=>{
  const {run,visits,decisions}=await fixture(t);
  for(const [step,options] of [
    ['unknown',{}],['order.confirm',{scenario:'bad\nname'}],
    ['order.confirm',{env:{MINIPERF_RUNTIME_PORT:'123@localhost'}}],
    ['order.confirm',{env:{MINIPERF_RUNTIME_TOKEN:''}}],
    ['order.confirm',{path:'/header'}],['order.confirm',{path:'/cookie',client:'FastHttpUser'}],
    ['order.confirm',{path:'/stream'}],['order.confirm',{path:'/auth'}],['order.confirm',{path:'/large'}],['order.confirm',{path:'/expanded'}],
  ]){
    const {code,stderr,events}=await run(step,{...options,iterations:2});
    assert.equal(code,1,stderr);
    assert.equal(decisions.length,0);
    assert.deepEqual(visits,[options.path??'/book']);
    assert.equal(events.length,1,stderr);
    assert.equal(events[0][1],'RuntimeError');
  }
});

test('Locust fails closed on redirects, timeout, malformed verdicts and outages',native,async t=>{
  const {run,visits,decisions}=await fixture(t);
  for(const step of ['truncated','redirect','timeout','duplicate','invalid','extra','error']){
    const {code,stderr,events}=await run(step,{iterations:2});
    assert.equal(code,1,stderr);
    assert.equal(decisions.length,1,step);
    assert.deepEqual(visits,['/book']);
    assert.equal(events.length,1,stderr);
    assert.equal(events[0][1],'RuntimeError');
    if(step==='timeout')assert.match(events[0][2],/timed out/);
  }
});

test('Locust requires the active response context before disclosure',native,async t=>{
  const {run,decisions,visits}=await fixture(t);
  for(const [client,path] of [['HttpUser','/no-context'],['HttpUser','/closed'],['FastHttpUser','/closed']]){
    const {code,stderr}=await run('order.confirm',{client,path,iterations:2});
    assert.equal(code,1,stderr);
    assert.equal(decisions.length,0);
    assert.deepEqual(visits,[path]);
  }
});

test('locust accepts vendor JSON through the real bridge and blocks unsupported evidence before dispatch',native,async t=>{
  const {run,decisions}=await fixture(t);
  const evidence=[];
  const bridge=await startApiRuntimeBridge({
    steps:[{scenario:'read',stepId:'order.confirm',instruction:'Is this the Forest book?'}],
    maxCalls:1,maxCallsPerUser:1,parallelism:1,allowRuntime:true,signal:t.signal,
    provider:{async decideApi(_,observation){
      evidence.push(observation.response);
      return {schemaVersion:2,kind:'assertion',observationId:observation.observationId,outcome:'pass'};
    }},
  });
  t.after(()=>bridge.close());
  const {code,stderr}=await run('order.confirm',{path:'/json',env:bridge.environment});
  assert.equal(code,0,stderr);
  assert.deepEqual(evidence,[{status:201,body:'{"title":"Forest"}'}]);
  for(const path of ['/html','/invalid-json']){
    const result=await run('order.confirm',{path});
    assert.equal(result.code,1,path);
    assert.equal(decisions.length,0);
  }
});
