// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse,stringify} from 'yaml';
import {runJourney,compileJourney,planJourney,createJourneyProvider,previewJourneyFreeze,freezeJourney} from '@maxoperf/miniperf';
import {createHash} from 'node:crypto';
import {reader} from './helpers-reader.mjs';

async function listen(t,handler){
  const server=createServer(handler);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return 'http://127.0.0.1:'+server.address().port;
}

async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'http-compile-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'shop.yaml'),directory=join(root,'results'),lock=join(root,'shop.lock.yaml');
  const hits=[],prompts=[];
  const base=await listen(t,(req,res)=>{
    let body='';
    req.on('data',chunk=>body+=chunk);
    req.on('end',()=>{
      hits.push({method:req.method,url:req.url,body,type:req.headers['content-type']});
      res.writeHead(req.url==='/missing'?404:200,{'content-type':'application/json'}).end('{"state":"paid"}');
    });
  });
  const allow={origins:[base],methods:['GET','POST']};
  const ai=(extra={})=>({ai:{instruction:'Open the order, then add a note',allow,...extra}});
  const write=steps=>writeFile(file,stringify({version:1,execution:[{executor:'http',scenario:'shop',iterations:1}],
    scenarios:{shop:{steps}}}));
  const get=path=>({request:{method:'GET',url:base+path}});
  const post=(path,form)=>({request:{method:'POST',url:base+path,...(form&&{form})}});
  const compiler=(...steps)=>({async compile(instruction,access,page,sequence,api){
    prompts.push({instruction,page,sequence,api});
    return structuredClone(steps);
  }});
  const compile=extra=>compileJourney(file,{signal:t.signal,correlation:{off:true},...extra});
  const run=extra=>runJourney(file,{directory,signal:t.signal,frozen:true,...extra});
  return {file,lock,hits,prompts,base,allow,ai,write,get,post,compiler,compile,run};
}
const two=['request','request'];

test('HTTP compile locks ordered requests and replays them frozen without a provider',async t=>{
  const f=await fixture(t);
  await f.write([f.ai({action:two}),{request:{url:f.base+'/done'}}]);
  await f.compile({provider:f.compiler(f.get('/orders/17'),f.post('/orders/17/notes'))});
  assert.equal(f.hits.length,0);
  assert.deepEqual(f.prompts[0].sequence,two);
  assert.deepEqual(f.prompts[0].api,{origins:[f.base],methods:['GET','POST']});
  const lock=parse(await readFile(f.lock,'utf8'));
  assert.deepEqual(lock.scenarios.shop.steps[0].actions.map(a=>a.request.method),['GET','POST']);
  await assert.rejects(f.run({frozen:false}),/--frozen/);
  assert.equal((await f.run()).failed,0);
  assert.deepEqual(f.hits.map(h=>[h.method,h.url]),[['GET','/orders/17'],['POST','/orders/17/notes'],['GET','/done']]);
  await f.write([f.ai({action:two,allow:{origins:[f.base]}})]);
  await assert.rejects(f.run(),/stale|drift/);
});

test('a literal request instruction needs a provider to compile and checks its status',async t=>{
  const f=await fixture(t);
  await f.write([f.ai({instruction:'GET '+f.base+'/missing and expect 404'})]);
  await assert.rejects(f.compile(),/needs an AI provider to compile/);
  await assert.rejects(readFile(f.lock),{code:'ENOENT'});
  assert.equal(f.hits.length,0);
  await f.compile({provider:reader});
  assert.equal((await f.run()).failed,0);
  assert.equal(f.hits.length,1);
});

test('generated HTTP requests outside the reviewed destinations are never locked',async t=>{
  const f=await fixture(t);
  await f.write([f.ai()]);
  const bad=[
    [{request:{method:'GET',url:'https://elsewhere.example/a'}}],
    [{request:{method:'DELETE',url:f.base+'/orders/17'}}],
    [{request:{method:'GET',url:f.base.replace('//','//user:pw@')+'/a'}}],
    [{request:{method:'GET',url:f.base+'/a#part'}}],
    [{request:{method:'GET',url:f.base+'/${secret}'}}],
    [{request:{method:'GET',url:f.base+'/a',headers:{a:'b'}}}],
    [{click:{text:'Buy'}}],
    [{runtime:'assert'}],
    [f.post('/orders',{name:'invented'})],
  ];
  for(const steps of bad)
    await assert.rejects(f.compile({provider:f.compiler(...steps)}),/invalid or unsafe compiled action/,JSON.stringify(steps));
  await f.write([f.ai({action:two})]);
  await assert.rejects(f.compile({provider:f.compiler(f.get('/a'))}),/expected action sequence/);
  await assert.rejects(readFile(f.lock),{code:'ENOENT'});
  assert.equal(f.hits.length,0);
});

