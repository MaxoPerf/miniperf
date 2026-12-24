// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { convertJmx } from '../dist/converters/core.js';
import { jmeterRequestTree } from '../dist/executors/jmeter-dsl.js';
import { loadExecutors } from '../dist/executors/load.js';
import { runSchedule } from '../dist/scheduler.js';

const url = 'http://localhost/source';
const generate = requests => jmeterRequestTree({ requests });
function convert(tree) {
  return convertJmx(`<jmeterTestPlan>
    <hashTree><TestPlan/>
      <hashTree><ThreadGroup testname="users"/>
        <hashTree>${tree}</hashTree>
      </hashTree>
    </hashTree>
  </jmeterTestPlan>`).scenarios.users;
}
const rule = type => generate([{url,assert:[' a.*b ']}])
  .replace('Assertion.test_type">2<','Assertion.test_type">' + type + '<');

test('JMX preserves substring, contains, matches and equals, including negation and whitespace', () => {
  for (const type of [2,6,16,20,1,5,8,12]) {
    const scenario = convert(rule(type));
    const [check] = scenario.requests[0].assert;
    assert.equal(check.regexp, [1,2,5,6].includes(type));
    assert.deepEqual(check.contains,[' a.*b ']);
    assert.ok(jmeterRequestTree(scenario).includes('Assertion.test_type">' + type + '<'));
  }
  assert.throws(() => convert(rule(34)), /Unsupported response assertion/);
  assert.throws(() => convert(rule(2).replace('Assertion.response_data','Assertion.request_headers')), /Unsupported response assertion/);
  const omitted = rule(2).replace('<boolProp name="Assertion.assume_success">false</boolProp>','');
  assert.deepEqual(convert(omitted),convert(rule(2)));
  assert.throws(() => generate([{url,assert:[{contains:'ok',whole:'false'}]}]), /whole/);
});

test('match numbers survive JMX conversion for regex, XPath, CSS and parallel JSON expressions', () => {
  const tree = generate([{url,
    'extract-regexp': {a:{regexp:'(foo)','match-no':-1}},
    'extract-xpath': {b:{xpath:'//p','match-no':2}},
    'extract-css-jquery': {c:{expression:'p','match-no':-1}},
    'extract-jsonpath': {d:{jsonpath:'$.d','match-no':-1, default:'a', concat:true}},
  }]).replace('referenceNames">d<','referenceNames">d;e;f<')
    .replace('jsonPathExprs">$.d<','jsonPathExprs">$.d;$.e;$.f<')
    .replace('defaultValues">a<','defaultValues">a;b;c<')
    .replace('match_numbers">-1<','match_numbers">-1;2;0<');
  const scenario = convert(tree);
  const [request] = scenario.requests;
  assert.equal(request['extract-regexp'].a['match-no'],-1);
  assert.equal(request['extract-xpath'].b['match-no'],2);
  assert.equal(request['extract-css-jquery'].c['match-no'],-1);
  assert.deepEqual(Object.values(request['extract-jsonpath']).map(v => [v['match-no'],v.concat]),[[-1,true],[2,true],[0,true]]);
  assert.deepEqual(convert(jmeterRequestTree(scenario)),scenario);
  const partial = convert(tree.replace('-1;2;0','-1; 2'));
  assert.deepEqual(partial,scenario);
  for (const invalid of ['-1;2;0;0','abc;2;0','-1;2147483648;0']) {
    assert.throws(() => convert(tree.replace('-1;2;0',invalid)), /match/i);
  }
});

const boundary = `<BoundaryExtractor>
  <stringProp name="BoundaryExtractor.refname">sku</stringProp>
  <stringProp name="BoundaryExtractor.lboundary">sku=</stringProp>
  <stringProp name="BoundaryExtractor.rboundary">;</stringProp>
  <stringProp name="RegexExtractor.default">none</stringProp>
  <stringProp name="RegexExtractor.match_number">-1</stringProp>
</BoundaryExtractor><hashTree/>`;
const insert = (tree,child) => tree.replace('</HTTPSamplerProxy><hashTree>','$&'+child);

