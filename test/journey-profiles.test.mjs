// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {stringify} from 'yaml';

// AI profiles selected by name through the built CLI. Two loopback fake providers record what each model request
// carried; the first one also serves the target of the HTTP journeys.
async function fake(t){
  const seen=[];
  let origin;
  const server=createServer(async(req,res)=>{
    let body='';
    for await(const chunk of req)body+=chunk;
    if(req.method!=='POST')return res.writeHead(200,{'content-type':'application/json'}).end('{}');
    let model;
    try{model=JSON.parse(body).model;}catch{/* not a model request */}
    seen.push({url:req.url,model,auth:req.headers.authorization,gateway:req.headers['x-gateway']});
    const content=body.includes('candidates')?{ids:[]}:{steps:[{request:{method:'GET',url:origin+'/items'}}],left:[]};
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({choices:[{message:{content:JSON.stringify(content)},finish_reason:'stop'}]}));
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>{server.closeAllConnections();server.close();});
  origin='http://127.0.0.1:'+server.address().port;
  return {seen,origin};
}

const secret='profile-secret-value';
async function fixture(t,profiles={},defaults={}){
  const cwd=await mkdtemp(join(tmpdir(),'mp-profiles-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const one=await fake(t),two=await fake(t);
  const endpoint=one.origin+'/v1';
  const saved={
    'gateway-9f3':{provider:'local',model:'gateway-model',endpoint,apiKeyEnv:'GATEWAY_KEY',apiKeyHeader:'x-gateway'},
    p2:{provider:'local',model:'second-model',endpoint},
    ...profiles
  };
  await mkdir(join(cwd,'.config','miniperf'),{recursive:true});
  await writeFile(join(cwd,'.config','miniperf','config.json'),JSON.stringify({...defaults,profiles:saved}));
  const project=(name,steps)=>writeFile(join(cwd,name),stringify({execution:[{executor:'http',scenario:'shop',iterations:1}],scenarios:{shop:{steps}}}));
  await project('miniperf.yaml',[{ai:{instruction:'Open the catalog',allow:{methods:['GET'],origins:[one.origin,two.origin]}}}]);
  await project('paid.yaml',[{request:{url:one.origin+'/order'}},{ai:{mode:'runtime',action:'assert',instruction:'The order is paid'}}]);
  const base={PATH:'',HOME:cwd,TMPDIR:cwd,GATEWAY_KEY:secret};
  const cli=(args,env={})=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),...args],{cwd,env:{...base,...env},timeout:30000})
    .then(r=>({code:0,...r}),e=>({code:e.code,stdout:e.stdout,stderr:e.stderr}));
  const requests=()=>[...one.seen,...two.seen];
  const take=server=>server.seen.splice(0);
  return {cwd,cli,one,two,endpoint,requests,take};
}
const out=r=>r.stdout+r.stderr;
const models=rows=>rows.map(row=>row.model);
const compiles=async(f,args,env)=>{
  await rm(join(f.cwd,'miniperf.lock.yaml'),{force:true});
  await rm(join(f.cwd,'.miniperf'),{recursive:true,force:true});
  const result=await f.cli(['compile',...args],env);
  assert.equal(result.code,0,out(result));
  return f.take(f.one);
};

test('journey compile and run accept a profile and keep its name out of locks, reports and output',async t=>{
  const f=await fixture(t);
  for(const flag of ['--compile-provider','--provider']){
    const [request]=await compiles(f,[flag,'gateway-9f3']);
    assert.deepEqual(request,{url:'/v1/chat/completions',model:'gateway-model',auth:undefined,gateway:secret});
  }
  const ran=await f.cli(['run','--frozen','--compile-provider','gateway-9f3','--json']);
  assert.equal(ran.code,0,out(ran));
  await f.cli(['run','paid.yaml','--runtime-provider','gateway-9f3']);
  assert.deepEqual(models(f.take(f.one)),['gateway-model']);
  const files=await readdir(f.cwd,{recursive:true,withFileTypes:true});
  let stored='';
  for(const file of files)if(file.isFile()&&file.name!=='config.json')stored+=await readFile(join(file.parentPath,file.name),'utf8');
  assert.match(stored,/gateway-model/);
  assert.doesNotMatch(stored+out(ran),/gateway-9f3|profile-secret-value/);
});

