// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {storageSource} from '../dist/services/storage-source.js';

const signal=()=>AbortSignal.timeout(3000);
const query={measurement:'queues',field:'lag',tags:{queue:"a'b"}};
const v1={version:1,dialect:'influxql',database:'queue metrics',query};
const v2={version:2,dialect:'flux',org:'dev & ops',bucket:'queue metrics',query};
const es={index:'queue-*'};
const hits=(count=1)=>({timed_out:false,_shards:{total:1,successful:1,failed:0},
  hits:{total:{value:count,relation:'eq'}},aggregations:{latest:{value:Date.now()}}});
const influx=(...values)=>({results:[{series:values.map((value,i)=>({
  name:'queues',tags:{queue:"a'b",worker:String(i)},columns:['time','sample'],values:[[Date.now(),value]]
}))}]});
const flux=(value='1.001',type='double',time=new Date().toISOString())=>[
  '#datatype,string,long,dateTime:RFC3339,'+type+',string,string,string',
  ',result,table,_time,_value,_measurement,_field,queue',
  ',_result,0,'+time+','+value+',queues,lag,a\'b',''
].join('\r\n');

async function fixture(t,...responses){
  const calls=[];
  const server=createServer(async(req,res)=>{
    let body='';
    for await(const part of req)body+=part;
    calls.push({url:new URL(req.url,'http://127.0.0.1'),headers:req.headers,method:req.method,body});
    const reply=responses.shift();
    if(typeof reply==='function')return reply(res);
    res.end(typeof reply==='string'?reply:JSON.stringify(reply));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
  });
  return {endpoint:'http://127.0.0.1:'+server.address().port+'/monitor/',calls};
}
function credentials(t){
  process.env.MINIPERF_TEST_STORAGE_KEY='private-key';
  process.env.MINIPERF_TEST_STORAGE_USER='reader';
  t.after(()=>{
    delete process.env.MINIPERF_TEST_STORAGE_KEY;
    delete process.env.MINIPERF_TEST_STORAGE_USER;
  });
  return 'MINIPERF_TEST_STORAGE_KEY';
}

test('Elasticsearch uses exact counts including zero and a bounded filtered search',async t=>{
  const {endpoint,calls}=await fixture(t,hits(0),hits(10001));
  const query={term:{queue:'orders'}};
  const poll=storageSource('elasticsearch',{endpoint,...es,query,window:'30s','api-key-env':credentials(t)});
  assert.equal(calls.length,0);
  assert.equal(await poll(signal()),0);
  assert.equal(await poll(signal()),10001);
  const {url,method,headers,body}=calls[0];
  assert.equal(method,'POST');
  assert.equal(url.pathname,'/monitor/queue-*/_search');
  assert.equal(url.searchParams.get('allow_partial_search_results'),'false');
  assert.equal(headers.authorization,'ApiKey private-key');
  const search=JSON.parse(body);
  assert.equal(search.size,0);
  assert.equal(search.track_total_hits,true);
  assert.deepEqual(search.query.bool.filter,[{range:{'@timestamp':{gte:'now-30s',lte:'now'}}},query]);
  assert.deepEqual(search.aggs.latest,{max:{field:'@timestamp'}});
});

test('Elasticsearch reduces per-queue percentiles only with an explicit reducer',async t=>{
  const buckets=[999,1001].map((n,i)=>({key:String(i),doc_count:1,latest:{value:Date.now()},sample:{values:{'95.0':n}}}));
  const reply={...hits(2),aggregations:{groups:{buckets,sum_other_doc_count:0,doc_count_error_upper_bound:0}}};
  const {endpoint,calls}=await fixture(t,reply,reply,{...reply,aggregations:{groups:{...reply.aggregations.groups,sum_other_doc_count:1}}});
  const config={endpoint,...es,'group-by':'queue.keyword',aggregation:'percentile',percentile:95,field:'lag'};
  await assert.rejects(storageSource('elasticsearch',config)(signal()),/reducer/);
  const poll=storageSource('elasticsearch',{...config,reducer:'max'});
  assert.equal(await poll(signal()),1001);
  const {groups}=JSON.parse(calls[0].body).aggs;
  assert.equal(groups.terms.field,'queue.keyword');
  assert.deepEqual(groups.aggs.sample,{percentiles:{field:'lag',percents:[95]}});
  await assert.rejects(poll(signal()),/partial/);
});

