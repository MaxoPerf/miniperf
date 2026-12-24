// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {journeyCommand} from '../dist/journey/cli.js';
import {cloudCommand} from '../dist/journey/cloud.js';

const sha='a'.repeat(64),runId='run-0000000001',testId='tst-0000000001';
const scope={origin:'https://cloud.example',account:'acc-1',project:'prj-1',name:'shop','token-env':'TIER_FLAGS_TOKEN'};
const placed={revision:sha,region:'us-east-1',workers:'1',seconds:'90',key:'request-01',output:'review.json'};
const runtime={'runtime-origin':'https://shop.example','runtime-mode':'assert','max-decisions':'2','share-evidence':true};
const flags=options=>Object.entries(options).filter(([,value])=>value!==undefined)
  .flatMap(([key,value])=>[].concat(value).flatMap(item=>item===true?['--'+key]:['--'+key,item]));

/** Runs cloud in this process. Every request goes to `reply` and is kept in `calls`. */
async function setup(t,reply=()=>({})) {
  const dir=await mkdtemp(join(tmpdir(),'cloud-flags-'));
  // A run also keeps a note in the current directory.
  const cwd=process.cwd();
  process.chdir(dir);
  t.after(()=>{process.chdir(cwd);return rm(dir,{recursive:true,force:true});});
  process.env[scope['token-env']]='cloud-secret';
  t.after(()=>{delete process.env[scope['token-env']];});
  const calls=[],lines=[];
  t.mock.method(globalThis,'fetch',async(url,{method,headers,body})=>{
    const call={path:new URL(url).pathname+new URL(url).search,origin:new URL(url).origin,method,headers:new Headers(headers),body:body&&JSON.parse(body)};
    calls.push(call);
    const answer=reply(call),[status,value]=Array.isArray(answer)?answer:[200,answer];
    return new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}});
  });
  t.mock.method(console,'log',line=>lines.push(line));
  t.mock.method(console,'error',()=>{});
  const cloud=async(action,options={},...path)=>{
    assert.equal(await cloudCommand([action,...path,...flags({...scope,...options}),'--json']),0);
    return JSON.parse(lines.pop());
  };
  const file=async(name,value)=>{await writeFile(join(dir,name),typeof value==='string'?value:JSON.stringify(value));return join(dir,name);};
  return {dir,calls,lines,cloud,file};
}

// feature: cliFlags/region cliFlags/regions cliFlags/workers cliFlags/seconds cliFlags/key cliFlags/revision cliFlags/public-env
// feature: cliFlags/secret-refs cliFlags/tunnel-refs cliFlags/resource-sha256 cliFlags/runtime-origin cliFlags/runtime-mode
// feature: cliFlags/max-decisions cliFlags/share-evidence
test('each register flag lands in the preview and a bad value is refused offline',async t=>{
  const {calls,cloud,file}=await setup(t);
  const tunnels={APP:{id:'tun-0123456789',origin:'https://app.example'}};
  const [pub,secrets,tunnel,wrong]=await Promise.all([file('public.json',{SITE:'https://shop.example'}),file('secrets.json',{PASS:'sec-0123456789'}),
    file('tunnels.json',tunnels),file('wrong.json',{PASS:'plain-secret'})]);
  const groups=[{region:'us-east-1',count:2,weight:2},{region:'eu-west-1',count:1,weight:1}];
  const rows=[
    ['region',{region:'eu-west-1'},r=>r.placement.region,'eu-west-1',{region:'us east'},/region/i],
    ['regions',{region:undefined,workers:undefined,regions:JSON.stringify(groups)},r=>r.placement.regions.map(g=>[g.region,g.count]),[['us-east-1',2],['eu-west-1',1]],
      {region:undefined,workers:undefined,regions:'[]'},/regions/],
    ['workers',{workers:'3'},r=>r.placement.count,3,{workers:'0'},/workers/],
    ['seconds',{seconds:'120'},r=>r.placement.maxDurationMs,120000,{seconds:'1.5'},/seconds/],
    ['key',{key:'request-02'},r=>r.key,'request-02',{key:'short'},/key/i],
    ['revision',{revision:'b'.repeat(64)},r=>r.revision,'b'.repeat(64),{revision:'b'},/--revision SHA256/],
    ['public-env',{'public-env':pub},r=>r.publicEnv,{SITE:'https://shop.example'},{'public-env':join(pub,'none')},/public-env/],
    ['secret-refs',{'secret-refs':secrets},r=>r.secretRefs,{PASS:'sec-0123456789'},{'secret-refs':wrong},/secret-refs/],
    ['tunnel-refs',{'tunnel-refs':tunnel},r=>r.tunnelRefs,tunnels,{'tunnel-refs':wrong},/tunnel-refs/],
    ['resource-sha256',{'tunnel-refs':tunnel,'resource-sha256':sha},r=>r.resourceSha256,sha,{'resource-sha256':sha},/--resource-sha256/],
    ['runtime-origin',runtime,r=>r.runtime.origins,['https://shop.example'],{...runtime,'runtime-origin':'https://shop.example/path'},/runtime/i],
    ['runtime-mode',{...runtime,'runtime-mode':['assert','act']},r=>r.runtime.modes,['act','assert'],{...runtime,'runtime-mode':'guess'},/runtime/i],
    ['max-decisions',{...runtime,'max-decisions':'5'},r=>r.runtime.maxDecisions,5,{...runtime,'max-decisions':'-1'},/decisions/],
    ['share-evidence',runtime,r=>r.runtime.shareEvidence,true,{...runtime,'share-evidence':undefined},/share-evidence/],
  ];
  for(const [name,change,read,expected,bad,error] of rows)await t.test('--'+name,async()=>{
    const value=read(await cloud('register',{...placed,...change}));
    assert.deepEqual(name==='runtime-mode'?value.sort():value,expected);
    await assert.rejects(cloud('register',{...placed,...bad}),error);
  });
  assert.equal(calls.length,0);
});

