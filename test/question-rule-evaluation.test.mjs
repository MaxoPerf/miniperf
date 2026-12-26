// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {anyPredicateSchema,choosable,describeTest,evaluatePredicate,pagePredicateSchema,predicateSchema,ruleHolds,ruleNamed,validatePredicate} from '../dist/journey/predicate.js';
import {buildEvidence,markedSample,replyOf} from '../dist/journey/question-evidence.js';
import {controlTree,replyStep} from '../dist/journey/control.js';
import {parseProject} from '../dist/journey/project.js';

const v3=(protocol,...tests)=>({version:3,domain:'http',protocol,cases:tests.map(test=>({test,value:true}))});
const ws=(messages,closeCode=1000)=>({kind:'websocket',messages,closeCode});
const rpc=(messages,status=0,trailers)=>({kind:'grpc',messages,status,...trailers&&{trailers}});
const read=(rule,reply,extra={})=>evaluatePredicate(rule,{domain:'http',observationId:'a',fresh:true,complete:true,redacted:false,reply,...extra},'a');
const ask=(on={})=>({domain:'http',protocol:'websocket',question:'Is the order confirmed?',guidance:[],mode:'auto',signal:AbortSignal.timeout(5000),...on});
const entry=(protocol,status,body)=>({path:'steps[0]',protocol,request:{url:'x'},response:{status,body}});

// feature: stepActions/if
test('a version 3 rule reads the messages, the close code, the status and the trailers of a reply',()=>{
  const reply=ws(['{"order":"7","state":"confirmed"}','{"state":"closed"}']);
  assert.equal(read(v3('websocket',{kind:'json',path:'$.state',equals:'confirmed'}),reply),true);
  assert.equal(read(v3('websocket',{kind:'json',path:'$.state',equals:'confirmed',message:1}),reply),false);
  assert.equal(read(v3('websocket',{kind:'json',path:'$.state',equals:'closed',message:1}),reply),true);
  assert.equal(read(v3('websocket',{kind:'text',contains:'"order":"7"'}),reply),true);
  assert.equal(read(v3('websocket',{kind:'closeCode',equals:1000}),reply),true);
  assert.equal(read(v3('websocket',{kind:'closeCode',equals:1008}),reply),false);
  assert.equal(read(v3('grpc',{kind:'grpcStatus',equals:0}),rpc(['{"state":"confirmed"}'])),true);
  assert.equal(read(v3('grpc',{kind:'grpcStatus',equals:5}),rpc(['{}'],5)),true);
  assert.equal(read(v3('grpc',{kind:'trailer',name:'X-Trace',equals:'abc'}),rpc(['{}'],0,{'x-trace':'abc'})),true);
  // Labels: exactly one case holds.
  const labelled={...v3('websocket'),cases:[{test:{kind:'text',contains:'confirmed'},value:'yes'},{test:{kind:'text',contains:'pending'},value:'no'}]};
  assert.equal(read(labelled,ws(['pending'])),'no');
  assert.throws(()=>read(labelled,ws(['neither'])),/Incomplete|Ambiguous/);
});

// feature: stepActions/if
test('a version 3 rule never reads the wrong kind of reply and never answers from nothing',()=>{
  assert.throws(()=>read(v3('websocket',{kind:'closeCode',equals:1000}),rpc(['{}'])),/unavailable/);
  assert.throws(()=>read(v3('websocket',{kind:'closeCode',equals:1000}),undefined),/unavailable/);
  assert.throws(()=>read(v3('grpc',{kind:'trailer',name:'x',equals:'y'}),rpc(['{}'])),/Missing trailers/);
  assert.throws(()=>read(v3('websocket',{kind:'json',path:'$.a',equals:1,message:5}),ws(['{}'])),/Missing message/);
  assert.throws(()=>evaluatePredicate(v3('websocket',{kind:'text',contains:'a'}),{domain:'http',observationId:'a',fresh:true,complete:false,redacted:false,reply:ws(['b'])},'a'),/unavailable/);
});

