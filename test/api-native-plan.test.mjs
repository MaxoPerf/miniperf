// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {compileNativeApi,compilePortableApi} from '../dist/journey/api-native-export.js';
import {apiNativePlan} from '../dist/journey/api-native-plan.js';
import {parseProject} from '../dist/journey/project.js';

const url='http://127.0.0.1:8787/?item=atlas';
const fixture=`version: 1
execution:
  - {executor: http, scenario: books, concurrency: 2, iterations: 3}
scenarios:
  books:
    steps:
      - id: lookup
        request: {method: GET, url: '${url}', status: 200}
      - id: accepted
        ai: {mode: runtime, action: assert, instruction: 'Is the book available?'}
`;
const get={request:{url,status:200}};
const check={ai:{mode:'runtime',instruction:'Available?'}};
const project=(steps,execution={})=>JSON.stringify({
  version:1,execution:[{executor:'http',scenario:'books',...execution}],scenarios:{books:{steps}},
});

test('native API plan accepts the same literal project and pacing as a journey',()=>{
  const [journey]=parseProject(fixture,'books.yaml').plans;
  assert.deepEqual(apiNativePlan(fixture),{
    scenario:journey.name,users:journey.concurrency,iterations:journey.pacing.iterations,
    steps:[{id:'lookup',method:'GET',url,status:200,
      assertions:[{id:'accepted',instruction:'Is the book available?'}]}],
  });
});

test('requests retain source order and each assertion reads only the most recent response',()=>{
  const request=(method,status)=>({request:{method,status,url}});
  assert.deepEqual(apiNativePlan(project([
    get,check,{mode:'runtime',ai:'Has a title?'},request('post',201),
    request('PUT',202),{id:'updated',...check},request('DELETE',204),
  ])),{
    scenario:'books',users:1,iterations:1,steps:[
      {id:'step-1',method:'GET',url,status:200,assertions:[
        {id:'step-2',instruction:'Available?'},{id:'step-3',instruction:'Has a title?'},
      ]},
      {id:'step-4',method:'POST',url,status:201,assertions:[]},
      {id:'step-5',method:'PUT',url,status:202,assertions:[{id:'updated',instruction:'Available?'}]},
      {id:'step-7',method:'DELETE',url,status:204,assertions:[]},
    ],
  });
});

test('direct response policy accepts either spelling of an explicit false',()=>{
  const direct=apiNativePlan(project([get]));
  assert.deepEqual(direct.steps[0].assertions,[]);
  for(const key of ['follow-redirects','followRedirects']){
    assert.deepEqual(apiNativePlan(project([{request:{...get.request,[key]:false}}])),direct);
  }
});

test('invalid YAML, ambiguous source actions and duplicate spelling produce source diagnostics',()=>{
  assert.throws(()=>apiNativePlan('version: 1\n'+fixture),/:2:1 DUPLICATE_KEY/);
  assert.throws(()=>apiNativePlan(fixture.replace('GET,','GET, follow-redirects: true, followRedirects: false,')),/followRedirects/);
  assert.throws(()=>apiNativePlan(project([{...get,...check}])),/conflicts with/);
  assert.throws(()=>apiNativePlan('version: 1\nexecution: &loop [*loop]'),/alias cycle/);
});

// feature: scenarioKeys/flowSnapshot
test('one literal HTTP scenario with a finite positive load is required',()=>{
  for(const [yaml,error] of [
    [fixture.replace('version: 1','version: "1"'),/version/],
    [fixture.replace('version: 1','variables: {}\nversion: 1'),/variables/],
    [fixture+'  other: {steps: []}',/scenario/],
    [fixture.replace('scenario: books','scenario: missing'),/scenario/],
    [fixture.replaceAll('books','"${env.NAME}"'),/scenario/],
    [fixture.replace('  books:', '  books:\n    flowSnapshot: missing.yaml'),/flowSnapshot/],
    [fixture.replace('execution:', 'execution:\n  - {scenario: books}'),/execution/],
    [project([]),/steps/],
    [project([get],{executor:'browser'}),/executor/],
    [project([get],{duration:'30s'}),/duration/],
    [project([get],{concurrency:10001}),/concurrency/],
    [project([get],{concurrency:null}),/concurrency/],
    [project([get],{iterations:1.5}),/iterations/],
    [project([get],{iterations:Number.MAX_SAFE_INTEGER,concurrency:2}),/safe integer/],
  ])assert.throws(()=>apiNativePlan(yaml),error);
});

