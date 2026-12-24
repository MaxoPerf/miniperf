// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stringify} from 'yaml';
import {runJourney} from '@maxoperf/miniperf';

const executablePath=process.env.MINIPERF_TEST_CHROME;
const chrome={skip:!executablePath&&'Set MINIPERF_TEST_CHROME to a Chrome executable',timeout:60000};

async function fixture(t,project){
  const root=await mkdtemp(join(tmpdir(),'extract-sinks-'));
  const hits=[];
  const server=createServer((req,res)=>{
    hits.push(req.url);
    const url=new URL(req.url,'http://local');
    if(url.pathname==='/page'){
      res.setHeader('content-type','text/html');
      return res.end('<title>p</title><p id="code">text-from-page</p>');
    }
    res.statusCode=url.pathname==='/fail'?500:200;
    res.setHeader('content-type',url.pathname==='/order'?'application/json':'text/plain');
    res.end(url.pathname==='/order'?'{"state":"paid","pickup":"tok-9f3a"}':'seen '+url.searchParams.get('v'));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();server.close();await rm(root,{recursive:true,force:true});});
  await writeFile(join(root,'tool.mjs'),'export const wrap=({value})=>"w-"+value;');
  const file=join(root,'journey.yaml'),directory=join(root,'out');
  await writeFile(file,stringify(project('http://127.0.0.1:'+server.address().port)));
  return {hits,directory,run:extra=>runJourney(file,{directory,signal:t.signal,trustTools:true,...extra})};
}

async function artifacts(directory){
  const texts=[];
  for(const entry of await readdir(directory,{recursive:true,withFileTypes:true}))
    if(entry.isFile())texts.push(await readFile(join(entry.parentPath,entry.name),'latin1'));
  assert.ok(texts.length,'run wrote artifacts');
  return texts.join('\n');
}

for(const action of ['read','storeText'])
  test('browser text from '+action+' is a variable source',chrome,async t=>{
    const step=action==='read'?{read:'#code',save:'code'}:{storeText:'#code',save:'code'};
    const f=await fixture(t,base=>({browser:{executablePath},scenarios:{main:{steps:[
      {go:base+'/page'},step,{request:{url:base+'/echo?v=${code}'}}]}},execution:[{scenario:'main',executor:'http'}]}));
    assert.equal((await f.run()).failed,0);
    assert.ok(f.hits.includes('/echo?v=text-from-page'),f.hits.join());
  });

test('a page script result is a variable source and a throwing script stops the journey',chrome,async t=>{
  const project=expression=>base=>({browser:{executablePath},scenarios:{main:{steps:[
    {go:base+'/page'},{storeEval:{vars:{},expression},save:'code'},{request:{url:base+'/echo?v=${code}'}}]}},
    execution:[{scenario:'main',executor:'http'}]});
  const ok=await fixture(t,project('document.querySelector("#code").textContent.toUpperCase()'));
  assert.equal((await ok.run()).failed,0);
  assert.ok(ok.hits.includes('/echo?v=TEXT-FROM-PAGE'),ok.hits.join());
  const bad=await fixture(t,project('missing.value'));
  const result=await bad.run().catch(error=>error);
  assert.ok(result instanceof Error||result.failed>0);
  assert.ok(!bad.hits.some(url=>url.startsWith('/echo')),bad.hits.join());
});

test('AI extraction saves a value and stops at the run decision budget before the next model call',async t=>{
  const project=iterations=>base=>({version:1,execution:[{executor:'http',scenario:'main',iterations}],scenarios:{main:{steps:[
    {request:{url:base+'/order'}},
    {ai:{mode:'runtime',action:'read',instruction:'Read the order state'},save:'state'},
    {request:{url:base+'/echo?v=${state}'}}]}}});
  let calls=0;
  const runtimeProvider={async decideApi(_,evidence){
    calls++;
    return {schemaVersion:2,kind:'value',observationId:evidence.observationId,path:'$.state'};
  }};
  const within=await fixture(t,project(30));
  assert.equal((await within.run({runtimeProvider})).failed,0);
  assert.equal(calls,30);
  assert.equal(within.hits.filter(url=>url==='/echo?v=paid').length,30);
  calls=0;
  const receipts=[];
  const over=await fixture(t,project(31));
  await over.run({runtimeProvider,onRuntimeReceipt:r=>receipts.push(r)}).catch(()=>{});
  assert.equal(calls,30,'the model is not called once the budget is spent');
  assert.match(receipts.at(-1).reasonCode,/BUDGET/);
  assert.equal(over.hits.filter(url=>url==='/echo?v=paid').length,30);
});

