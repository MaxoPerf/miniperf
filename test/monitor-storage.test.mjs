import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {storageSource} from '../dist/services/storage-source.js';

async function fixture(t,...responses){
  const server=createServer((req,res)=>{
    req.resume();
    const response=responses.shift();
    res.end(typeof response==='string'?response:JSON.stringify(response));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
  });
  return 'http://127.0.0.1:'+server.address().port;
}

function result(total,...buckets){
  return {
    timed_out:false,_shards:{total:1,successful:1,failed:0},
    hits:{total:{value:total,relation:'eq'}},
    aggregations:{groups:{buckets,sum_other_doc_count:0,doc_count_error_upper_bound:0}}
  };
}
function queue(key,value,percent='95.0'){
  return {key,doc_count:1,latest:{value:Date.now()},sample:{values:{[percent]:value}}};
}
function lag(endpoint,percentile=95){
  const poll=storageSource('elasticsearch',{
    endpoint,index:'queues',aggregation:'percentile',percentile,field:'lag_ms',
    'group-by':'queue.keyword',reducer:'max'
  });
  return ()=>poll(AbortSignal.timeout(3000));
}

test('Elasticsearch never reports a passing percentile from conflicting JSON keys',async t=>{
  const reply=JSON.stringify(result(1,queue('private-queue',1001)));
  const poll=lag(await fixture(t,reply.replace('"95.0":1001','"95.0":1001,"95.\\u0030":999'),reply));
  await assert.rejects(poll(),{message:'Storage request failed or response malformed'});
  assert.equal(await poll(),1001);
});

test('Elasticsearch rejects missing bucket coverage and contradictory zero hits',async t=>{
  const a=queue('a',999),b=queue('b',1001);
  const poll=lag(await fixture(t,result(2,a),result(0,a),result(2,a,b),result(1,a,b)));
  await assert.rejects(poll(),/partial/);
  await assert.rejects(poll(),/partial/);
  assert.equal(await poll(),1001);
  // A multi-valued grouping field can put a single document into two buckets.
  assert.equal(await poll(),1001);
});

test('Elasticsearch matches a small percentile rendered in scientific notation exactly',async t=>{
  const poll=lag(await fixture(t,result(1,queue('a',999,'1.0E-4')),result(1,queue('a',999,'1.0E-3'))),0.0001);
  assert.equal(await poll(),999);
  await assert.rejects(poll());
});

test('InfluxDB cannot replace a partial series flag through a duplicate JSON key',async t=>{
  const series={name:'queues',columns:['time','sample'],values:[[Date.now(),999]],partial:true};
  const reply=JSON.stringify({results:[{series:[series]}]});
  const endpoint=await fixture(t,reply.replace('"partial":true','"partial":true,"partial":false'));
  const poll=storageSource('influxdb',{
    endpoint,version:1,dialect:'influxql',database:'queues',
    query:{measurement:'queues',field:'lag_ms'}
  });
  await assert.rejects(poll(AbortSignal.timeout(3000)),{message:'Storage request failed or response malformed'});
});