test('reject unsupported request settings even after valid requests and assertions',()=>{
  for(const [key,value] of [
    ['body','text'],['json',{}],['headers',{'Host':'example.org'}],['retry',{}],['follow-redirects',true],['followRedirects',null],
    ['method','TRACE'],['method',null],['status',99],['status',600],['status',200.5],
    ['status','200'],['status',undefined],['url','/${item}'],['url','https://example.org/${item}'],
    ['url','file:///etc/hosts'],['url','https://alice:private@example.org/'],['url','http://@site/'],
    ['url','https://example.org/?item=atlas&%74oken=private'],['url','https://:bad-port/'],
    ['url','https://example.org/#ignored'],['url','https://example.org/ bad'],
  ]){
    const step={request:{...get.request,[key]:value}};
    assert.throws(()=>apiNativePlan(project([get,check,step])),error=>
      error.message.includes(key==='follow-redirects'?'followRedirects':key)&&!error.message.includes('private'));
  }
});

test('reject unresolved, dynamic and ambiguous steps without resolving files, tools or secrets',()=>{
  assert.deepEqual(apiNativePlan(project([get,{...check,mode:'auto'}])),apiNativePlan(project([get,check])));
  assert.throws(()=>apiNativePlan(project([check,get])),/preceding request/);
  for(const [step,error] of [
    [{id:'step-1',...check},/duplicate/],[{id:'bad id',...get},/id/],
    [{use:'missing.yaml'},/use/],[{ai:'use missing',mode:'runtime'},/flow/],
    [{...check,save:'result'},/save/],[{...check,mode:'invalid'},/mode/],
    [{ai:'check'},/cannot be compiled for --executor/],[{ai:{...check.ai,tools:['store']}},/tools/],
    [{ai:{...check.ai,compiled:[]}},/compiled/],[{ai:{...check.ai,action:'read'}},/save/],
    [{ai:{...check.ai,instruction:'   '}},/instruction/],
    [{ai:{...check.ai,instruction:'a'.repeat(2001)}},/instruction/],
    [{ai:{...check.ai,instruction:'Check ${env.KEY}'}},/instruction/],
    [{ai:{...check.ai,instruction:'Check https://example.org/'}},/instruction/],
    [{ai:{...check.ai,instruction:'token=private'}},/instruction/],
  ])assert.throws(()=>apiNativePlan(project([get,step])),error);
});

const correlated=options=>({request:{...get.request,...options}});
const producer=correlated({extract:{order:'$.order.id'}});
const consume={orderId:'${order}'};

test('portable extract and query preserve object key case, reuse variables and chain requests',()=>{
  const yaml=fixture.replace('status: 200}',"status: 200, extract: {order: '$.order.id', skuId: '$.SKU._id2'}}")+`
      - request:
          url: 'http://127.0.0.1:8787/details?format=json'
          status: 200
          query: {orderId: '\${order}', sku: '\${skuId}'}
          extract: {lineId: '$.line.id'}
      - request:
          url: 'http://127.0.0.1:8787/line'
          status: 200
          query: {order: '\${order}', line: '\${lineId}'}
`;
  const plan=apiNativePlan(yaml);
  const journey=parseProject(yaml,'books.yaml').plans[0];
  assert.deepEqual(journey.steps[2].request.query,{orderId:'${order}',sku:'${skuId}'});
  assert.deepEqual(plan.steps.map(({extract,query})=>[extract,query]),[
    [{order:['order','id'],skuId:['SKU','_id2']},undefined],
    [{lineId:['line','id']},{orderId:'order',sku:'skuId'}],
    [undefined,{order:'order',line:'lineId'}],
  ]);
  assert.equal(plan.steps[0].assertions[0].id,'accepted');
  assert.equal(Object.hasOwn(plan.steps[0],'query'),false);
  assert.equal(Object.hasOwn(plan.steps[2],'extract'),false);
});