// Derived values stay under 12 characters. Longer query values are masked as request echoes, marked or not.
const sinks={
  interpolation:{name:'pickup',steps:base=>[{request:{url:base+'/echo?v=${pickup}'}}]},
  assignment:{name:'copy',steps:base=>[{publish:{name:'copy',value:'c-${pickup}'}},{await:{variable:'shared.copy'},save:'copy'},
    {request:{url:base+'/echo?v=${copy}'}}]},
  tool:{name:'boxed',steps:base=>[{call:'box.wrap',with:{value:'${pickup}'},save:'boxed'},{request:{url:base+'/echo?v=${boxed}'}}]},
};
const observe=[{ai:{mode:'runtime',action:'assert',instruction:'Seen'}}];

async function exposure(t,sensitive,steps,failing=false){
  const f=await fixture(t,base=>({version:1,tools:{box:'./tool.mjs'},execution:[{executor:'http',scenario:'main'}],
    scenarios:{main:{steps:[{request:{url:base+'/order',extract:{pickup:{jsonpath:'$.pickup',sensitive}}}},
      ...steps(base),...(failing?[]:observe)]}}}));
  const bodies=[];
  const result=await f.run({captureErrorBodies:true,runtimeProvider:{async decideApi(_,evidence){
    bodies.push(evidence.response.body);
    return {schemaVersion:2,kind:'assertion',observationId:evidence.observationId,outcome:'pass'};
  }}}).then(summary=>JSON.stringify(summary),error=>String(error.message)+String(error.stack));
  assert.ok(f.hits.some(url=>url.includes('tok-9f3a')),'the target still receives the real value');
  return {bodies,output:result+await artifacts(f.directory)};
}

for(const [sink,{name,steps}] of Object.entries(sinks))
  test('a sensitive extraction stays masked through '+sink+' into evidence and output',async t=>{
    const marked=await exposure(t,true,steps);
    assert.equal(marked.bodies.length,1);
    assert.doesNotMatch(marked.bodies[0],/tok-9f3a/);
    assert.doesNotMatch(marked.output,/tok-9f3a/);
    // Negative control: without the mark the same journey exposes the value.
    const plain=await exposure(t,false,steps);
    assert.match(plain.bodies[0],/tok-9f3a/);
    // Saved artifacts never carry values. The failure message does, so it is the output control:
    // a queue named after the derived value times out and reports that name.
    const failing=base=>[...steps(base),{pop:{queue:'${'+name+'}',timeout:'50ms'}}];
    const hidden=await exposure(t,true,failing,true);
    assert.match(hidden.output,/Shared queue:.*\[REDACTED\] timed out/);
    assert.doesNotMatch(hidden.output,/tok-9f3a/);
    assert.match((await exposure(t,false,failing,true)).output,/tok-9f3a timed out/);
  });

test('a sensitive value stays out of failure output and saved artifacts',async t=>{
  const failing=base=>[{request:{url:base+'/fail?v=${pickup}'}}];
  const marked=await exposure(t,true,failing,true);
  assert.match(marked.output,/500/);
  assert.doesNotMatch(marked.output,/tok-9f3a/);
});

test('a step value is gone when the next step starts',async t=>{
  const f=await fixture(t,base=>({version:1,execution:[{executor:'http',scenario:'main'}],scenarios:{main:{steps:[
    {request:{url:base+'/order',extract:{pickup:'$.pickup'}}},
    {publish:{name:'kept',value:'x'}},{await:{variable:'shared.kept'},save:'step.note'},
    {request:{url:base+'/echo?v=${step.note}'}}]}}}));
  const outcome=await f.run().then(summary=>summary.failed?'failed':'passed',error=>error.message);
  assert.notEqual(outcome,'passed');
  assert.deepEqual(f.hits,['/order']);
});
