// tier: unit
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {parseProject} from '../dist/journey/project.js';
import {parse} from 'yaml';
import {browserActions,controlActions,loopEvents,projectEvents} from '../dist/journey/declarations.js';
import {
  aliasFor,normalizeProjectKeys,normalizeFlowKeys,normalizeToolKeys,normalizeServerKeys,
} from '../dist/journey/yaml-keys.js';

test('grammar aliases preserve acronyms and round-trip every browser action and lifecycle event',()=>{
  assert.equal(aliasFor('baseURL'),'base-url');
  assert.equal(aliasFor('beforeLoopItem'),'before-loop-item');
  assert.equal(aliasFor('for-each'),'forEach');
  assert.equal(aliasFor('click'),'click');
  for(const name of [...browserActions,...controlActions,...projectEvents,...loopEvents,'baseURL']){
    assert.equal(aliasFor(aliasFor(name)),name);
  }
  for(const name of browserActions){
    assert.deepEqual(normalizeFlowKeys({steps:[{[aliasFor(name)]:'example'}]}),{steps:[{[name]:'example'}]});
  }
});

test('project settings, tools, hooks and MCP declarations keep author-defined namespaces and arguments',()=>{
  const data={'timeout-ms':100,timeoutMs:'literal','before-step':true,'test-id':false};
  const tool={'timeout-ms':500,headers:data,functions:{'reset-variables':{parameters:['timeout-ms']}}};
  const server={'expected-version':'2.1',env:data};
  const hooks={'before-loop-item':[{call:'shop.add',with:data}],'on-cancel':[]};
  const doc={
    'variables-lifetime':'virtualUser',config:data,variables:data,headers:data,profiles:{'base-url':data},
    datasets:{'reset-variables':{rows:[data]}},execution:[{scenario:'open-window','hold-for':'5s'}],
    browser:{'base-url':'https://example.test','ws-endpoint':'ws://example.test','executable-path':'chrome'},
    tools:{'timeout-ms':tool},mcp:{servers:{'expected-version':server}},hooks,
    scenarios:{'open-window':{'flow-snapshot':'digest','variables-lifetime':'iteration',
      hooks:{'on-failure':[]},browser:{'base-url':'https://other.test'},steps:[]}},
  };
  const before=structuredClone(doc);
  const normalized=normalizeProjectKeys(doc);
  assert.deepEqual(doc,before);
  assert.deepEqual(normalized,{
    variablesLifetime:'virtualUser',config:data,variables:data,headers:data,profiles:doc.profiles,
    datasets:doc.datasets,execution:doc.execution,
    browser:{baseURL:'https://example.test',wsEndpoint:'ws://example.test',executablePath:'chrome'},
    tools:{'timeout-ms':{timeoutMs:500,headers:data,functions:tool.functions}},
    mcp:{servers:{'expected-version':{expectedVersion:'2.1',env:data}}},
    hooks:{beforeLoopItem:hooks['before-loop-item'],onCancel:[]},
    scenarios:{'open-window':{flowSnapshot:'digest',variablesLifetime:'iteration',
      hooks:{onFailure:[]},browser:{baseURL:'https://other.test'},steps:[]}},
  });
  assert.deepEqual(normalizeToolKeys(tool),normalized.tools['timeout-ms']);
  assert.deepEqual(normalizeServerKeys(server),normalized.mcp.servers['expected-version']);
  assert.deepEqual(normalizeProjectKeys(normalized),normalized);
});

test('response selectors accept both spellings, keep destination names and refuse duplicates',()=>{
  const project=selectors=>({scenarios:{read:{steps:[{request:{url:'http://127.0.0.1/',...selectors}}]}}});
  for(const key of ['extract','extract-regexp','extract-xpath','extract-css-jquery']){
    const canonical={[key]:{matchNo:{xpath:'//a','use-namespaces':true,'match-no':2}}};
    assert.deepEqual(normalizeProjectKeys(project({[key]:{matchNo:{xpath:'//a',useNamespaces:true,matchNo:2}}})),project(canonical));
    assert.deepEqual(normalizeProjectKeys(project(canonical)),project(canonical));
    assert.throws(()=>normalizeProjectKeys(project({[key]:{a:{matchNo:1,'match-no':1}}})),/not both/);
  }
});