test('references require an earlier producer in the same iteration, with exact case and one definition',()=>{
  for(const steps of [
    [correlated({query:consume}),producer],
    [correlated({query:consume,extract:{order:'$.id'}})],
    [producer,correlated({query:{id:'${Order}'}})],
    [producer,producer],
    [producer,correlated({query:consume,extract:{order:'$.next'}})],
  ])assert.throws(()=>apiNativePlan(project(steps,{iterations:2})),/earlier|duplicate/);
  assert.throws(()=>apiNativePlan(project([correlated({query:consume})])),/earlier/);
});

test('reject cross-origin reuse, URL query collisions and partial substitutions',()=>{
  for(const other of ['https://127.0.0.1:8787/','http://127.0.0.1:8788/','http://localhost:8787/']){
    assert.throws(()=>apiNativePlan(project([producer,correlated({url:other,query:consume})])),/origin/);
  }
  for(const suffix of ['orderId=x','%6FrderId=x','ORDERID=x','orderId','item=duplicate']){
    const step=correlated({url:url+'&'+suffix,query:consume});
    assert.throws(()=>apiNativePlan(project([producer,step])),/query.*duplicate/);
  }
  for(const value of [null,false,3,{},[],'','order','${order.id}',' ${order}','${order}/','${order}${order}','${env.order}']){
    assert.throws(()=>apiNativePlan(project([producer,correlated({query:{id:value}})])),/query/);
  }
});

test('reject unsafe names, invalid selectors, ambiguous input and reserved journey variables',()=>{
  for(const field of ['extract','query']){
    for(const invalid of [{},null,[],true,'order']){
      assert.throws(()=>apiNativePlan(project([producer,correlated({[field]:invalid})])),new RegExp(field));
    }
  }
  for(const key of ['__proto__','prototype','constructor','toString','9id','a-b','é','apiKey','SessionId','authToken','passWord','email','cookie']){
    for(const options of [{extract:{[key]:'$.id'}},{extract:{next:'$.order.'+key}},{query:{[key]:'${order}'}}]){
      assert.throws(()=>apiNativePlan(project([producer,correlated(options)])),/extract|query/);
    }
  }
  for(const name of ['run','data','iteration','step','shared','loop','env','config','user','tunnel','scenario','flow']){
    assert.throws(()=>apiNativePlan(project([correlated({extract:{[name]:'$.id'}})])),/extract/);
  }
  for(const selector of [null,2,{header:'Location'},{jsonpath:'$.id'},'$','id','$.','$.a..b','$.id[00]','$.id[65536]','$.a[-1]','$.a[*]','$.a[1.2]','$.[0]','$[0]x','$[0].token','$[0].constructor','$'+'[1]'.repeat(17),'$.0','$.a.*',"$['id']",'${id}']){
    assert.throws(()=>apiNativePlan(project([correlated({extract:{order:selector}})])),/extract/);
  }
  for(const names of ["order: '$.a', order: '$.b'","true: '$.a', 'true': '$.b'"]){
    assert.throws(()=>apiNativePlan(fixture.replace('status: 200}', 'status: 200, extract: {'+names+'}}')),/DUPLICATE_KEY|mapping key/);
  }
});

test('correlation respects canonical default ports and rejects ambiguous origins and keys',()=>{
  const origin=correlated({url:'https://EXAMPLE.org:443/',extract:{order:'$.id'}});
  const read=(target,query=consume)=>correlated({url:target,query});
  const yaml=project([origin,read('https://example.org/details')]);
  assert.deepEqual(apiNativePlan(yaml).steps[1].query,{orderId:'order'});
  for(const target of ['https://%65xample.org/', 'https://example.org/?signature=private','https://example.org/?x=%ZZ']){
    assert.throws(()=>apiNativePlan(project([origin,read(target)])),/url/);
  }
  assert.throws(()=>apiNativePlan(project([origin,read('https://example.org/',{
    ...consume,ORDERID:consume.orderId,
  })])),/duplicate/);
  const name='a'.repeat(64);
  const path='$'+'.a'.repeat(16);
  const produce=(name,path)=>project([correlated({extract:{[name]:path}})]);
  assert.equal(apiNativePlan(produce(name,path)).steps[0].extract[name].length,16);
  assert.throws(()=>apiNativePlan(produce(name+'b',path)),/extract/);
  assert.throws(()=>apiNativePlan(produce(name,path+'.b')),/extract/);
});

