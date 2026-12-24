// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {loadConfig} from '../dist/config.js';
import {jmeterRequestTree} from '../dist/executors/jmeter-dsl.js';
import {rteProjectionScenario} from './fixtures/jmeter-rte.mjs';

const load=(source,overrides=[])=>loadConfig(['test.yaml'],{env:{},overrides,
  readSource:async path=>({path,content:JSON.stringify(source)})});
const tree=scenario=>jmeterRequestTree(scenario,{},{protocolHandlers:['rte']});
const sample=()=>({
  label:'Send',rteAction:'SEND_INPUT',attentionKey:'ENTER',fields:rteProjectionScenario().requests[0].fields,
  waitFor:{sync:'1m0ms',cursor:{position:'4,5',timeout:'3s'},silent:{stableTime:'65ms'},
    text:{regex:'hello<',searchArea:'(1,2)-(3,4)'}},
  extractCursorPosition:{varname:'cursor'},extractFieldPosition:{varname:'field',basePosition:'(1,2)',fieldOffset:0},
});
const terminal=()=>({protocol:'rte',rteServer:'127.0.0.1:12345',rteProtocol:'VT420',
  rteConfig:{ssl:'NONE',terminalType:'VT420-7',connectionTimeout:'4s'},requests:[sample()]});

test('named and inline RTE aliases produce the same JMX as the native terminal fixture',async()=>{
  const config=await load({execution:[{executor:'jmeter',scenario:'host'},{executor:'jmeter',scenario:terminal()}],
    scenarios:{host:terminal()}});
  const expected=rteProjectionScenario();
  expected.requests[0]['wait-for'].silent={'stable-time':'65ms'};
  for(const scenario of [config.scenarios.host,config.execution[1].scenario]){
    assert.deepEqual(scenario,expected);
    assert.equal(tree(scenario),tree(expected));
  }
});

test('RTE controls and overrides reach only their nested requests',async()=>{
  const scenario=terminal();
  scenario.requests=[{transaction:'Run',includeTimers:false,do:[{if:'true',then:[
    {loop:2,do:[{while:'true',do:[{foreach:'item in records',do:[sample()]}]}]}],else:[sample()]}]}];
  const base='scenarios.host.requests.0.do.0';
  const config=await load({scenarios:{host:scenario}},[
    'scenarios.host.rteConfig.connectionTimeout=8s',
    base+'.then.0.do.0.do.0.do.0.waitFor.text.searchArea=(2,3)-(4,5)',
    base+'.else.0.extractFieldPosition={varname: field, basePosition: "(3,4)", fieldOffset: 2}',
    base+'.else.0.attentionKey=F1',
  ]);
  const xml=tree(config.scenarios.host);
  assert.match(xml,/RTEConnectionConfig.connectTimeout">8000</);
  assert.match(xml,/RTESampler.waitTextAreaRight">5</);
  assert.match(xml,/RTEExtractor.offset">2</);
  assert.match(xml,/RTESampler.attentionKey">F1</);
});

test('RTE aliases reject both spellings in one mapping in either order',async()=>{
  for(const [path,key] of [
    ['rteConfig','terminal-type'],['rteConfig','connection-timeout'],['requests.0','rte-action'],
    ['requests.0','attention-key'],['requests.0','wait-for'],['requests.0.waitFor.silent','stable-time'],
    ['requests.0.waitFor.text','search-area'],['requests.0','extract-cursor-position'],
    ['requests.0','extract-field-position'],['requests.0.extractFieldPosition','base-position'],
    ['requests.0.extractFieldPosition','field-offset'],
  ]){
    const alias=key.replace(/-([a-z])/g,(_,letter)=>letter.toUpperCase());
    for(const first of [true,false]){
      const scenario=terminal();
      const owner=path.split('.').reduce((value,k)=>value[k],scenario);
      const value=owner[alias];
      delete owner[alias];
      Object.assign(owner,first?{[key]:value,[alias]:value}:{[alias]:value,[key]:value});
      await assert.rejects(load({scenarios:{host:scenario}}),/not both/,path+'.'+key);
    }
  }
});

test('RTE aliases do not change unrelated protocols, fields, variables or plugin arguments',async()=>{
  const data={waitFor:'literal','wait-for':'literal',fieldOffset:1,'field-offset':2};
  const source={modules:{custom:{requests:[data],rteConfig:data}},scenarios:{
    other:{protocol:'mqtt',requests:[{...data,payload:terminal()}]},
    host:{...terminal(),variables:data,requests:[{...sample(),fields:[data],body:data}]},
  }};
  const result=await load(source);
  assert.deepEqual(result.modules,source.modules);
  assert.deepEqual(result.scenarios.other,source.scenarios.other);
  assert.deepEqual(result.scenarios.host.variables,data);
  assert.deepEqual(result.scenarios.host.requests[0].fields,[data]);
  assert.deepEqual(result.scenarios.host.requests[0].body,data);
});

test('shared JMeter extractors on terminal requests preserve arbitrary variable names',async()=>{
  const scenario=terminal();
  Object.assign(scenario.requests[0],{
    thinkTime:'1s',
    extractRegexp:{matchNo:{regexp:'(READY)',matchNo:1}},
    extractJsonpath:{fieldOffset:{jsonpath:'$.id',scope:'variable',fromVariable:'original'}},
    extractCssJquery:{searchArea:{expression:'div',matchNo:2}},
    extractXpath:{useNamespaces:{xpath:'//item',validateXml:true,ignoreWhitespace:false,useNamespaces:true,useTolerantParser:true}},
  });
  const result=await load({scenarios:{host:scenario}});
  const req=result.scenarios.host.requests[0];
  assert.deepEqual(req['extract-regexp'],{matchNo:{regexp:'(READY)','match-no':1}});
  assert.equal(req['extract-jsonpath'].fieldOffset['from-variable'],'original');
  assert.equal(req['extract-css-jquery'].searchArea['match-no'],2);
  assert.deepEqual(req['extract-xpath'].useNamespaces,{xpath:'//item','validate-xml':true,'ignore-whitespace':false,
    'use-namespaces':true,'use-tolerant-parser':true});
  assert.match(tree(result.scenarios.host),/ConstantTimer.delay">1000</);
});

test('a later scenario fragment inherits the terminal protocol before merging aliases',async()=>{
  const config=await loadConfig([], {env:{},generated:[
    {scenarios:{host:terminal()}},
    {scenarios:{host:{'rte-config':{'terminal-type':'VT420-8'},'$requests':[{'attention-key':'F3'}]}}},
    {scenarios:{host:{rteConfig:{terminalType:'VT420-9'},$requests:[{attentionKey:'F4'}]}}},
  ]});
  assert.equal(config.scenarios.host['rte-config']['terminal-type'],'VT420-9');
  assert.equal(config.scenarios.host.requests[0]['attention-key'],'F4');
});

test('indexed inline fragments inherit RTE but appended scenarios keep literal fields',async()=>{
  const base={protocol:'rte',requests:[{transaction:'Run',do:[sample()]}]};
  const fragment={$requests:[{$do:[{attentionKey:'F7'}]}]};
  const appended={requests:[{attentionKey:'literal'}]};
  const result=await loadConfig([], {env:{},generated:[
    {execution:[{scenario:base}]},
    {$execution:[{scenario:fragment}]},
    {execution:[{scenario:appended}]},
  ]});
  assert.equal(result.execution[0].scenario.requests[0].do[0]['attention-key'],'F7');
  assert.deepEqual(result.execution[1].scenario,appended);
});
