import test from 'node:test';
import assert from 'node:assert/strict';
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
    ['body','text'],['json',{}],['headers',{}],['retry',{}],['follow-redirects',true],['followRedirects',null],
    ['method','PATCH'],['method',null],['status',99],['status',600],['status',200.5],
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

test('reject non-runtime, dynamic and ambiguous steps without resolving files, tools or secrets',()=>{
  assert.throws(()=>apiNativePlan(project([check,get])),/preceding request/);
  for(const [step,error] of [
    [{id:'step-1',...check},/duplicate/],[{id:'bad id',...get},/id/],
    [{use:'missing.yaml'},/use/],[{ai:'use missing',mode:'runtime'},/flow/],
    [{...check,save:'result'},/save/],[{...check,mode:'auto'},/mode/],
    [{ai:'check'},/runtime/],[{ai:{...check.ai,tools:['store']}},/tools/],
    [{ai:{...check.ai,compiled:[]}},/compiled/],[{ai:{...check.ai,action:'read'}},/assert/],
    [{ai:{...check.ai,instruction:'   '}},/instruction/],
    [{ai:{...check.ai,instruction:'a'.repeat(2001)}},/instruction/],
    [{ai:{...check.ai,instruction:'Check ${env.KEY}'}},/instruction/],
    [{ai:{...check.ai,instruction:'Check https://example.org/'}},/instruction/],
    [{ai:{...check.ai,instruction:'token=private'}},/instruction/],
  ])assert.throws(()=>apiNativePlan(project([get,step])),error);
});