// feature: stepActions/if
test('a version 3 rule must fit the kind of step before the question',()=>{
  const json={kind:'json',path:'$.state',equals:'confirmed'};
  assert.equal(validatePredicate(v3('websocket',json),ask()).version,3);
  assert.throws(()=>validatePredicate(v3('grpc',json),ask()),/binding/);
  assert.throws(()=>validatePredicate(v3('websocket',json),ask({protocol:undefined})),/binding/);
  assert.throws(()=>validatePredicate(v3('grpc',{kind:'closeCode',equals:1000}),ask({protocol:'grpc'})),/domain/);
  assert.throws(()=>validatePredicate(v3('websocket',{kind:'grpcStatus',equals:0}),ask()),/domain/);
  assert.throws(()=>anyPredicateSchema.parse({...v3('websocket',json),domain:'browser'}));
  assert.throws(()=>anyPredicateSchema.parse(v3('websocket',{kind:'grpcStatus',equals:17})));
  assert.throws(()=>anyPredicateSchema.parse({...v3('websocket',json),extra:1}));
  assert.match(describeTest(v3('websocket',{kind:'closeCode',equals:1000}).cases[0].test),/close code/);
});

// feature: stepActions/if
test('an older reader refuses a version 3 rule by its version and never reads it as another rule',()=>{
  const olderReader=rule=>predicateSchema.safeParse(rule).success||pagePredicateSchema.safeParse(rule).success;
  assert.equal(olderReader(v3('websocket',{kind:'text',contains:'confirmed'})),false);
  // Not even as a version 1 rule with the same tests.
  assert.equal(olderReader({...v3('websocket',{kind:'text',contains:'confirmed'}),version:1}),false);
  assert.equal(anyPredicateSchema.safeParse(v3('websocket',{kind:'text',contains:'confirmed'})).success,true);
});

// feature: stepActions/if
test('the AI may keep a page or protocol rule over a live answer only with the tape',()=>{
  const evidence=buildEvidence('q',[entry('websocket',1000,'["x"]')],[]);
  const v1={version:1,domain:'http',cases:[{test:{kind:'status',equals:200},value:true}]};
  const v2={version:2,domain:'browser',cases:[{test:{kind:'text',contains:'Paid'},value:true}]};
  const three=v3('websocket',{kind:'text',contains:'x'});
  assert.equal(choosable(v1,ask({protocol:undefined})),true);
  assert.equal(choosable(v2,ask({domain:'browser',protocol:undefined})),false);
  assert.equal(choosable(v2,ask({domain:'browser',protocol:undefined,evidence})),true);
  assert.equal(choosable(v2,ask({domain:'http',protocol:undefined,evidence})),false);
  assert.equal(choosable(three,ask()),false);
  assert.equal(choosable(three,ask({evidence})),true);
  assert.equal(choosable(v1,ask({evidence})),false);
});

// feature: stepActions/if
test('the check on the marked entry and the run-time evaluator are one code path',()=>{
  const messages=JSON.stringify([{state:'confirmed'},{state:'done'}]);
  const evidence=buildEvidence('Is the order confirmed?',[entry('websocket',1000,messages)],[]);
  const sample=markedSample(evidence);
  assert.deepEqual(sample.reply,replyOf('websocket',1000,messages));
  const request=ask({evidence,question:'Is the order state confirmed?'});
  for(const [rule,answer] of [
    [v3('websocket',{kind:'json',path:'$.state',equals:'confirmed'}),true],
    [v3('websocket',{kind:'json',path:'$.state',equals:'done',message:1}),true],
    [v3('websocket',{kind:'json',path:'$.state',equals:'pending'}),false],
    [v3('websocket',{kind:'closeCode',equals:1000}),true],
  ]){
    // The rule answers on the marked entry as it does on the reply of a run, and a claim that differs from it is not kept.
    assert.equal(read(rule,sample.reply),answer,JSON.stringify(rule.cases));
    assert.equal(ruleHolds(rule,request,answer),true,JSON.stringify(rule.cases));
    assert.equal(ruleHolds(rule,request,!answer),false);
  }
  // A sentence of a message or a trailer is written anew every time: only the user can say that it stays.
  const sentence=v3('websocket',{kind:'text',contains:'one two three four five'});
  assert.equal(ruleHolds(sentence,ask({sample:{body:'x',reply:ws(['one two three four five'])}}),true),false);
  assert.equal(ruleNamed(v3('websocket',{kind:'closeCode',equals:1000}),ask({question:'Did it close with 1000?'})),true);
  assert.equal(ruleNamed(v3('websocket',{kind:'closeCode',equals:1000}),ask({question:'Did it close well?'})),false);
});

