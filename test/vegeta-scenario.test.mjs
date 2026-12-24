// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {vegetaExecutor} from '../dist/executors/classic/vegeta.js';

function workload(scenario,controlled=false) {
  const events=[];
  const ctx={signal:AbortSignal.timeout(10000),emit:async event=>events.push(event),
    reportFailure:error=>{throw error;},registerCohort(){}};
  const instance=vegetaExecutor.create({
    scenarioId:'demo',scenario,throughput:scenario.requests?.length??1,
    ...(controlled?{iterations:scenario.requests.length,'cohort-control':{'max-vus':1},
      runId:'run',sessionId:'session',runnerId:'local'}:{'hold-for':'1s'}),
  },ctx);
  return {ctx,instance,events};
}

async function run(scenario,controlled) {
  const {ctx,instance,events}=workload(scenario,controlled);
  try {
    await instance.prepare(ctx);
    await instance.startup(ctx);
    while(!await instance.check(ctx))await delay(20,null,{signal:ctx.signal});
    return events;
  } finally {await instance.shutdown(ctx);}
}

test('invalid Vegeta defaults and requests fail before launch without exposing credentials',async()=>{
  const url='https://example.test';
  for(const [scenario,reason] of [
    ...['/relative','https:bad','http:///bad','ftp://example.test','http://user:private@example.test',false].map(address=>
      [{'default-address':address,requests:[url]},/default-address/]),
    ...[{'X-Key':'private\nvalue'},{'X-Key':'private\x00'},{'X-Key':1},{'Bad Name':'private'}].map(headers=>
      [{headers,requests:[{url,headers:{'x-key':'override'}}]},/header/]),
    [{requests:['/relative']},/URL/],
    [{'default-address':url,requests:['https://user:private@example.test']},/URL/],
    [{'default-address':url,requests:['']},/URL/],
    [{headers:{'X-Key':'private'},requests:[url,'https://other.test']},/origin/],
    [{script:'native.txt',headers:{}},/scenario/],
    [{script:'native.txt','default-address':url},/scenario/],
  ]) {
    const {ctx,instance}=workload(scenario);
    try {
      await assert.rejects(instance.prepare(ctx),error=>{
        assert.match(error.message,reason);
        assert.doesNotMatch(error.message,/private/);
        return true;
      });
    } finally {await instance.shutdown(ctx);}
  }
});

async function peer(t,hits,redirect) {
  const server=createServer((req,res)=>{
    hits.push([req.url,req.headers.authorization,req.headers['x-key'],req.headers['x-mode']]);
    if(req.url==='/redirect')res.writeHead(302,{Location:redirect});
    res.end('ok');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  return 'http://127.0.0.1:'+server.address().port;
}

const native={skip:!process.env.MINIPERF_VEGETA_PATH,timeout:15000};
// feature: executors/vegeta
for(const controlled of [false,true])test('native Vegeta '+(controlled?'cohort':'fixed attack')+
  ' scopes shared headers to the base origin and measures redirects',native,async t=>{
  const local=[],remote=[];
  const other=await peer(t,remote);
  const base=await peer(t,local,other+'/unwanted');
  const events=await run({
    'default-address':base+'/api/',
    headers:{Authorization:'Bearer fixture','X-Key':'fixture','X-Mode':'default'},
    requests:['list?page=2',{url:'/root',label:'root',headers:{'x-MODE':'override'}},
      base+'/same','/redirect',{url:other+'/other',headers:{'X-Mode':'explicit'}}],
  },controlled);
  assert.deepEqual(local.sort(),[
    ['/api/list?page=2','Bearer fixture','fixture','default'],
    ['/redirect','Bearer fixture','fixture','default'],
    ['/root','Bearer fixture','fixture','override'],
    ['/same','Bearer fixture','fixture','default'],
  ]);
  assert.deepEqual(remote,[['/other',undefined,undefined,'explicit']]);
  assert.equal(events.length,5);
  assert.ok(events.every(e=>e.outcome==='passed'));
  assert.equal(events.find(e=>e.label===base+'/redirect').responseCode,'302');
  assert.equal(events.find(e=>e.label==='root').responseCode,'200');
});

test('native Vegeta uses shared headers for a single origin without a base',native,async t=>{
  const hits=[];
  const origin=await peer(t,hits);
  await run({headers:{'X-Key':'shared'},requests:[origin+'/one',origin+'/two']});
  assert.deepEqual(hits.sort(),[['/one',undefined,'shared',undefined],['/two',undefined,'shared',undefined]]);
});

test('generated targets without shared headers preserve native redirects',native,async t=>{
  const hits=[];
  const other=await peer(t,hits);
  const base=await peer(t,hits,other+'/final');
  const events=await run({'default-address':base,requests:['/redirect']});
  assert.deepEqual(hits.map(hit=>hit[0]),['/redirect','/final']);
  assert.equal(events[0].responseCode,'200');
});

test('a single Vegeta measurement survives repeated native EOF records only',async()=>{
  const {cohortResult}=await import('../dist/executors/classic/vegeta-cohort.js');
  // v12.13.0, -lazy -workers=1 -max-workers=1 -rate=0, one preloaded target.
  // A real loopback attack emitted seq 0,1,2. Headers omitted.
  const attack='miniperf-abc';
  const hit={attack,seq:0,code:200,timestamp:'2026-12-14T14:08:08.357250061Z',latency:12037478,
    bytes_out:0,bytes_in:0,error:'',body:null,method:'GET',url:'http://127.0.0.1:43267/list?page=2'};
  const eof={attack,seq:1,code:0,timestamp:'2026-12-14T14:08:08.36929381Z',latency:278628,
    bytes_out:0,bytes_in:0,error:'no targets to attack',body:null,method:'',url:''};
  const again={...eof,seq:2,timestamp:'2026-12-14T14:08:08.369585192Z',latency:1052};
  const decode=(...rows)=>cohortResult(rows.map(row=>JSON.stringify(row)).join('\n')+'\n',attack);
  assert.deepEqual(decode(hit,eof),hit);
  assert.deepEqual(decode(hit,eof,again),hit);
  for(const rows of [[hit],[eof,hit],[hit,eof,eof],[hit,again],[hit,eof,{...hit,seq:2}],
    [hit,eof,{...again,attack:'other'}],[hit,eof,{...again,error:'private'}]]) {
    assert.throws(()=>decode(...rows),/native end-of-targets/);
  }
});

test('native Vegeta cohort check surfaces worker failures even when reportFailure throws',native,async t=>{
  const hits=[];
  const base=await peer(t,hits);
  const {ctx,instance}=workload({requests:[base+'/one']},true);
  ctx.emit=async()=>{throw Error('observation sink failed');};
  try {
    await instance.prepare(ctx);
    await instance.startup(ctx);
    await assert.rejects(async()=>{
      while(!await instance.check(ctx))await delay(20,null,{signal:ctx.signal});
    },/observation sink failed/);
    assert.equal(hits.length,1);
  } finally {await instance.shutdown(ctx);}
});