const review={schemaVersion:'1.0.0',destination:{origin:scope.origin,account:'acc-1',project:'prj-1',name:'shop'},
  test:{name:'shop',revision:sha,proof:'b'.repeat(64),testId,users:1,browsers:[],count:1,estimatedVuHours:1,
    placement:{region:'us-east-1',count:1,maxDurationMs:3600000,runnerSize:'s'}}};

// feature: cliFlags/origin cliFlags/account cliFlags/project cliFlags/name cliFlags/token-env cliFlags/confirm cliFlags/authorize-load
test('the destination flags address the launch, which needs the reviewed digest and --authorize-load',async t=>{
  const {calls,cloud,file}=await setup(t,({path})=>path.endsWith('/receipts')?{found:false}:[201,{status:'allocating',runId}]);
  const path=await file('review.json',review),key='launch-0001';
  const {confirm}=await cloud('run',{key},path);
  assert.match(confirm,/^[a-f0-9]{64}$/);
  assert.equal(calls.length,0);
  const approve={key,apply:true,confirm,'authorize-load':true};
  await assert.rejects(cloud('run',{...approve,'authorize-load':undefined},path),/--authorize-load/);
  await assert.rejects(cloud('run',{...approve,confirm:'c'.repeat(64)},path),/confirm/i);
  for(const [flag,value,error] of [['origin','http://cloud.example',/--origin/],['account','a b',/--account/],['project','a/b',/--project/],
    ['name','../x',/--name/],['token-env','UNSET_TIER_TOKEN',/--token-env/]])
    await assert.rejects(cloud('run',{...approve,[flag]:value},path),error,flag);
  assert.equal(calls.length,0);
  assert.equal((await cloud('run',approve,path)).runId,runId);
  const launch=calls.at(-1);
  assert.equal(launch.origin,scope.origin);
  assert.equal(launch.path,'/v1/runs');
  assert.equal(launch.headers.get('authorization'),'Bearer cloud-secret');
  assert.equal(launch.headers.get('x-account-id'),scope.account);
  assert.equal(launch.headers.get('idempotency-key'),key);
  await cloud('status',{key},path);
  assert.equal(calls.at(-1).path,'/v1/projects/prj-1/miniperf/receipts');
  assert.equal(calls.at(-1).body.name,'shop');
});

// feature: cliFlags/mode
test('cancel sends the reviewed --mode',async t=>{
  const {calls,cloud,file}=await setup(t,({path})=>path.endsWith('/receipts')?{found:true,runId,status:'running'}:[202,{runId,status:'stopping'}]);
  const path=await file('review.json',review),key='launch-0001';
  await assert.rejects(cloud('cancel',{key,mode:'now'},path),/--mode/);
  const plan=await cloud('cancel',{key,mode:'kill'},path);
  assert.equal(plan.mode,'kill');
  await cloud('cancel',{key,mode:'kill',apply:true,confirm:plan.confirm},path);
  assert.deepEqual([calls.at(-1).path,calls.at(-1).body],['/v1/runs/'+runId+'/cancel',{mode:'kill'}]);
});