// feature: stepActions/if
test('a page rule of version 2 is kept only when it holds on the page of the marked entry',()=>{
  const page={url:'http://x/orders/7',title:'Order 7',text:'Paid',elements:[{role:'link',name:'Receipt'}]};
  const evidence=buildEvidence('Is it paid?',[{path:'steps[0]',protocol:'browser',request:{url:page.url},page:{after:page}}],[]);
  const request={domain:'browser',question:'Is the page of order 7 paid?',guidance:[],mode:'auto',signal:AbortSignal.timeout(5000),evidence};
  const rule=test=>({version:2,domain:'browser',cases:[{test,value:true}]});
  assert.equal(ruleHolds(rule({kind:'page',field:'url',op:'contains',text:'/orders/7'}),{...request,question:'Does the URL contain "/orders/7"?'},true),true);
  assert.equal(ruleHolds(rule({kind:'page',field:'url',op:'contains',text:'/orders/8'}),request,true),false);
  assert.equal(ruleHolds(rule({kind:'element',role:'link',name:'Receipt',is:'visible'}),{...request,question:'Is there a Receipt link?'},true),true);
  // Needs more than the tape holds (hidden elements, states, counts): the rule is not kept.
  assert.equal(ruleHolds(rule({kind:'element',role:'link',name:'Receipt',is:'present'}),{...request,question:'Is there a Receipt link?'},true),false);
  assert.equal(ruleHolds(rule({kind:'count',role:'link',op:'>',n:0}),request,true),false);
});

const request=url=>({request:{url}});
const decide={id:'choice',if:{ai:'Is it confirmed?',mode:'auto'},then:[]};
const tree=(steps,executor='journey',replies=true)=>controlTree(steps,executor,undefined,undefined,undefined,replies);

// feature: stepActions/if
test('the step before a question says which rules it can have, whatever the visit saw',()=>{
  const steps=[request('http://x/'),{websocket:{url:'ws://x'}},decide,{grpc:{url:'grpc://x'}},{decide:'?'},decide,{call:'shop.order'},decide,{click:{css:'a'}},decide,decide];
  assert.deepEqual([2,5,7,9,10].map(at=>replyStep(steps,at)),['websocket','grpc','call',undefined,undefined]);
  assert.equal(replyStep(steps,1),'request');
  assert.equal(replyStep(steps,0),undefined);
});

// feature: stepActions/if
test('a question in a journey is accepted after a request, WebSocket, gRPC or plugin step and in a browser journey after a page step',()=>{
  for(const step of [request('http://x/'),{websocket:{url:'ws://x'}},{grpc:{url:'grpc://x',proto:'a.proto',method:'a.B/C'}},{call:'shop.order'}])
    assert.equal(tree([step,decide]).length,1,JSON.stringify(step));
  assert.equal(tree([{go:'http://x/'},decide]).length,1);
  // The same step list was refused before, and still is for a caller that does not run the engine.
  assert.throws(()=>tree([request('http://x/'),decide],'journey',false),/select the http or browser executor/);
  assert.equal(tree([{websocket:{url:'ws://x'}},decide],'http').length,1);
  assert.throws(()=>tree([{websocket:{url:'ws://x'}},decide],'http',false),/preceding request/);
});

// feature: stepActions/if
test('a question after a step without a reply is refused with the step named',()=>{
  const steps=[request('http://x/'),{resetVariables:['a']},decide];
  assert.throws(()=>tree(steps,'http'),/steps\[2\]: HTTP decisions need a preceding request, WebSocket, gRPC or plugin step/);
  assert.throws(()=>tree([{websocket:{url:'ws://x'}},{if:true,then:[decide]}],'http'),/steps\[1\]\.then\[0\]: HTTP decisions need a preceding/);
});

// feature: stepActions/if
test('a mixed plan follows the same rule in both of its pools',()=>{
  const text=`version: 1
scenarios:
  buy:
    load: {protocolVus: 1, browserVus: 1}
    steps:
      - websocket: {url: ws://127.0.0.1:1/x, receive: 1}
      - {id: choice, if: {ai: 'Is it confirmed?', mode: auto}, then: []}
`;
  const {plans}=parseProject(text,'buy.yml');
  assert.deepEqual(plans.map(plan=>[plan.executor,plan.mixed,plan.controls?.length]),[['http','protocol',1],['journey','browser',1]]);
});