test('nested flow steps, compiled actions and page elements normalize only structural keys',()=>{
  const data={'test-id':'literal',testId:'other','assert-text':{},'not-equals':1};
  const original={
    parameters:{item:{default:data}},elements:{'test-id':{'test-id':'locator'}},
    steps:[{transaction:'group',steps:[{forEach:{elements:[{'test-id':'item'}]},hooks:{'before-each':[]},do:[
      {if:{actual:data,'not-equals':data},then:[
        {ai:{action:'act',input:data,compiled:[
          {click:{'test-id':'btn'}},
          {'assert-text':{target:{role:'button','element-id':'save'},expected:'Done'}},
          {'assert-page-contains':{text:'success','ignore-case':true}},
        ]}},
        {ai:{compiled:{'store-text':{'test-id':'result'}}}},
      ],else:[{'reset-variables':['item']}]},
    ]}]}],
  };
  const flow=normalizeFlowKeys(original);
  assert.deepEqual(flow.parameters,original.parameters);
  assert.deepEqual(flow.elements,{'test-id':{testId:'locator'}});
  const loop=flow.steps[0].steps[0];
  assert.deepEqual(loop['for-each'],{elements:[{testId:'item'}]});
  assert.deepEqual(loop.hooks,{beforeEach:[]});
  assert.deepEqual(loop.do,[{
    if:{actual:data,notEquals:data},then:[
      {ai:{action:'act',input:data,compiled:[
        {click:{testId:'btn'}},
        {assertText:{target:{role:'button',elementId:'save'},expected:'Done'}},
        {assertPageContains:{text:'success',ignoreCase:true}},
      ]}},
      {ai:{compiled:{storeText:{testId:'result'}}}},
    ],else:[{resetVariables:['item']}],
  }]);
});

test('request options normalize while JSON, extraction names and expected objects stay literal',()=>{
  const data={'expected-value':1,expectedValue:2,'follow-redirects':true};
  const extract={expectedValue:{jsonpath:'$.expected-value',default:data}};
  const request={'cookie-transfer':'both','follow-redirects':false,extractJsonpath:extract,
    assertJsonpath:[{jsonpath:'$',expectedValue:data}],json:data,query:data,headers:data,form:data,multipart:data};
  const flow=normalizeFlowKeys({steps:[{request}]});
  assert.deepEqual(flow.steps[0].request,{
    cookieTransfer:'both',followRedirects:false,'extract-jsonpath':extract,
    'assert-jsonpath':[{jsonpath:'$','expected-value':data}],json:data,query:data,headers:data,form:data,multipart:data,
  });
});

test('browser option keys and shared timeouts normalize without rewriting literal values or loop rows',()=>{
  const data={'test-id':'literal','timeout-ms':4,steps:[{'open-window':true}]};
  const steps=[
    {action:'double-click',target:{by:'test-id',value:'full-page'}},
    {drag:{source:[{'test-id':'left'}],target:{'test-id':'right'}}},
    {screenshot:{'full-page':true}},{'store-url':{'query-param':'test-id'}},
    {barrier:{'timeout-ms':1}},{await:{'timeout-ms':2}},{pop:{'timeout-ms':3}},
    {publish:{value:data}},{forEach:[data],steps:[{use:'open-window',with:data,save:data}]},
  ];
  assert.deepEqual(normalizeFlowKeys({steps}).steps,[
    steps[0],{drag:{source:[{testId:'left'}],target:{testId:'right'}}},
    {screenshot:{fullPage:true}},{storeUrl:{queryParam:'test-id'}},
    {barrier:{timeoutMs:1}},{await:{timeoutMs:2}},{pop:{timeoutMs:3}},
    steps[7],{'for-each':[data],steps:steps[8].steps},
  ]);
});

