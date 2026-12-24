// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {LocustWorkers} from '../dist/executors/load/locust-workers.js';

function report(stat={}, patch={}) {
  return {kind:'worker',worker:'east',users:1,errors:{},stats:[{
    method:'GET',name:'shop',num_requests:1,num_failures:0,num_none_requests:0,
    num_reqs_per_sec:{1700000000:1},num_fail_per_sec:{},total_response_time:8.5,total_content_length:5,
    ...stat,
  }],...patch};
}
const rows=instance=>[...instance.finish('shop','orders')].map(e=>e.row);

test('Locust workers require maps and totals even in empty deltas',()=>{
  const empty=report({num_requests:0,num_reqs_per_sec:{},total_response_time:0,total_content_length:0});
  assert.equal(new LocustWorkers('x').add(empty),0);
  for(const field of ['num_requests','num_failures','num_reqs_per_sec','num_fail_per_sec','total_content_length','total_response_time']){
    const bad=structuredClone(empty);
    delete bad.stats[0][field];
    assert.throws(()=>new LocustWorkers('x').add(bad),/Locust worker/,field);
  }
  assert.throws(()=>new LocustWorkers('x').add(report({}, {errors:undefined})),/Locust worker/);
  const old=report();
  delete old.stats[0].num_none_requests;
  const instance=new LocustWorkers('x');
  instance.add(old);
  assert.equal(rows(instance)[0].elapsed,8.5);
});

test('Locust workers reject stray seconds and invalid per-second and missing-time counts',()=>{
  for(const value of [-1,0.5,null,'0',Number.MAX_SAFE_INTEGER+1,NaN,Infinity]){
    for(const patch of [{num_none_requests:value},{num_fail_per_sec:{1700000000:value}},{num_reqs_per_sec:{1700000000:value}}]){
      assert.throws(()=>new LocustWorkers('x').add(report(patch)),/Locust worker/);
    }
  }
  for(const patch of [{num_none_requests:2},{num_fail_per_sec:{1700000001:0}},{num_fail_per_sec:{1700000001:1}},
      {num_reqs_per_sec:{'01':1}},{num_reqs_per_sec:{8640000000001:1}}]){
    assert.throws(()=>new LocustWorkers('x').add(report(patch)),/Locust worker/);
  }
});

test('Locust workers reject aggregate overflow and replace rather than add repeated worker gauges',()=>{
  for(const delta of [report({total_content_length:Number.MAX_SAFE_INTEGER}),report({total_response_time:Number.MAX_VALUE}),report({}, {users:Number.MAX_SAFE_INTEGER})]){
    const instance=new LocustWorkers('x');
    instance.add(delta);
    assert.throws(()=>{instance.add({...delta,worker:'west'}); rows(instance);},/Locust worker/);
  }
  const instance=new LocustWorkers('x');
  instance.add(report({}, {users:Number.MAX_SAFE_INTEGER}));
  instance.add(report());
  assert.equal(rows(instance)[0].concurrency,1);
});

test('Locust workers redact errors and labels while matching failures by original method and name',()=>{
  const name='https://shop.example/private?token=hidden';
  const instance=new LocustWorkers('x');
  for(const [method,secret] of [['GET','alpha'],['POST','bravo']]){
    instance.add(report({name,method,num_failures:1,num_fail_per_sec:{1700000000:1}},
      {errors:{key:{name,method,error:'\x1b[31mBearer '+secret+'\x1b[0m\n',occurrences:1}}}));
  }
  const result=rows(instance);
  assert.doesNotMatch(JSON.stringify(result),/hidden|private|alpha|bravo|\\u001b|\\n/);
  assert.equal(result.length,2);
  assert.equal(result[0].fail,2);
  assert.equal(result[1].sample_count,2);
  assert.equal(result[0].label,result[1].label);
  assert.match(result[1].responseMessage,/REDACTED/);
});

test('Locust workers do not combine colliding labels or double count a named and COMBINED bucket',()=>{
  for(const [first,second] of [['token=alpha','token=bravo'],['COMBINED','orders'],['orders','COMBINED']]){
    const instance=new LocustWorkers('x');
    instance.add(report({name:first}));
    assert.throws(()=>{instance.add(report({name:second}));rows(instance);},/Locust worker/);
  }
});

test('Locust workers never publish partial buckets on a final drain after invalid totals',()=>{
  const instance=new LocustWorkers('x');
  instance.add(report());
  assert.throws(()=>instance.add(report({num_requests:2})),/Inconsistent/);
  assert.throws(()=>rows(instance),/Locust worker/);
  assert.throws(()=>instance.add(report()),/Locust worker/);
});
