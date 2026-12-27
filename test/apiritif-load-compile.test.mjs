// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {compileApiritifScenario as compile} from '../dist/executors/functional/apiritif-expressions.js';
import {prepareApiritif} from '../dist/executors/functional/apiritif-iterations.js';

const golden=JSON.parse(await readFile(new URL('./fixtures/apiritif-compile-golden.json',import.meta.url),'utf8'));
const url='http://127.0.0.1:1/ok';
const one=(extra={},scenario={})=>({...scenario,requests:[{url,...extra}]});

// feature: executors/apiritif
test('scenarios without a new key compile to the same script and template as before',async t=>{
  for(const entry of golden){
    assert.equal(compile(entry.scenario).script,entry.script,entry.name);
    if(entry.template){
      const dir=await mkdtemp(join(tmpdir(),'golden-'));
      t.after(()=>rm(dir,{recursive:true,force:true}));
      const run=await prepareApiritif(dir,entry.scenario,2,3);
      assert.equal((await readFile(run.script,'utf8')).replaceAll(dir,'<DIR>'),entry.template,entry.name);
    }
  }
});

// feature: executors/apiritif
test('think time follows every request, a request value overrides, and time is imported only then',()=>{
  const {script}=compile({'think-time':0.2,requests:[{url},{url,'think-time':'1s'},{url,'think-time':0}]});
  assert.equal(script.split('        time.sleep(0.2)').length-1,1);
  assert.match(script,/\n        time\.sleep\(1\.0\)/);
  assert.equal(script.split('time.sleep').length-1,2);
  assert.match(script,/^import apiritif\nimport time\nimport os\n/);
  assert.ok(!compile(one()).script.includes('import time'));
  assert.ok(compile(one({'think-time':'200ms'})).script.trimEnd().endsWith('time.sleep(0.2)'));
});

// feature: executors/apiritif
test('data sources read one row per iteration and report whether they run out',()=>{
  const looping=compile(one({},{'data-sources':['a.csv']}));
  assert.equal(looping.finite,false);
  assert.match(looping.script,/reader = apiritif\.get_from_thread_store\("maxoperf_csv_0"\)/);
  assert.match(looping.script,/CSVReaderPerThread\(filename, delimiter=",", quoted=True, loop=True\)/);
  assert.match(looping.script,/Expected CSV file in the run bundle/);
  assert.ok(looping.script.indexOf('variables.update(reader.get_vars())')<looping.script.indexOf('apiritif.http.request'));
  assert.ok(looping.script.indexOf('variables = ')<looping.script.indexOf('reader.read_vars()'));
  const finite=compile(one({},{'data-sources':[{path:'b.csv','stop-thread-at-eof':true,delimiter:';',quoted:false},{path:'c.csv',recycle:'True'}]}));
  assert.equal(finite.finite,true);
  assert.match(finite.script,/b\.csv[^]*delimiter=";", quoted=False, loop=False/);
  assert.match(finite.script,/"maxoperf_csv_1"[^]*loop=True/);
  assert.equal(compile(one({},{'data-sources':[{path:'a.csv',loop:false}]})).finite,true);
  for(const [source,message] of [
    [{path:'a.csv',loop:true,'stop-thread-at-eof':true},/Conflicting Apiritif CSV loop settings/],
    [{path:'a.csv',loop:true,recycle:false},/Conflicting Apiritif CSV loop settings/],
    [{path:'a.csv',delimiter:'ab'},/Invalid CSV delimiter/],
    [{path:'a.csv',extra:1},/Invalid Apiritif CSV source/],
    [{delimiter:','},/Invalid Apiritif CSV source/],
    [5,/Invalid Apiritif CSV source/],
  ]) assert.throws(()=>compile(one({},{'data-sources':[source]})),message);
  assert.throws(()=>compile(one({},{'data-sources':'a.csv'})),/Invalid Apiritif CSV source/);
});

