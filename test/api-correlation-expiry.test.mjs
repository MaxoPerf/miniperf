// tier: unit
import assert from 'node:assert/strict';
import test from 'node:test';
import {stringify} from 'yaml';
import {compileNativeApi,compilePortableApi} from '../dist/journey/api-native-export.js';

const project=(correlation,extract={order:{header:'X-Order-Id'}})=>stringify({
  version:1,
  execution:[{executor:'http',scenario:'shop',concurrency:2,iterations:1}],
  scenarios:{shop:{steps:[
    {id:'open',request:{url:'https://example.test/open',status:200,extract,...(correlation&&{correlation})}},
    {id:'lookup',request:{url:'https://example.test/lookup',status:200,query:{ref:'${order}'}}},
  ]}},
});

for(const engine of ['k6','locust']){
  test(engine+' carries a per-binding ttl into the plan and the generated call',async()=>{
    const yaml=project({order:{ttl:30,scope:'user'}});
    const native=compileNativeApi(yaml,engine);
    assert.deepEqual(native.plan.steps[0].ttl,{order:30000});
    assert.deepEqual((await compilePortableApi(yaml,engine)).plan,native.plan);
    const files=Object.values(native.files).join('\n');
    assert.match(files,engine==='k6'?/bindings\.extract\(response, step\.extract, step\.ttl\)/:/extract\(response, step\["extract"\], variables, step\.get\("ttl"\)\)/);
    assert.equal(compileNativeApi(project(undefined),engine).plan.steps[0].ttl,undefined);
    assert.doesNotMatch(JSON.stringify(native.files),/A1|secret/);
  });
}

for(const engine of ['jmeter','gatling']){
  test(engine+' rejects a binding ttl instead of ignoring it',async()=>{
    const yaml=project({order:{ttl:30}});
    assert.throws(()=>compileNativeApi(yaml,engine),/ttl is not emitted for (jmeter|gatling).*No request was sent/);
    await assert.rejects(compilePortableApi(yaml,engine),/ttl is not emitted/);
  });
}

test('declared sharing and malformed expiry fail before any traffic',()=>{
  for(const [correlation,message] of [
    [{order:{scope:'shared',ttl:30}},/scope shared is not supported/],
    [{order:{scope:'global'}},/scope must be user/],
    [{order:{ttl:0}},/ttl must be an integer from 1 to 3600/],
    [{order:{ttl:3601}},/ttl must be an integer from 1 to 3600/],
    [{order:{ttl:1.5}},/ttl must be an integer from 1 to 3600/],
    [{order:{ttl:'30'}},/ttl must be an integer from 1 to 3600/],
    [{order:{ttl:30,refresh:'open'}},/unsupported option/],
    [{missing:{ttl:30}},/must name a variable extracted by this request/],
    [[],/correlation must be a mapping/],
  ]) assert.throws(()=>compileNativeApi(project(correlation),'k6'),message,JSON.stringify(correlation));
});

test('a Locust branch condition goes through the ttl-aware equality check',()=>{
  const yaml=stringify({
    version:1,
    execution:[{executor:'http',scenario:'shop',concurrency:1,iterations:1}],
    scenarios:{shop:{steps:[
      {id:'me',request:{url:'https://example.test/me',status:200,extract:{role:'$.role'},correlation:{role:{ttl:5}}}},
      {if:{var:'role',equals:'admin'},then:[{id:'admin',request:{url:'https://example.test/admin',status:200}}],
        else:[{id:'user',request:{url:'https://example.test/user',status:200}}]},
    ]}},
  });
  const files=Object.values(compileNativeApi(yaml,'locust').files).join('\n');
  assert.match(files,/is_value\(variables, when\["var"\], when\["equals"\]\)/);
  assert.match(files,/from miniperf_correlation import extract, is_value, query/);
  assert.doesNotMatch(files,/variables\.get\(when\["var"\]\)/);
});