test('Elasticsearch fails closed on incomplete or stale results and missing numeric data',async t=>{
  const {endpoint}=await fixture(t,{...hits(),timed_out:true},{...hits(),_shards:{failed:1}},
    {...hits(),hits:{total:{value:10000,relation:'gte'}}},{...hits(),aggregations:{latest:{value:0}}},
    hits(0),{...hits(),aggregations:{...hits().aggregations,sample:{value:null}}});
  const poll=storageSource('elasticsearch',{endpoint,...es});
  for(let i=0;i<4;i++)await assert.rejects(poll(signal()));
  const avg=storageSource('elasticsearch',{endpoint,...es,aggregation:'avg',field:'lag'});
  for(let i=0;i<2;i++)await assert.rejects(avg(signal()));
});

test('InfluxDB 1 selects one typed point per series with escaped tags and basic auth',async t=>{
  const {endpoint,calls}=await fixture(t,influx(0),influx(999,1001),influx(1,2));
  const config={endpoint,...v1,'username-env':'MINIPERF_TEST_STORAGE_USER','password-env':credentials(t)};
  const poll=storageSource('influxdb',{...config,reducer:'mean'});
  assert.equal(await poll(signal()),0);
  assert.equal(await poll(signal()),1000);
  await assert.rejects(storageSource('influxdb',config)(signal()),/reducer/);
  const {url,headers,method}=calls[0];
  assert.equal(method,'GET');
  assert.equal(url.pathname,'/monitor/query');
  assert.equal(url.searchParams.get('db'),'queue metrics');
  assert.equal(url.searchParams.get('epoch'),'ms');
  assert.match(url.searchParams.get('q'),/SELECT "lag" AS "sample" FROM "queues"/);
  assert.ok(url.searchParams.get('q').includes('"queue" = \'a\\\'b\''));
  assert.match(url.searchParams.get('q'),/GROUP BY \* ORDER BY time DESC LIMIT 1/);
  assert.equal(headers.authorization,'Basic '+Buffer.from('reader:private-key').toString('base64'));
  assert.ok(!url.href.includes('private-key'));
});

test('InfluxDB 2 selects fresh numeric Flux tables and rejects late errors, stale data and strings',async t=>{
  const {endpoint,calls}=await fixture(t,flux(),flux('0','long'),flux('1','string'),
    flux('1','double','2000-01-01T00:00:00Z'),flux()+'\r\n,error,reference\r\n,private-key,0\r\n',flux('Infinity'));
  const poll=storageSource('influxdb',{...v2,endpoint,'token-env':credentials(t)});
  assert.equal(await poll(signal()),1.001);
  assert.equal(await poll(signal()),0);
  for(let i=0;i<4;i++)await assert.rejects(poll(signal()),e=>!String(e).includes('private-key'));
  const {url,headers,method,body}=calls[0];
  assert.equal(method,'POST');
  assert.equal(url.pathname,'/monitor/api/v2/query');
  assert.equal(url.searchParams.get('org'),v2.org);
  assert.equal(headers.authorization,'Token private-key');
  const {query:text}=JSON.parse(body);
  assert.match(text,/from\(bucket: "queue metrics"\)/);
  assert.match(text,/range\(start: -60000ms\)/);
  assert.ok(text.includes('r["queue"] == "a\'b"'));
  assert.match(text,/last\(\)/);
});

test('InfluxDB 1 rejects stale, missing, partial and malformed samples',async t=>{
  const stale=influx(123);
  stale.results[0].series[0].values[0][0]=Date.now()-120000;
  const partial=influx(123);
  partial.results[0].series[0].partial=true;
  const {endpoint}=await fixture(t,stale,partial,influx(),influx('23'),influx(null),{results:[{error:'private-key'}]});
  const poll=storageSource('influxdb',{endpoint,...v1});
  for(let i=0;i<6;i++)await assert.rejects(poll(signal()),e=>!String(e).includes('private-key'));
});

test('Storage collectors reject unsafe or ambiguous settings before sending requests',()=>{
  const endpoint='https://storage.example';
  for(const config of [{...es,index:'../another'},{...es,aggregation:'min'},{...es,field:'lag'},
    {...es,query:'raw'},{...es,window:0},{...es,window:'1500ms'},{...es,reducer:'other'},{...es,'api-key-env':'bad env'},
    {...es,endpoint:'http://storage.example'},{...es,endpoint:'https://user:pass@storage.example'},
    {...es,endpoint:'https://storage.example?secret=private-key'},{...es,token:'private-key'}])
    assert.throws(()=>storageSource('elasticsearch',{endpoint,...config}),e=>!String(e).includes('private-key'));
  for(const config of [{...v1,version:3},{...v1,dialect:'flux'},{...v2,database:'oops'},
    {...v2,query:{...query,field:'${secret}'}},{...v1,'username-env':'USER'},{...v1,query:{...query,tags:{a:23}}}])
    assert.throws(()=>storageSource('influxdb',{endpoint,...config}));
});

