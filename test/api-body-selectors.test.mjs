import assert from 'node:assert/strict';
import test from 'node:test';
import {stringify} from 'yaml';
import {compileNativeApi,compilePortableApi} from '../dist/journey/api-native-export.js';

const project=(extract,variable='order')=>stringify({
  version:1,
  execution:[{executor:'http',scenario:'shop',concurrency:1,iterations:1}],
  scenarios:{shop:{steps:[
    {id:'open',request:{url:'https://example.test/open',status:200,extract}},
    {id:'lookup',request:{url:'https://example.test/lookup',status:200,query:{ref:'${'+variable+'}'}}},
  ]}},
});
const selectors=[{setCookie:'sid'},{xml:'/orders/order/@id'},{xml:'/orders/order/id'},{html:'formRef'}];

for(const engine of ['k6','locust']){
  test(engine+' accepts cookie, XML and HTML selectors and ships the matching readers',async()=>{
    for(const selector of selectors){
      const yaml=project({order:selector});
      const native=compileNativeApi(yaml,engine);
      assert.deepEqual(native.plan.steps[0].extract,{order:selector});
      assert.deepEqual((await compilePortableApi(yaml,engine)).plan,native.plan);
    }
    const files=Object.values(compileNativeApi(project({order:{xml:'/a/b'}}),engine).files).join('\n');
    assert.match(files,engine==='k6'?/function readXml/:/def _xml\(/);
    assert.match(files,engine==='k6'?/function readCookie/:/def _cookie\(/);
    assert.match(files,engine==='k6'?/function readHtml/:/def _html\(/);
  });
}

for(const engine of ['jmeter','gatling']){
  test(engine+' rejects cookie, XML and HTML selectors until its plugin implements them',async()=>{
    for(const selector of selectors){
      const yaml=project({order:selector});
      assert.throws(()=>compileNativeApi(yaml,engine),/not emitted for (portable )?(jmeter|gatling).*No request was sent/);
      await assert.rejects(compilePortableApi(yaml,engine),/not emitted/);
    }
  });
}

test('malformed or ambiguous body selectors fail before any engine is chosen',()=>{
  for(const bad of [
    {xml:'//id'},{xml:'/a/b[1]'},{xml:'/a/*'},{xml:'a/b'},{xml:'/ns:a'},{xml:'/a/'},{xml:'/a/@b/c'},{xml:'/'+'a/'.repeat(9)+'b'},
    {xml:'/a/password'},{html:'1bad'},{html:'a b'},{html:'token'},{html:'csrf'},{setCookie:'bad name'},{setCookie:'password'},{setCookie:''},
    {setCookie:'sid',html:'formRef'},{css:'input'},{xml:7},
  ]) assert.throws(()=>compileNativeApi(project({order:bad}),'k6'),/extract requires/,JSON.stringify(bad));
  // One body format per response.
  assert.throws(()=>compileNativeApi(project({order:{xml:'/a/b'},b:{html:'formRef'}}),'k6'),/cannot mix/);
  assert.throws(()=>compileNativeApi(project({order:{xml:'/a/b'},b:{form:'x'}}),'k6'),/cannot mix/);
  assert.throws(()=>compileNativeApi(project({order:{xml:'/a/b'},b:'$.id'}),'k6'),/cannot mix/);
  // A cookie reads no body, so it can accompany one body format.
  compileNativeApi(project({order:{setCookie:'sid'},b:{html:'formRef'}}),'k6');
  compileNativeApi(project({order:{setCookie:'sid'},b:'$.id'}),'locust');
});

test('the exported k6 correlation module uses no sticky regular expression (k6 rejects the flag at load time)',()=>{
  const files=compileNativeApi(project({order:{xml:'/a/b'}}),'k6').files;
  assert.doesNotMatch(files['correlation.js'],/\/[dgimsu]*y[dgimsuy]*(?=[;,).\s])/);
});