// feature: executors/apiritif
test('labels become transactions, smart ones under load',()=>{
  const labelled={requests:[{url,label:'lookup-${row_id}'}]};
  const load=compile(labelled,{performance:true});
  assert.equal(load.transactions,true);
  assert.match(load.script,/        with apiritif\.smart_transaction\("lookup-" \+ str\(variables\["row_id"\]\)\):\n            apiritif\.http\.request\(/);
  const functional=compile(labelled);
  assert.equal(functional.transactions,false);
  assert.match(functional.script,/with apiritif\.transaction\("lookup-" \+ str\(variables\["row_id"\]\)\):/);
  assert.ok(!compile(one()).script.includes('transaction'));
  assert.match(compile(one(),{performance:true}).script,/smart_transaction\("http:\/\/127\.0\.0\.1:1\/ok"\)/);
  assert.match(compile(one({label:'fixed'})).script,/transaction\("fixed"\)/);
  assert.match(compile(one(),{performance:true}).script,/\.assert_ok\(\)/);
});

// feature: executors/apiritif
test('request options render and the timeout is explicit only when asked for or hosted',()=>{
  const rich=compile(one({params:{q:'a b'},'follow-redirects':false},{timeout:'2s'})).script;
  assert.match(rich,/session=vu_session\(\), params=\{"q": "a b"\}, allow_redirects=False, timeout=2\.0, headers=/);
  assert.ok(!compile(one()).script.includes('timeout='));
  assert.match(compile(one(),{host:true}).script,/timeout=30\.0, headers=/);
  assert.match(compile(one({},{timeout:0.5})).script,/timeout=0\.5,/);
  assert.match(compile(one({'follow-redirects':true})).script,/allow_redirects=True/);
});

// feature: executors/apiritif
test('JSONPath checks and extractors render in order after the status check',()=>{
  const {script}=compile(one({'assert-jsonpath':[{jsonpath:'$.a'},{jsonpath:'$.b',validate:true,'expected-value':'x'}],
    'extract-jsonpath':{id:'$.id',name:{jsonpath:'$.name',default:'none'}}}));
  const lines=script.split('\n').filter(line=>/response/.test(line));
  assert.deepEqual(lines.map(line=>line.trim()),[
    'response = apiritif.http.request("GET", "http://127.0.0.1:1/ok", session=vu_session(), headers={}, data=None)',
    'response.assert_ok()',
    'response.assert_jsonpath("$.a")',
    'response.assert_jsonpath("$.b", "x")',
    'variables["id"] = response.extract_jsonpath("$.id", "NOT_FOUND")',
    'variables["name"] = response.extract_jsonpath("$.name", "none")']);
  assert.ok(!compile(one({'extract-jsonpath':{id:'$.id'}},{'auto-assert-ok':false})).script.includes('assert_ok'));
});

// feature: executors/apiritif
test('the hosted script tells the error-body hook whether the request is asserted',()=>{
  const hosted=compile({requests:[{url},{url:url+'2',assert:[{subject:'http-code',contains:404,regexp:false}]},{url:url+'3',assert:['ready']}]},{host:true}).script;
  assert.match(hosted,/def vu_session\(asserts_ok\):\n    apiritif\.put_into_thread_store\(miniperf_asserts_ok=asserts_ok\)\n/);
  assert.deepEqual([...hosted.matchAll(/vu_session\((True|False)\)/g)].map(match=>match[1]),['True','False','True']);
  const plain=compile(one()).script;
  assert.match(plain,/def vu_session\(\):\n    session = /);
  assert.ok(!plain.includes('miniperf_asserts_ok'));
  assert.ok(!compile(one({},{'auto-assert-ok':false}),{host:true}).script.includes('.assert_ok()'));
  assert.match(compile(one({},{'auto-assert-ok':false}),{host:true}).script,/vu_session\(False\)/);
});

// feature: executors/apiritif
test('a runtime value is guarded in a try block only when the run is not a load run',()=>{
  const scenario=one({headers:{authorization:'Bearer ${MAXOPERF_RUNTIME__TOKEN}'}});
  assert.match(compile(scenario).script,/        try:\n/);
  const load=compile(scenario,{performance:true});
  assert.ok(!load.script.includes('        try:'));
  assert.deepEqual(load.runtimeNames,['MAXOPERF_RUNTIME__TOKEN']);
});

// feature: executors/apiritif
test('invalid new settings are refused with a specific message',()=>{
  for(const [scenario,message] of [
    [one({'follow-redirects':'no'}),/Invalid Apiritif redirect policy/],
    [one({params:'x'}),/Invalid or conflicting Apiritif query parameters/],
    [one({method:'GET',body:{a:1},params:{b:2}}),/Invalid or conflicting Apiritif query parameters/],
    [one({label:5}),/Invalid Apiritif label/],
    [one({},{'think-time':'abc'}),/Invalid Apiritif think-time/],
    [one({'think-time':-1}),/Invalid Apiritif think-time/],
    [one({},{timeout:0}),/Invalid Apiritif timeout/],
    [one({},{timeout:'soon'}),/Invalid Apiritif timeout/],
    [one({timeout:3}),/Unsupported generated request option at 0/],
    [one({'assert-jsonpath':[{jsonpath:'$.a',validate:false}]}),/Invalid Apiritif JSONPath assertion/],
    [one({'assert-jsonpath':[{jsonpath:5}]}),/Invalid Apiritif JSONPath assertion/],
    [one({'assert-jsonpath':{jsonpath:'$.a'}}),/Invalid Apiritif JSONPath assertion/],
    [one({'extract-jsonpath':{id:{jsonpath:'$.a',other:1}}}),/Invalid Apiritif JSONPath extractor/],
  ]) assert.throws(()=>compile(scenario),message,JSON.stringify(scenario));
});