test('Storage requests refuse redirects, bounded read overflow, cancellation and credential leaks',async t=>{
  const {endpoint,calls}=await fixture(t,res=>res.writeHead(302,{Location:'/wrong'}).end(),
    res=>res.writeHead(403).end('private-key'), 'x'.repeat(1048577),res=>res.write('{'));
  const poll=storageSource('elasticsearch',{endpoint,...es,'api-key-env':credentials(t)});
  await assert.rejects(poll(signal()));
  await assert.rejects(poll(signal()),e=>/403/.test(e.message)&&!e.message.includes('private-key'));
  await assert.rejects(poll(signal()),/large|limit/);
  await assert.rejects(poll(AbortSignal.timeout(100)),/abort|cancel|timeout/i);
  assert.equal(calls.length,4);
});

test('Influx results reject duplicate or mismatched series, incomplete tables and malformed typed fields',async t=>{
  const duplicate=influx(999,1001);
  duplicate.results[0].series[1].tags.worker='0';
  const wrongTag=influx(1001);
  wrongTag.results[0].series[0].tags.queue='other';
  const row=flux().trim().split('\r\n').at(-1);
  const {endpoint}=await fixture(t,duplicate,wrongTag,flux()+row+'\r\n',
    flux().replace("a'b",'other'),flux()+flux().split('\r\n')[0],flux('12.3','long'),
    flux('1','double','2026'),flux()+row.replace(',0,',',1,').replace('1.001,queues','2,queues')+'\r\n');
  const first=storageSource('influxdb',{endpoint,...v1,reducer:'sum'});
  const second=storageSource('influxdb',{endpoint,...v2,reducer:'sum'});
  for(let i=0;i<2;i++)await assert.rejects(first(signal()));
  for(let i=0;i<5;i++)await assert.rejects(second(signal()));
  assert.equal(await second(signal()),3.001);
});

test('Credentials resolve at each poll and missing bindings never send a request',async t=>{
  const {endpoint,calls}=await fixture(t,flux(),flux());
  const name=credentials(t);
  const poll=storageSource('influxdb',{...v2,endpoint,'token-env':name});
  await poll(signal());
  process.env[name]='rotated';
  await poll(signal());
  delete process.env[name];
  await assert.rejects(poll(signal()),/credential/);
  assert.deepEqual(calls.map(c=>c.headers.authorization),['Token private-key','Token rotated']);
});

test('Elasticsearch rejects duplicate term buckets and malformed percentile keys',async t=>{
  const bucket={key:'a',doc_count:1,latest:{value:Date.now()},sample:{values:{95:4}}};
  const reply=(...buckets)=>({...hits(buckets.length),aggregations:{groups:{buckets,sum_other_doc_count:0,doc_count_error_upper_bound:0}}});
  const {endpoint}=await fixture(t,reply(bucket,bucket),reply({...bucket,sample:{values:{'0x5F':6}}}));
  const poll=storageSource('elasticsearch',{endpoint,...es,aggregation:'percentile',percentile:95,field:'lag','group-by':'queue',reducer:'sum'});
  await assert.rejects(poll(signal()));
  await assert.rejects(poll(signal()));
});

test('Flux permits CRLF separators across typed tables and preserves literal tag spacing',async t=>{
  const first=flux().replace("a'b"," a'b ");
  const second=flux('2','long').replace("a'b"," a'b ").replace(',0,',',1,');
  const {endpoint,calls}=await fixture(t,first+'\r\n'+second);
  const poll=storageSource('influxdb',{endpoint,...v2,query:{...query,tags:{queue:" a'b "}},reducer:'min'});
  assert.equal(await poll(signal()),1.001);
  assert.ok(JSON.parse(calls[0].body).query.includes('" a\'b "'));
});

test('Elasticsearch rejects non-object filters and oversized filters before polling',()=>{
  const endpoint='https://storage.example';
  for(const query of [{term:null},{term:'private-key'},{term:{queue:'b'.repeat(65536)}}])
    assert.throws(()=>storageSource('elasticsearch',{endpoint,...es,query}));
});