test('one source supplies a role: flags, else the environment provider, else the saved default',async t=>{
  const f=await fixture(t,{}, {compile:{provider:'local',model:'gateway-model',endpoint:'http://127.0.0.1:9/v1'}});
  const env={MINIPERF_COMPILE_PROVIDER:'gateway-9f3',MINIPERF_COMPILE_MODEL:'env-model'};
  assert.deepEqual(models(await compiles(f,[],env)),['env-model']);
  assert.deepEqual(models(await compiles(f,[],{MINIPERF_AI_PROVIDER:'gateway-9f3'})),['gateway-model']);
  assert.deepEqual(models(await compiles(f,['--compile-provider','p2'],env)),['second-model']);
  // Without an environment provider the environment model is ignored; the saved default (a closed port) applies.
  await rm(join(f.cwd,'miniperf.lock.yaml'),{force:true});
  const saved=await f.cli(['compile'],{MINIPERF_COMPILE_MODEL:'env-model'});
  assert.notEqual(saved.code,0);
  assert.doesNotMatch(out(saved),/Supply --/);
  assert.deepEqual(f.requests(),[]);
  assert.match(out(await f.cli(['run','--runtime-model','x','--allow-generated'])),/Supply --runtime-provider/);
  assert.deepEqual(f.requests(),[]);
});

test('an endpoint override never receives the saved key',async t=>{
  const f=await fixture(t);
  const result=await f.cli(['compile','--compile-provider','gateway-9f3','--compile-endpoint',f.two.origin+'/v1']);
  assert.equal(result.code,0,out(result));
  assert.deepEqual(f.take(f.one),[]);
  assert.deepEqual(f.take(f.two),[{url:'/v1/chat/completions',model:'gateway-model',auth:undefined,gateway:undefined}]);
});

test('plan --correlate, compile --executor and run --executor take a profile through their own selectors only',async t=>{
  const f=await fixture(t);
  const origin='http://127.0.0.1:9';
  await writeFile(join(f.cwd,'api.yaml'),stringify({version:1,execution:[{executor:'http',scenario:'api'}],scenarios:{api:{steps:[{request:{url:origin+'/a',status:200}},
    {ai:{action:'assert',mode:'runtime',instruction:'Check the order total'}}]}}}));
  await writeFile(join(f.cwd,'intent.yaml'),stringify({version:1,execution:[{executor:'http',scenario:'api'}],scenarios:{api:{steps:[{request:{url:f.one.origin+'/start',status:200}},{ai:'GET '+f.one.origin+'/items and expect 200'}]}}}));
  const recordings=['one','two'].map(id=>[
    {id:'checkout',url:origin+'/checkout',status:200,body:JSON.stringify({order:{id:id+'-order-value'}})},
    {id:'receipt',url:origin+'/receipt?orderId='+id+'-order-value',status:200,body:'{}'}]);
  await writeFile(join(f.cwd,'recordings.json'),JSON.stringify(recordings));
  await writeFile(join(f.cwd,'flow.yaml'),stringify({version:1,execution:[{executor:'http',scenario:'api'}],scenarios:{api:{steps:[
    {id:'checkout',request:{url:origin+'/checkout',status:200}},{id:'receipt',request:{url:origin+'/receipt',status:200}}]}}}));

  const plan=await f.cli(['plan','flow.yaml','--correlate','recordings.json','--compile-provider','gateway-9f3']);
  assert.doesNotMatch(out(plan),/Unknown provider|unsupported_operation|profile-secret-value/);
  assert.deepEqual(models(f.take(f.one)),['gateway-model'],out(plan));

  const compiled=await f.cli(['compile','intent.yaml','--executor','k6','--output','native','--compile-provider','gateway-9f3']);
  assert.deepEqual(models(f.take(f.one)),['gateway-model'],out(compiled));

  const run=['run','api.yaml','--executor','k6','--allow-generated','--runtime-budget','1'];
  const unset=await f.cli([...run,'--runtime-provider','gateway-9f3'],{GATEWAY_KEY:''});
  assert.match(out(unset),/Empty provider key binding/);
  // Neither the environment nor a saved default selects a provider on this path.
  assert.match(out(await f.cli(run,{MINIPERF_RUNTIME_PROVIDER:'gateway-9f3'})),/Set --runtime-provider and --runtime-budget/);
  assert.match(out(await f.cli([...run,'--provider','gateway-9f3'])),/Unsupported --provider with run --executor/);
  assert.match(out(await f.cli(['run','api.yaml','--executor','k6','--runtime-provider','gateway-9f3','--allow-generated'])),/--runtime-budget/);
  assert.deepEqual(f.requests(),[]);
});