test('legacy boundary properties are read, native properties take priority and are written for JMeter', () => {
  const legacy = convert(insert(generate([{url}]),boundary));
  const xml = jmeterRequestTree(legacy);
  assert.match(xml,/BoundaryExtractor.default">none</);
  assert.match(xml,/BoundaryExtractor.match_number">-1</);
  assert.deepEqual(convert(xml),legacy);
  const modern = convert(xml.replace('</BoundaryExtractor>',
    '<stringProp name="RegexExtractor.match_number">2</stringProp></BoundaryExtractor>'));
  assert.deepEqual(modern,legacy);
  for (const subject of ['body','response-headers','request-headers','url','code','message','body-unescaped','body-as-document']) {
    const opts = {left:'[', right:']', subject, scope:'variable', 'from-variable':'source'};
    const [request] = convert(generate([{url,'extract-boundary':{v:opts}}])).requests;
    assert.deepEqual(request['extract-boundary'].v,{...opts,default:'NOT_FOUND','match-no':1});
  }
  const opts = {left:'[',right:']',scope:'variable'};
  const alias = generate([{url,extractBoundary:{v:{...opts,fromVariable:'source',matchNo:'${which}',defaultEmpty:true}}}]);
  assert.deepEqual(convert(alias).requests[0]['extract-boundary'].v,
    {...opts,'from-variable':'source','match-no':'${which}','default-empty':true,default:'NOT_FOUND',subject:'body'});
  for (const invalid of [{right:undefined},{subject:'invalid'},{scope:'variable'},{'match-no':-2}]) {
    assert.throws(() => generate([{url,'extract-boundary':{v:{left:'[',right:']',...invalid}}}]));
  }
});

test('native JMeter executes converted regex, JSON and boundary lists and preserves assertion verdicts', {
  timeout: 45000, skip: !process.env.MINIPERF_JMETER_PATH && 'Requires native JMeter',
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'jmeter-extract-'));
  t.after(() => rm(dir, {recursive:true,force:true}));
  const seen = [];
  const server = createServer((req,res) => {
    seen.push(req.url);
    res.setHeader('Content-Type','application/json');
    res.end(JSON.stringify({orders:['a','b'],description:'sku=a;sku=b;'}));
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const tree = generate([
    {url:base+'/source',label:'source',assert:['sku=[ab];'],
      'extract-regexp':{rx:{regexp:'sku=(.);','match-no':-1}},
      'extract-jsonpath':{js:{jsonpath:'$.orders[*]','match-no':-1}}},
    {foreach:'id in sku',do:[{url:base+'/item/${id}/${rx_1}/${rx_2}/${js_1}/${js_2}',label:'item'}]},
    {url:base+'/partial',label:'partial',assert:[{contains:'sku=[ab];',whole:true}]},
    {url:base+'/literal',label:'literal',assert:[{contains:'sku=a;',whole:true,regexp:false}]},
    {url:base+'/denied',label:'negative',assert:[{contains:'sku=[ab];',not:true}]},
  ]);
  const scenario = convert(insert(tree,boundary));
  const rows = [];
  const context = {signal:t.signal,emit:async e => { if (e.kind==='observation') rows.push([e.label,e.outcome]); },reportFailure() {}};
  const instance = await loadExecutors.jmeter.create({
    scenarioId:'users',artifactsDir:dir,scenario,iterations:1,concurrency:1,
  },context);
  await runSchedule([{modules:[instance]}],{context,checkIntervalMs:25});
  assert.deepEqual(seen,['/source','/item/a/a/b/a/b','/item/b/a/b/a/b','/partial','/literal','/denied']);
  assert.deepEqual(rows,[['source','passed'],['item','passed'],['item','passed'],
    ['partial','failed_assertion'],['literal','failed_assertion'],['negative','failed_assertion']]);
});