// feature: aiKeys/formInputs
test('HTTP formInputs must each be sent exactly once and synthetic data stays fictional',async t=>{
  const f=await fixture(t);
  await f.write([f.ai({formInputs:{'#name':'Ada','#city':'Paris'}})]);
  for(const form of [{name:'Ada'},{name:'Ada',city:'Rome'},{name:'Ada',city:'Paris',extra:'x'}])
    await assert.rejects(f.compile({provider:f.compiler(f.post('/orders',form))}),/invalid or unsafe|formInputs/);
  await f.compile({provider:f.compiler(f.post('/orders',{city:'__MINIPERF_LOCAL_INPUT__',name:'__MINIPERF_LOCAL_INPUT__'}))});
  assert.doesNotMatch(f.prompts.at(-1).instruction,/Paris|Ada/);
  await f.run();
  assert.equal(f.hits[0].body,'city=Paris&name=Ada');
  assert.match(f.hits[0].type,/x-www-form-urlencoded/);

  await f.write([f.ai({data:'synthetic'})]);
  for(const form of [undefined,{password:'DEMO'},{card:'4111111111111111'}])
    await assert.rejects(f.compile({provider:f.compiler(f.post('/orders',form))}),/invalid or unsafe|synthetic/);
  await f.compile({provider:f.compiler(f.post('/orders',{name:'Grace',card:'DEMO-1234'}))});
  assert.match(f.prompts.at(-1).instruction,/synthetic/);
});

// feature: projectKeys/scenarios
test('HTTP allow is rejected with pins, tools, browser scenarios and runtime fields',async t=>{
  const f=await fixture(t);
  for(const extra of [{compiled:{go:f.base}},{tools:['shop.lookup']},{input:'x'},{action:['click']},{allow:{origins:['*']}}]){
    await f.write([f.ai(extra)]);
    await assert.rejects(f.compile({provider:f.compiler(f.get('/a')),trustTools:true}),JSON.stringify(extra));
  }
  await writeFile(f.file,stringify({version:1,execution:[{scenario:'shop',iterations:1}],
    scenarios:{shop:{steps:[f.ai()]}}}));
  await assert.rejects(f.compile({provider:f.compiler(f.get('/a'))}),/allow applies only to HTTP/);
});

test('HTTP partial compile resolves only the selected prefix',async t=>{
  const f=await fixture(t);
  await f.write([{...f.ai(),id:'first'},{...f.ai({instruction:'Read the note'}),id:'second'}]);
  await f.compile({until:'first',provider:f.compiler(f.get('/a'))});
  assert.equal(f.prompts.length,1);
  await assert.rejects(f.run(),/stale|missing/);
  await f.compile({provider:f.compiler(f.get('/b'))});
  assert.equal(f.prompts.length,2);
  await f.compile({step:'second',provider:f.compiler(f.get('/c'))});
  await f.run();
  assert.deepEqual(f.hits.map(h=>h.url),['/a','/c']);
});

test('HTTP live compile sends each request while compiling and writes no lock on failure',async t=>{
  const f=await fixture(t);
  await f.write([f.get('/start'),f.ai({action:two})]);
  const options={live:true,allowGenerated:true};
  await assert.rejects(f.compile({...options,provider:f.compiler(f.get('/missing'),f.get('/after'))}),/404/);
  await assert.rejects(readFile(f.lock),{code:'ENOENT'});
  assert.deepEqual(f.hits.map(h=>h.url),['/start','/missing']);
  f.hits.length=0;
  await assert.rejects(f.compile({live:true,provider:f.compiler(f.get('/a'),f.get('/b'))}),/--allow-generated/);
  // An explicit sharePage is accepted and changes nothing: HTTP compilation sends no response data.
  await f.compile({...options,sharePage:true,provider:f.compiler(f.get('/a'),f.post('/b'))});
  assert.equal(f.prompts.at(-1).page,undefined);
  await rm(f.lock);
  f.hits.length=0;
  await f.compile({...options,provider:f.compiler(f.get('/a'),f.post('/b'))});
  assert.deepEqual(f.hits.map(h=>[h.method,h.url]),[['GET','/start'],['GET','/a'],['POST','/b']]);
  assert.equal(f.prompts.at(-1).page,undefined);
  assert.equal((await f.run()).failed,0);
});

