// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {compileNativeApi,compilePortableApi} from '../dist/journey/api-native-export.js';
import {apiNativePlan} from '../dist/journey/api-native-plan.js';

const url='https://example.org/books?lang=en';
const source=(...requests)=>JSON.stringify({
  version:1,execution:[{executor:'http',scenario:'books'}],
  scenarios:{books:{steps:requests.map(options=>({request:{url,status:200,...options}}))}},
});
const pairs=[['tag','sci fi'],['page',2],['tag','C++ & café#1'],['sale',false],['tag','']];
const resolved=url+'&tag=sci+fi&page=2&tag=C%2B%2B+%26+caf%C3%A9%231&sale=false&tag=';

test('ordered literal query pairs reach every native and portable exporter without deduplication',async()=>{
  for(const key of ['params','query']){
    const yaml=source({[key]:pairs});
    const expected=source({url:resolved});
    assert.equal(apiNativePlan(yaml).steps[0].url,resolved);
    for(const engine of ['k6','jmeter','locust','gatling']){
      assert.deepEqual(compileNativeApi(yaml,engine),compileNativeApi(expected,engine));
      assert.deepEqual(await compilePortableApi(yaml,engine),await compilePortableApi(expected,engine));
    }
  }
});

test('a unique list permits extraction and same-origin use on subsequent requests',async()=>{
  const yaml=source({params:[['tag','one']],extract:{book:'$.id'}},{query:{item:'${book}'}});
  for(const engine of ['k6','jmeter','locust','gatling']){
    const {plan}=await compilePortableApi(yaml,engine);
    assert.equal(plan.steps[0].url,url+'&tag=one');
    assert.deepEqual(plan.steps[1].query,{item:'book'});
  }
});

test('reject ambiguous, private and dynamic query pairs without printing values',()=>{
  const producer={extract:{book:'$.id'}};
  for(const key of ['params','query']){
    for(const list of [[],['tag'],[['tag']],[[null,'a']],[['tag','a','b']],['tag',1],
      ...[null,{},[],Number.MAX_SAFE_INTEGER+1,'${book}','x${book}','#{book}','token=hidden','Bearer hidden','a\nb'].map(v=>[['tag',v]]),
      ...['','${book}','token','secret','password','api_key','code','constructor','prototype','__proto__','csrf','LANG'].map(k=>[[k,'hidden']]),
      [['tag','one'],['TAG','two']]]){
      assert.throws(()=>apiNativePlan(source(producer,{[key]:list})),e=>e.message.includes(key)&&!e.message.includes('hidden'));
    }
    assert.throws(()=>apiNativePlan(source({[key]:pairs,...producer})),/duplicate/);
    assert.throws(()=>apiNativePlan(source({url:url+'&%74ag=x',[key]:pairs})),/duplicate/);
  }
  assert.throws(()=>apiNativePlan(source(producer,{params:pairs,query:{item:'${book}'}})),/params.*query/);
  assert.throws(()=>apiNativePlan(source({params:pairs,query:[['other','item']]})),/params.*query/);
});
