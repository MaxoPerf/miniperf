// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {runNativeApi} from '../dist/journey/api-native-run.js';
import {compileNativeApi} from '../dist/journey/api-native-export.js';
import {locustApiExport} from '../dist/executors/load/locust-api-export.js';
import {locustCorrelationPlugin} from '../dist/executors/load/locust-correlation-plugin.js';

const binary=process.env.MINIPERF_LOCUST_PATH;
const native={skip:!binary && 'Requires native Locust',timeout:45000};
function plan(base,users,iterations){
  return {scenario:'checkout',users,iterations,steps:[
    {id:'create',url:base+'/create',method:'POST',status:200,assertions:[],
      extract:{order:['orders',0,'id'],book:['result','book']}},
    {id:'read',url:base+'/read?fixed=true',method:'GET',status:200,assertions:[],
      query:{orderId:'order',title:'book'}},
  ]};
}

test('Locust exports deterministic standalone correlation code only for correlated tests',()=>{
  const project=plan('http://127.0.0.1:8080',2,3);
  const files=locustApiExport(project,1000);
  assert.deepEqual(files,locustApiExport(project,1000));
  assert.equal(files['miniperf_correlation.py'],locustCorrelationPlugin());
  assert.equal(files['miniperf_runtime.py'],undefined);
  const steps=JSON.parse(files['requests.json']).steps;
  assert.deepEqual(steps[0].extract,project.steps[0].extract);
  assert.deepEqual(steps[1].query,project.steps[1].query);
  delete project.steps[0].extract;
  delete project.steps[1].query;
  assert.equal(locustApiExport(project,1000)['miniperf_correlation.py'],undefined);
});

async function run(t,users,iterations,handler) {
  const cwd=await mkdtemp(join(tmpdir(),'locust-correlation-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const server=createServer(handler);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const {files}=compileNativeApi(JSON.stringify({
    version:1,
    execution:[{scenario:'checkout',executor:'http',concurrency:users,iterations}],
    scenarios:{checkout:{steps:[
      {id:'create',request:{method:'POST',url:base+'/create',status:200,
        extract:{order:'$.orders[0].id',book:'$.result.book'}}},
      {id:'read',request:{url:base+'/read?fixed=true',status:200,
        query:{orderId:'${order}',title:'${book}'}}},
    ]}},
  }),'locust');
  for(const [name,text] of Object.entries(files))await writeFile(join(cwd,name),text);
  const result=await promisify(execFile)(binary,['-f','locustfile.py','--headless','--only-summary','--json'],{
    cwd,env:{PATH:process.env.PATH,HOME:cwd,TMPDIR:cwd},signal:t.signal,timeout:20000,
  }).then(output=>({...output,code:0}),error=>error);
  assert.doesNotMatch(result.stdout+result.stderr,/sensitive-value/);
  const stats=JSON.parse(result.stdout).map(r=>[r.name,r.num_requests,r.num_failures]).sort();
  return {code:result.code,stats};
}

test('one lookup per rotated order ID stays scoped to its Locust user and iteration',native,async t=>{
  const expected=[],actual=[];
  let owner=0;
  const output=await run(t,3,3,(req,res)=>{
    const cookie=req.headers.cookie||('owner='+(++owner));
    if(req.url==='/create'){
      const id='sensitive-value '+expected.length+' +/%?&extra=true#🦉';
      const book='A&B = '+cookie;
      expected.push([cookie,id,book]);
      res.writeHead(200,{'Set-Cookie':cookie,'Content-Type':'application/json'});
      return res.end(JSON.stringify({orders:[{id},{id:'wrong'}],result:{book}}));
    }
    const {pathname,searchParams}=new URL(req.url,'http://127.0.0.1');
    actual.push([req.headers.cookie,searchParams.get('orderId'),searchParams.get('title'),
      pathname,searchParams.get('fixed'),searchParams.size]);
    res.end();
  });
  assert.equal(expected.length,9);
  assert.equal(owner,3);
  assert.deepEqual(actual.sort(),expected.map(row=>[...row,'/read','true',3]).sort());
  assert.deepEqual(output,{code:0,stats:[['create',9,0],['read',9,0]]});
});

test('invalid extraction fails its source without sending stale or partial values',native,async t=>{
  const valid='sensitive-value'+'é'.repeat(2040)+'a';
  assert.equal(Buffer.byteLength(valid),4096);
  const bodies=[
    ...[valid,null,1,'',valid+'b',[],{},undefined].map(id=>JSON.stringify({orders:[{id}],result:{book:'ok'}})),
    ...[[],{'0':{id:'wrong'}},[null,{id:'wrong'}]].map(orders=>JSON.stringify({orders,result:{book:'ok'}})),
    JSON.stringify({orders:[{id:'sensitive-value'}]}),
    '{"orders":[{"id":"a","id":"b"}],"result":{"book":"ok"}}',
    '{"result":',
    JSON.stringify({orders:[{id:'sensitive-value'}],result:{book:'ok'},padding:'z'.repeat(32768)}),
    Buffer.from([255,254,123,125]),
  ];
  let count=0;
  const reads=[];
  const output=await run(t,1,bodies.length,(req,res)=>{
    if(req.url==='/create')return res.end(bodies[count++]);
    reads.push(new URL(req.url,'http://127.0.0.1').searchParams.get('orderId'));
    res.end();
  });
  assert.equal(count,bodies.length);
  assert.deepEqual(reads,[valid]);
  assert.deepEqual(output,{code:1,stats:[['create',count,count-1],['read',1,0]]});
});

test('only an extracted and approved ID reaches the next Locust step',native,async t=>{
  const bodies=[{}, {id:'old',available:false}, {id:'new',available:true}];
  const traffic=[],decisions=[];
  const server=createServer((req,res)=>{
    traffic.push(req.url);
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify(req.url==='/book'?bodies.shift():{}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const result=await runNativeApi(JSON.stringify({
    version:1,
    execution:[{scenario:'catalog',executor:'http',iterations:3}],
    scenarios:{catalog:{steps:[
      {request:{url:base+'/book',status:200,extract:{book:'$.id'}}},
      {ai:{mode:'runtime',action:'assert',instruction:'Check book availability'}},
      {request:{url:base+'/read',status:200,query:{id:'${book}'}}},
    ]}},
  }),'locust',{
    signal:t.signal,timeoutMs:20000,allowGenerated:true,
    runtime:{allowRuntime:true,maxCalls:3,provider:{async decideApi(instruction,observation){
      const {id,available}=JSON.parse(observation.response.body);
      decisions.push(id);
      return {schemaVersion:2,kind:'assertion',observationId:observation.observationId,outcome:available?'pass':'fail'};
    }}},
  });
  assert.equal(result.ok,false);
  assert.deepEqual(result.observed,{requests:4,failed:2});
  assert.deepEqual(result.runtime,{passed:1,failed:1,errors:0});
  assert.deepEqual(decisions,['old','new']);
  assert.deepEqual(traffic,['/book','/book','/book','/read?id=new']);
});
