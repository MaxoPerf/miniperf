// tier: unit
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {jmeterRequestTree} from '../dist/executors/jmeter-dsl.js';

const tree=(request,headers={})=>jmeterRequestTree({headers,requests:[{url:'https://example.test/',...request}]});
const raw=xml=>xml.includes('HTTPSampler.postBodyRaw');

// feature: executors/jmeter
test('an object body with a JSON media type is sent as one raw JSON document',()=>{
  for(const type of ['application/json','Application/JSON; charset=utf-8','application/vnd.x+json']) {
    const xml=tree({method:'POST',body:{a:1,b:['x']}},{'content-type':type});
    assert.ok(raw(xml),type);
    assert.ok(xml.includes('{&quot;a&quot;:1,&quot;b&quot;:[&quot;x&quot;]}')||xml.includes('{"a":1,"b":["x"]}'),type);
    assert.doesNotMatch(xml,/Argument\.name/);
  }
});

// feature: executors/jmeter
test('GET, upload and non-JSON object bodies keep form arguments',()=>{
  const json={'Content-Type':'application/json'};
  assert.ok(!raw(tree({method:'GET',body:{a:1}},json)));
  assert.match(tree({method:'GET',body:{a:1}},json),/Argument\.name/);
  const form=tree({method:'POST',body:{a:1}},{'content-type':'application/x-www-form-urlencoded'});
  assert.ok(!raw(form));
  assert.match(form,/Argument\.name/);
  assert.ok(!raw(tree({method:'POST',body:{a:1}})));
});

// feature: executors/jmeter
test('a JSON object body is sent in UTF-8 unless the test names another encoding',()=>{
  const json={'Content-Type':'application/json'},request={method:'POST',body:{name:'Zoë'}};
  assert.match(tree(request,json),/HTTPSampler\.contentEncoding">UTF-8</);
  assert.match(tree({...request,'content-encoding':'ISO-8859-1'},json),/HTTPSampler\.contentEncoding">ISO-8859-1</);
});