test('native extract preserves the distinction between array positions and object fields',()=>{
  const yaml=project([correlated({extract:{item:'$.orders[0].id',sku:'$[1][65535].sku',first:'$[0]'}})]);
  assert.deepEqual(apiNativePlan(yaml).steps[0].extract,{item:['orders',0,'id'],sku:[1,65535,'sku'],first:[0]});
});

test('native and portable compilers merge params and JSONPath aliases in legacy-first order',async()=>{
  const yaml=(source,target)=>project([correlated(source),correlated(target)],{concurrency:2,iterations:3});
  const extract={order:'$.orders[0].id',skuId:'$.SKU.id'};
  const query={orderId:'${order}',sku:'${skuId}'};
  const canonical=yaml({extract},{query});
  const expected=apiNativePlan(canonical);
  for(const key of ['extract-jsonpath','extractJsonpath']){
    // Reverse the source field order to prove that aliases are merged by
    // the same rule as the HTTP journey executor, regardless of YAML order.
    const mixed=yaml(
      {extract:{skuId:extract.skuId},[key]:{order:extract.order}},
      {query:{sku:query.sku},params:{orderId:query.orderId}},
    );
    const legacy=yaml({[key]:extract},{params:query});
    for(const text of [legacy,mixed]){
      const plan=apiNativePlan(text);
      assert.deepEqual(plan,expected);
      assert.deepEqual(Object.keys(plan.steps[0].extract),['order','skuId']);
      assert.deepEqual(Object.keys(plan.steps[1].query),['orderId','sku']);
      for(const engine of ['k6','jmeter','locust','gatling']){
        assert.deepEqual(compileNativeApi(text,engine),compileNativeApi(canonical,engine));
        assert.deepEqual(await compilePortableApi(text,engine),await compilePortableApi(canonical,engine));
      }
    }
  }
});

test('legacy correlation aliases enforce public selectors, whole references and earlier same-origin producers',()=>{
  for(const key of ['extract-jsonpath','extractJsonpath']){
    const legacy=correlated({[key]:{order:'$.orders[0].id'}});
    for(const value of [null,{},[],true,'$.id',{order:{jsonpath:'$.id'}},{order:'$.orders[*].id'},
      {order:'$.orders[65536]'},{order:'$.token'},{env:'$.id'},{order:'$'+'.a'.repeat(17)}]){
      assert.throws(()=>apiNativePlan(project([correlated({[key]:value})])));
    }
    for(const params of [null,{},[],true,'order',{key:'${order}'},{id:1},{id:'${order}/detail'},
      {id:'${env.order}'},{id:'${Order}'},{id:'${missing}'}]){
      assert.throws(()=>apiNativePlan(project([legacy,correlated({params})])));
    }
    assert.throws(()=>apiNativePlan(project([correlated({[key]:{order:'$.id'},params:consume})])));
    assert.throws(()=>apiNativePlan(project([legacy,correlated({url:'https://example.org/',params:consume})])));
    assert.throws(()=>apiNativePlan(project([legacy,producer])));
    assert.throws(()=>apiNativePlan(project([producer,legacy])));
  }
});

test('all native and portable engines reject collisions across correlation spellings',async()=>{
  const order={order:'$.order.id'};
  for(const steps of [
    [correlated({extract:order,'extract-jsonpath':order})],
    [correlated({extract:order,extractJsonpath:{order:'$.other'}})],
    [correlated({'extract-jsonpath':order,extractJsonpath:{next:'$.id'}})],
    [producer,correlated({params:consume,query:consume})],
    [producer,correlated({params:consume,query:{ORDERID:'${order}'}})],
    [producer,correlated({params:consume,url:url+'&%6FrderId=duplicate'})],
  ]){
    const text=project(steps);
    for(const engine of ['k6','jmeter','locust','gatling']){
      assert.throws(()=>compileNativeApi(text,engine));
      await assert.rejects(compilePortableApi(text,engine));
    }
  }
});