// feature: cliFlags/test cliFlags/max-calls cliFlags/authorize-generation
test('cloud compile sends the test, the call limit and the permission to generate',async t=>{
  const {calls,cloud}=await setup(t,()=>({state:'pending'}));
  const options={revision:sha,test:testId,output:'pinned','max-calls':'7',key:'compile-01'};
  assert.equal((await cloud('compile',options)).maxCalls,7);
  await assert.rejects(cloud('compile',{...options,apply:true}),/--authorize-generation/);
  await assert.rejects(cloud('compile',{...options,test:'other'}),/--test/);
  await assert.rejects(cloud('compile',{...options,'max-calls':'101'}),/--max-calls/);
  assert.equal(calls.length,0);
  await cloud('compile',{...options,apply:true,'authorize-generation':true});
  assert.deepEqual(calls[0].body,{name:'shop',revision:sha,testId,output:'pinned',maxCalls:7,authorizeGeneration:true});
});

// feature: cliFlags/base cliFlags/base-sequence cliFlags/apply cliFlags/direction cliFlags/output cliFlags/at
test('push, sync and pull act on the reviewed base, sequence, direction, revision and output',async t=>{
  let saved=null;
  const {dir,calls,cloud,file}=await setup(t,({method,body})=>{
    if(method==='GET')return saved??[404,{}];
    saved={revision:body.payload.revision,digest:body.payload.revision,sequence:(saved?.sequence??0)+1,payload:body.payload};
    return {revision:saved.revision,digest:saved.digest,sequence:saved.sequence};
  });
  const source='scenarios:\n  a:\n    steps:\n      - request: {url: "https://shop.example"}\n';
  const path=await file('miniperf.yaml',source);
  const {revision}=await cloud('push',{},path);
  assert.equal(saved,null,'a preview writes nothing');
  await assert.rejects(cloud('push',{apply:true,revision},path),/--base/);
  await cloud('push',{apply:true,revision,base:'new'},path);
  assert.deepEqual([calls.at(-1).method,calls.at(-1).body.base],['PUT',null]);
  await writeFile(path,source+'# two\n');
  const next=(await cloud('sync',{},path)).revision,change={apply:true,revision:next,base:revision};
  await assert.rejects(cloud('sync',change,path),/--direction/);
  await assert.rejects(cloud('push',{...change,'base-sequence':'9'},path),/sequence changed/);
  await cloud('sync',{...change,direction:'push','base-sequence':'1'},path);
  assert.deepEqual([calls.at(-1).body.base,calls.at(-1).body.baseSequence],[revision,1]);
  const output=join(dir,'copy');
  await assert.rejects(cloud('pull',{at:next,apply:true,revision:next}),/--output/);
  await assert.rejects(cloud('pull',{at:'latest'}),/--at/);
  await cloud('pull',{at:next,apply:true,revision:next,output});
  assert.equal(calls.at(-1).path,'/v1/projects/prj-1/miniperf/shop?revision='+next);
  assert.equal(await readFile(join(output,'miniperf.yaml'),'utf8'),source+'# two\n');
});

// feature: cliFlags/expiry cliFlags/digest
test('share sends the chosen expiry and evidence needs the reviewed digest',async t=>{
  const {calls,cloud,file,dir}=await setup(t,()=>({url:'https://cloud.example/r/1',expiresAt:'2027-01-01T00:00:00Z'}));
  await assert.rejects(cloud('share',{expiry:'forever'},sha),/expiry/i);
  await cloud('share',{expiry:'1month',apply:true},sha);
  assert.deepEqual(calls.map(call=>call.body),[{expiry:'1month'}]);
  const results=join(dir,'results');
  assert.equal(await journeyCommand('run',[await file('check.yaml','scenarios:\n  a:\n    steps:\n      - assert: 1 == 1\n'),'--output',results,'--json']),0);
  const {digest}=await cloud('evidence',{},results);
  await assert.rejects(cloud('evidence',{apply:true,digest:sha},results),/--digest/);
  assert.equal(calls.length,1);
  await cloud('evidence',{apply:true,digest},results);
  assert.ok(calls.at(-1).path.startsWith('/v1/projects/prj-1/miniperf/shop/reports/'+digest+'/evidence'));
});