test('the built-in provider asks for HTTP requests with the reviewed destinations',async t=>{
  const f=await fixture(t);
  const bodies=[];
  const model=await listen(t,async(req,res)=>{
    let raw='';
    for await(const chunk of req)raw+=chunk;
    bodies.push(JSON.parse(raw));
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({choices:[{finish_reason:'stop',
      message:{content:JSON.stringify({steps:[f.get('/a'),f.post('/b')],left:[]})}}]}));
  });
  await f.write([f.ai({action:two})]);
  await f.compile({provider:createJourneyProvider({provider:'local',model:'m',endpoint:model+'/v1',signal:t.signal})});
  assert.match(bodies[0].messages[0].content,/HTTP requests/);
  assert.deepEqual(JSON.parse(bodies[0].messages[1].content).allow,{origins:[f.base],methods:['GET','POST']});
  await f.run();
  assert.equal(f.hits.length,2);
});

// feature: cliFlags/explain
test('plan --explain lists the allowed destinations offline',async t=>{
  const f=await fixture(t);
  const runtime={ai:{mode:'runtime',action:'act',instruction:'Open it',allow:{origins:[f.base],calls:2}}};
  await f.write([f.get('/a'),runtime,f.ai()]);
  const [scenario]=planJourney(f.file,{explain:true});
  assert.deepEqual(scenario.resolution.map(r=>r.allow),[
    {origins:[f.base],methods:['GET'],calls:2},{origins:[f.base],methods:['GET','POST']}]);
  assert.equal(f.hits.length,0);
});

for(const mode of ['compiled','compile-on-run'])
  test('project freeze pins '+mode+' HTTP steps as plain requests that replay without a lock or provider',async t=>{
    const f=await fixture(t);
    await f.write([
      {transaction:'order',steps:[{...f.ai({action:two,mode,formInputs:{'#name':'Ada'}}),id:'open',label:'Order'}]},
      {...f.ai({instruction:'Read the note'}),mode},
    ]);
    const replies=[[f.get('/orders/17'),f.post('/orders/17/notes',{name:'Ada'})],[f.get('/note')]];
    await f.compile({provider:{compile:async()=>structuredClone(replies.shift())}});
    const preview=await previewJourneyFreeze(f.file);
    assert.equal(preview.instructions,2);
    assert.equal(preview.actions,3);
    const output=join(f.file,'..','frozen');
    const copy=await freezeJourney(f.file,output,preview.revision);
    assert.equal(copy.frozenRevision,preview.frozenRevision);
    const file=join(output,'shop.yaml');
    const text=await readFile(file,'utf8');
    assert.doesNotMatch(text,/\bai:|allow:|compile-on-run/);
    assert.match(text,/followRedirects: false/);
    assert.equal((await runJourney(file,{directory:join(output,'results'),signal:t.signal,frozen:true})).failed,0);
    assert.deepEqual(f.hits.map(h=>[h.method,h.url,h.body]),
      [['GET','/orders/17',''],['POST','/orders/17/notes','name=Ada'],['GET','/note','']]);
  });

test('compiled HTTP requests never follow a redirect, on fresh compile or from an edited lock',async t=>{
  const f=await fixture(t);
  const stolen=[],moved=[];
  const other=await listen(t,(req,res)=>{stolen.push(req.method+' '+req.url);res.end();});
  const site=await listen(t,(req,res)=>{
    moved.push(req.method+' '+req.url);
    res.writeHead(307,{location:other+'/stolen'}).end();
  });
  const allow={origins:[site],methods:['GET','POST']};
  const request=method=>({request:{method,url:site+'/moved',...(method==='POST'&&{form:{name:'Ada'}})}});
  const cases=[
    [{instruction:'Open it',allow},[request('GET')]],
    [{instruction:'Send it',allow,formInputs:{'#name':'Ada'}},[request('POST')]],
    [{instruction:'GET '+site+'/moved and expect 307',allow},undefined],
  ];
  for(const [ai,reply] of cases){
    await rm(f.lock,{force:true});
    await f.write([{ai}]);
    await f.compile({provider:reply?f.compiler(...reply):reader});
    moved.length=0;
    assert.equal((await f.run()).failed,0);
    assert.equal(moved.length,1);
    const lock=parse(await readFile(f.lock,'utf8'));
    const [step]=lock.scenarios.shop.steps;
    delete step.actions[0].request.followRedirects;
    step.outputHash='sha256:'+createHash('sha256').update(JSON.stringify(step.actions)).digest('hex');
    await writeFile(f.lock,stringify(lock));
    moved.length=0;
    await assert.rejects(f.compile(),/modified HTTP compilation lock/);
    await assert.rejects(previewJourneyFreeze(f.file),/modified HTTP compilation lock/);
    assert.deepEqual(moved,[]);
  }
  assert.deepEqual(stolen,[]);
});
