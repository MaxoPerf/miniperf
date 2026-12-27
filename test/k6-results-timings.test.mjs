// tier: unit
import assert from 'node:assert/strict';
import test from 'node:test';
import {K6Results} from '../dist/executors/load/k6-results.js';

const T='2026-12-27T10:00:00.100Z', LATER='2026-12-27T10:00:00.900Z';
const point=(metric,value,time=T,tags={name:'a',status:'200',scenario:'s',expected_response:'true'})=>
  ({type:'Point',metric,data:{time,value,tags}});
async function collect(results,final=true) {
  const rows=[];
  await results.flush(async row=>{rows.push(row);},final);
  return rows;
}
const feed=(results,events)=>events.forEach(event=>results.json(event,10));

// feature: executors/k6
test('k6 JSON points attach latency, connect time and bytes spread over a window',async()=>{
  const results=new K6Results();
  const request=(name,time)=>[
    point('http_req_duration',12.5,time,{name,status:'200',expected_response:'true'}),
    point('http_req_waiting',9,time,{name,status:'200',expected_response:'true'}),
    point('http_req_connecting',1.5,time,{name,status:'200',expected_response:'true'}),
    point('http_req_tls_handshaking',2,time,{name,status:'200',expected_response:'true'})];
  feed(results,[...request('a',T),...request('b','2026-12-27T10:00:00.200Z'),...request('c','2026-12-27T10:00:00.300Z'),
    point('data_received',1000,LATER)]);
  const rows=await collect(results);
  assert.deepEqual(rows.map(r=>[r.label,r.elapsedMs,r.latencyMs,r.connectMs,r.bytes]),
    [['a',12.5,9,3.5,333],['b',12.5,9,3.5,334],['c',12.5,9,3.5,333]]);
  assert.equal(rows.reduce((n,r)=>n+r.bytes,0),1000);
  for(const row of rows) assert.ok(Object.values(row).every(value=>value!==undefined));
});

// feature: executors/k6
test('k6 leaves bytes absent when no data_received point arrives',async()=>{
  const results=new K6Results();
  feed(results,[point('http_req_duration',5),point('http_req_waiting',4)]);
  const [row]=await collect(results);
  assert.equal('bytes' in row,false);
  assert.equal('connectMs' in row,false);
  assert.equal(row.latencyMs,4);
});

// feature: executors/k6
test('k6 timings of an earlier request never attach to a later one',async()=>{
  const results=new K6Results();
  feed(results,[point('http_req_duration',5),point('http_req_waiting',4,'2026-12-27T10:00:00.500Z')]);
  const [row]=await collect(results);
  assert.equal('latencyMs' in row,false);
});

// feature: executors/k6
test('k6 adds bytes received in a window without requests to the last window with requests',async()=>{
  const results=new K6Results();
  feed(results,[point('http_req_duration',5),point('http_req_duration',6,'2026-12-27T10:00:00.200Z'),
    point('data_received',100,'2026-12-27T10:00:01.500Z'),point('data_received',301,'2026-12-27T10:00:02.500Z')]);
  const rows=await collect(results);
  assert.equal(rows.reduce((n,r)=>n+r.bytes,0),401);
});

// feature: executors/k6
test('k6 CSV groups align timing arrays by index and return all capacity',async()=>{
  const results=new K6Results();
  const header=['metric_name','timestamp','metric_value','name','status','expected_response'];
  const row=(metric,value)=>results.csv([metric,'1710000000',String(value),'a','200','true'],header,10);
  row('http_reqs',1);row('http_reqs',1);
  row('http_req_duration',10);row('http_req_duration',20);
  row('http_req_waiting',7);row('http_req_waiting',8);
  row('http_req_connecting',1);row('http_req_connecting',2);
  row('http_req_tls_handshaking',3);row('http_req_tls_handshaking',4);
  results.csv(['data_received','1710000000','1000','','','' ],header,10);
  assert.ok(results.entries>0);
  const rows=await collect(results);
  assert.deepEqual(rows.map(r=>[r.elapsedMs,r.latencyMs,r.connectMs,r.bytes]),[[10,7,4,500],[20,8,6,500]]);
  assert.equal(results.entries,0);
});

// feature: executors/k6
test('k6 counts a scenario iteration without HTTP only under the platform profile',async()=>{
  const iteration=point('iteration_duration',5,T,{scenario:'s'});
  const plain=new K6Results();plain.countIterations=true;feed(plain,[iteration]);
  assert.equal((await collect(plain)).length,1);
  assert.equal(plain.completedIteration,false);
  const platform=new K6Results();platform.countIterations=true;platform.platform=true;feed(platform,[iteration]);
  assert.equal((await collect(platform)).length,0);
  assert.equal(platform.completedIteration,true);
  const http=new K6Results();http.countIterations=true;http.platform=true;
  feed(http,[point('http_req_duration',5),iteration]);
  assert.equal((await collect(http)).length,1);
  assert.equal(http.completedIteration,false);
});