test('rejects duplicate spellings in both orders, even if the option values agree',()=>{
  for(const pair of [{baseURL:'x','base-url':'x'},{'base-url':'x',baseURL:'x'}]){
    assert.throws(()=>normalizeProjectKeys({browser:pair}),/baseURL.*base-url/);
  }
  for(const step of [
    {forEach:[],'for-each':[]},{assertText:{},'assert-text':{}},
    {request:{'follow-redirects':true,followRedirects:false}},
    {ai:{compiled:[{click:{testId:'a','test-id':'b'}}]}},
    {hooks:{beforeEach:[],'before-each':[]}},
  ])assert.throws(()=>normalizeFlowKeys({steps:[step]}),/not both/);
});

test('anchors are interpreted per grammar position and cycles are rejected even in literal data',()=>{
  const input=parse('browser: &opts {base-url: https://shop.invalid}\nconfig: *opts\nvariables: *opts');
  const result=normalizeProjectKeys(input);
  assert.deepEqual(result.browser,{baseURL:'https://shop.invalid'});
  assert.deepEqual(result.config,{'base-url':'https://shop.invalid'});
  assert.deepEqual(result.variables,result.config);
  assert.notStrictEqual(result.config,input.config);
  assert.throws(()=>normalizeProjectKeys(parse('config: &loop {x: *loop}')),/cycle/);
  assert.throws(()=>normalizeFlowKeys(parse('steps: &loop [{transaction: x, steps: *loop}]')),/cycle/);
});

test('project planning uses canonical names in pinned flows and page maps without rewriting pinned bytes',()=>{
  function pin(content){
    return {content,sha256:createHash('sha256').update(content).digest('hex')};
  }
  const pins={
    'flows/buy.yaml':pin(`
steps:
  - ai:
      mode: compiled
      action: assert
      instruction: Verify status
      compiled:
        assert-text: {target: shop.status, expected: Reserved}
`),
    'shop.yaml':pin('elements: {status: {test-id: status}}'),
  };
  const doc=`
pages: {shop: shop.yaml}
scenarios:
  buy:
    steps:
      - forEach: [one]
        do:
          - use: buy
          - request:
              url: https://shop.invalid/items
              follow-redirects: false
`;
  const [plan]=parseProject(doc,'journey.yaml',undefined,undefined,undefined,pins).plans;
  const [check,fetch]=plan.steps[0].do;
  assert.deepEqual(check.ai.compiled,{assertText:{target:{testId:'status'},expected:'Reserved'}});
  assert.equal(fetch.request.followRedirects,false);
  assert.deepEqual({...plan.flowPins},pins);
  assert.throws(()=>parseProject(doc+'              followRedirects: true\n','journey.yaml'),
    /followRedirects.*follow-redirects/);
});

test('tool method read-only aliases normalize and reject duplicates at the parser boundary',()=>{
  const yaml=key=>`tools:\n  stock:\n    module: stock.mjs\n    functions:\n      find:\n        ai: true\n        ${key}: true\nscenarios:\n  shop:\n    steps: []\n`;
  const a=parseProject(yaml('readOnly'),'journey.yaml');
  const b=parseProject(yaml('read-only'),'journey.yaml');
  assert.deepEqual(b.project.tools,a.project.tools);
  assert.equal(normalizeToolKeys({functions:{find:{'read-only':true}}}).functions.find.readOnly,true);
  for(const pair of ['readOnly: true\n        read-only: true','read-only: true\n        readOnly: false'])
    assert.throws(()=>parseProject(yaml('readOnly').replace('readOnly: true',pair),'journey.yaml'),/readOnly.*read-only/);
});
