// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {admitFreeApiRuntime} from '../dist/journey/free-runtime.js';
import {parseProject} from '../dist/journey/project.js';
import {callExternal} from '../dist/journey/tool-external.js';
import {lockFor} from '../dist/index.js';

const load=(steps,more={})=>parseProject(JSON.stringify({version:1,execution:[{executor:'http',scenario:'shop'}],scenarios:{shop:{steps}},...more}),'shop.yaml');
const browser=ai=>[[{ai}],{execution:[{scenario:'shop'}]}];
const url='https://shop.example/';

// [code, accepted, refused, what the message says]
const refused=[
  ['invalid_step_action',[[{request:url}]],[[{clik:'PRIVATE'}]],/exactly one supported action/],
  ['invalid_runtime_action',[[{ai:{mode:'runtime',instruction:'Open?',action:'assert'}}]],
    [[{ai:{mode:'runtime',instruction:'Open?',action:'fly'}}]],/act, assert, type or read/],
  ['invalid_action_sequence',browser({instruction:'Buy',action:['click']}),browser({instruction:'Buy',action:['fly']}),/generated browser actions/],
  ['conflicting_yaml_keys',[[{request:{url,followRedirects:true}}]],
    [[{request:{url,followRedirects:true,'follow-redirects':false}}]],/not both/],
];
// feature: errorCodes/invalid_step_action errorCodes/invalid_runtime_action errorCodes/invalid_action_sequence errorCodes/conflicting_yaml_keys
for(const [code,good,bad,message] of refused)
  test('a project is refused with the diagnostic '+code,()=>{
    assert.equal(load(...good).plans.length,1);
    assert.throws(()=>load(...bad),({diagnostic})=>{
      assert.equal(diagnostic.code,code);
      assert.match(diagnostic.message,message);
      assert.doesNotMatch(diagnostic.message,/PRIVATE/);
      return true;
    });
  });

const rules=(...criteria)=>[[{label:'Home',request:url}],{reporting:[{module:'passfail',criteria}]}];
// feature: errorCodes/invalid_criterion
test('each rule that journeys do not support is an invalid_criterion problem',()=>{
  assert.throws(()=>load(...rules('p95 > 1s','latency > 1','fail > 1%, sometimes')),({problems})=>{
    assert.deepEqual(problems.map(({code,severity,message})=>[code,severity,/criterion \d/.exec(message)[0]]),
      [['invalid_criterion','error','criterion 2'],['invalid_criterion','error','criterion 3']]);
    return true;
  });
});

// feature: errorCodes/criterion_target
test('a rule for a label that no step has is a criterion_target problem',()=>{
  const codes=(...criteria)=>load(...rules(...criteria)).problems.map(({code,severity})=>[code,severity]);
  assert.deepEqual(codes('p95 of Home > 1s'),[]);
  assert.deepEqual(codes('p95 of absent > 1s'),[['criterion_target','error']]);
});

/** Answers every request of the process with one reply. */
function network(t,status,body){
  const real=globalThis.fetch,paths=[];
  t.after(()=>{globalThis.fetch=real;});
  globalThis.fetch=async target=>{paths.push(new URL(target).pathname);return new Response(JSON.stringify(body),{status});};
  return paths;
}

// feature: errorCodes/tool_error
test('a tool whose server refuses the call fails with tool_error and hides the reply',async t=>{
  const call=()=>callExternal({http:url+'tool'},'.','stock.count','count',{},t.signal,{});
  network(t,200,{schemaVersion:1,result:3});
  assert.equal(await call(),3);
  network(t,400,'private detail');
  await assert.rejects(call(),({code,tool,message})=>{
    assert.deepEqual([code,tool,message],['tool_error','stock.count','Tool stock.count HTTP 400']);
    return true;
  });
});

// feature: errorCodes/free_exhausted
test('an exhausted free allowance is refused as free_exhausted with its reset time',async t=>{
  const resetAt='2099-01-01T00:00:00Z';
  const open=()=>admitFreeApiRuntime([{instruction:'Is it open?'}],1,{origin:url.slice(0,-1)},t.signal);
  const paths=network(t,200,{code:'exhausted',resetAt});
  await assert.rejects(open(),error=>error.code==='free_exhausted'&&error.message.includes(resetAt));
  assert.deepEqual(paths,['/v1/miniperf/runtime/admit']);
  network(t,503,{});
  await assert.rejects(open(),error=>error.code===undefined&&/unavailable/.test(error.message));
});

// feature: errorCodes/file_missing errorCodes/not_hosted
test('lockFor names the file it misses and refuses a project with tools',()=>{
  const text=JSON.stringify({version:1,execution:[{scenario:'shop'}],scenarios:{shop:{steps:[{upload:{css:'#f',file:'photo.txt'}}]}}});
  const make=(inputs,more={})=>lockFor({files:{'shop.yaml':JSON.stringify({...JSON.parse(text),...more})},inputs,entry:'shop.yaml',results:{}});
  const inputs={'photo.txt':Buffer.from('hi')};
  assert.match(make(inputs),/^version: 1/);
  assert.throws(()=>make({}),{code:'file_missing',message:'file_missing: photo.txt'});
  assert.throws(()=>make(inputs,{tools:{}}),{code:'not_hosted'});
});