test('kinds with settings and legacy per-role flags send what they did before',async t=>{
  const f=await fixture(t);
  const env={KEY:'flag-key'};
  for(const args of [['--provider','local','--model','m','--endpoint',f.endpoint,'--api-key-env','KEY'],
    ['--compile-provider','local','--compile-model','m','--compile-endpoint',f.endpoint,'--compile-api-key-env','KEY']]){
    assert.deepEqual(await compiles(f,args,env),[{url:'/v1/chat/completions',model:'m',auth:'Bearer flag-key',gateway:undefined}]);
  }
  assert.match(out(await f.cli(['compile','--provider','gateway-9f3','--compile-provider','p2'])),/Choose a shared provider or separate providers/);
  assert.deepEqual(f.requests(),[]);
});

test('a free profile works only as the evaluator, and a plugin profile needs no extra flags',async t=>{
  const origin=await fake(t);
  const f=await fixture(t,{free:{provider:'maxoperf',endpoint:origin.origin},
    probe:{provider:'plugin:journey-probe#probe:chat',model:'m',endpoint:'http://127.0.0.1:1/v1'}});
  for(const args of [['run','--frozen','--provider','free'],['compile','--compile-provider','free']]){
    const result=await f.cli(args);
    assert.notEqual(result.code,0);
    assert.match(out(result),/unsupported_operation/);
  }
  assert.deepEqual([...f.requests(),...origin.seen],[]);
  for(const [args,env] of [[['--runtime-provider','free'],{}],[[],{MINIPERF_RUNTIME_PROVIDER:'free'}]]){
    const result=await f.cli(['run','paid.yaml',...args],env);
    assert.ok(origin.seen.splice(0).length,out(result));
  }
  assert.deepEqual(f.requests(),[]);
  // The profile resolves to its plugin: the absent package fails exactly like the same plugin named in full, and unlike an unknown profile.
  const viaProfile=out(await f.cli(['compile','--provider','probe']));
  const named=out(await f.cli(['compile','--provider','plugin:journey-probe#probe:chat','--model','m','--endpoint','http://127.0.0.1:1/v1']));
  assert.match(viaProfile,/compile provider failed \(unavailable\)/);
  assert.equal(viaProfile,named);
  assert.match(out(await f.cli(['compile','--provider','nosuch'])),/Unknown provider or profile "nosuch"/);
});

test('an unknown profile or unset key variable fails before any request',async t=>{
  const f=await fixture(t);
  for(const [args,env,message] of [
    [['--provider','nosuch'],{},/Unknown provider or profile "nosuch"/],
    [['--compile-provider','gateway-9f3'],{GATEWAY_KEY:''},/Empty provider key binding/]]){
    const result=await f.cli(['compile',...args],env);
    assert.notEqual(result.code,0);
    assert.match(out(result),message);
    assert.doesNotMatch(out(result),/profile-secret-value/);
  }
  assert.deepEqual(f.requests(),[]);
});

test('a managed assignment never expands a profile',async t=>{
  const f=await fixture(t);
  await writeFile(join(f.cwd,'manifest.json'),'{}');
  const result=await f.cli(['run','--frozen','--provider','gateway-9f3'],
    {MAXOPERF_RUN_ID:'run',MAXOPERF_RUNNER_ID:'runner',MAXOPERF_SCENARIO_MANIFEST:join(f.cwd,'manifest.json')});
  assert.notEqual(result.code,0);
  assert.match(out(result),/unsupported_operation/);
  assert.deepEqual(f.requests(),[]);
});

test('run help spells all 18 provider flags',async t=>{
  const f=await fixture(t);
  const {stdout}=await f.cli(['run','--help']);
  for(const role of ['','compile-','runtime-'])for(const name of ['provider','model','endpoint','api-key-env','api-key-header','stream'])
    assert.match(stdout,new RegExp('--'+role+name+'(?![\\w-])'));
  assert.match(stdout,/miniperf ai use --help/);
});
