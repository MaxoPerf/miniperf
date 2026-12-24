// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import Ajv from 'ajv';
import {createJourneyProvider,runJourney} from '@maxoperf/miniperf';
import {controlDecision} from '../dist/journey/runtime.js';
import {evaluateApiControl} from '../dist/journey/api-runtime.js';

const uncertain='RUNTIME_AI_DECISION_UNCERTAIN';
async function fixture(t,answer,envelope=choice=>({choices:[choice]})){
  const paths=[],calls=[],receipts=[];
  const server=createServer(async(req,res)=>{
    if(req.url!=='/v1/chat/completions'){
      if(req.url!=='/favicon.ico')paths.push(req.url);
      const body=answer.value===false?'Order not ready':answer.value==='uncertain'?'Status: uncertain':'Order 17';
      res.writeHead(200,{'Content-Type':'text/plain'}).end(body);
      return;
    }
    let body='';
    for await(const chunk of req)body+=chunk;
    const {messages,response_format}=JSON.parse(body);
    const input=messages[1].content;
    const {evidence}=JSON.parse(typeof input==='string'?input:input[0].text);
    const reply={decision:{schemaVersion:3,observationId:evidence.observationId,...answer}};
    calls.push({prompt:messages[0].content,schema:response_format.json_schema.schema,reply});
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(envelope({message:{role:'assistant',content:JSON.stringify(reply)},finish_reason:'stop'})));
  }).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin='http://127.0.0.1:'+server.address().port;
  const provider=createJourneyProvider({provider:'local',model:'test',signal:t.signal,endpoint:origin+'/v1'});
  async function run(executor,driver,choice){
    const root=await mkdtemp(join(tmpdir(),'control-uncertain-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const file=join(root,'shop.yaml');
    const visit=id=>executor==='http'?{id,request:{url:origin+'/'+id,status:200}}:{go:origin+'/'+id};
    const gate=choice?{switch:{ai:'Which status?'},cases:{ready:[visit('ship')],uncertain:[visit('hold')]}}:
      {if:{ai:'Is it ready?'},then:[visit('ship')],else:[visit('hold')]};
    const steps=[visit('order'),gate];
    await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop',executor,driver}],scenarios:{shop:{steps}}}));
    return runJourney(file,{directory:join(root,'out'),signal:t.signal,runtimeProvider:provider,
      allowGenerated:true,onRuntimeReceipt:r=>receipts.push(r)});
  }
  return {run,provider,paths,calls,receipts};
}

// feature: errorCodes/RUNTIME_AI_DECISION_UNCERTAIN
// Bug: The model had to pick a branch even when the evidence could not answer the question.
// Fix: Only a decision can authorize a branch. An abstention fails the observation and its visit.
for(const [executor,driver,choice] of [
  ['http',undefined,false],['http',undefined,true],
  ['browser',undefined,false],['browser','playwright',false],['http','k6',false],
])test('Insufficient evidence fails the decision and skips all branches'+' in '+(driver??executor)+(choice?' switch':' if'),{
  timeout:30000,skip:driver==='k6'&&!process.env.MINIPERF_K6_PATH||executor==='browser'&&!process.env.MINIPERF_TEST_CHROME
},async t=>{
  const {run,paths,calls,receipts}=await fixture(t,{kind:'uncertain'});
  await assert.rejects(run(executor,driver,choice));
  assert.deepEqual(paths,['/order']);
  assert.equal(calls.length,1);
  assert.deepEqual(receipts.map(r=>[r.event,r.outcome,r.reasonCode,r.decisions]),[
    ['decision','operational_failure',uncertain,1],['terminal','operational_failure',uncertain,0]
  ]);
  assert.ok(receipts[0].visitId);
  assert.equal(receipts[1].visitId,receipts[0].visitId);
  assert.deepEqual(receipts[1].skippedSlots,choice?['cases.ready','cases.uncertain']:['then','else']);
  const {prompt,schema,reply}=calls[0];
  for(const row of receipts){
    assert.equal(row.observationId,reply.decision.observationId);
    assert.equal(row.value,undefined);
    assert.equal(row.actionMs,0);
  }
  assert.match(prompt,/insufficient/i);
  assert.match(prompt,/"kind":"uncertain"/);
  const validate=new Ajv({allowUnionTypes:true}).compile(schema);
  assert.equal(validate(reply),true);
  assert.equal(validate({decision:{...reply.decision,value:false}}),false);
  assert.equal(controlDecision.safeParse(reply.decision).success,false);
});

for(const value of [false,'uncertain'])test('a supported decision can still select '+value,{timeout:10000},async t=>{
  const {run,paths,calls,receipts}=await fixture(t,{kind:'decision',value});
  await run('http',undefined,typeof value==='string');
  assert.deepEqual(paths,['/order','/hold']);
  assert.equal(calls.length,1);
  assert.equal(new Ajv({allowUnionTypes:true}).validate(calls[0].schema,calls[0].reply),true);
  assert.equal(receipts[0].value,value);
  assert.equal(receipts[1].outcome,'passed');
});

test('stale or malformed abstentions are invalid responses',{timeout:10000},async t=>{
  for(const extra of [{observationId:'stale'},{value:false},{tool:'call'},{schemaVersion:2},{kind:'decision',value:'uncertain'}]){
    const {provider}=await fixture(t,{kind:'uncertain',...extra});
    const result=await evaluateApiControl('Ready?',{status:200,body:'Order 17'},
      {provider,signal:t.signal,allowRuntime:true,budget:{remaining:1}});
    assert.equal(result.reasonCode,'RUNTIME_AI_DECISION_INVALID');
    assert.equal(result.value,undefined);
  }
});

test('native page and HTTP evidence keep provider refusal, denial and malformed answers distinct',async t=>{
  const {evaluatePageControl}=await import('../dist/journey/browser-control-evidence.js');
  const {PNG}=await import('pngjs');
  const pngBase64=PNG.sync.write(new PNG({width:2,height:2})).toString('base64');
  const evidence={schemaVersion:2,observationId:'obs',mode:'decide',viewport:{width:2,height:2},elements:[],pngBase64};
  for(const [code,reason] of [['invalid_response','DECISION_INVALID'],['refused','PROVIDER_REFUSED'],
      ['unauthorized','NOT_AUTHORIZED'],['timeout','TIMEOUT'],['cancelled','CANCELLED'],['unknown','PROVIDER_UNAVAILABLE']]){
    const decideControl=async()=>{throw Object.assign(Error('private'),{code});};
    const options={signal:t.signal,budget:{remaining:2},secrets:[],timeoutMs:1000};
    const page=await evaluatePageControl({question:'Ready?'},evidence,'obs',decideControl,options);
    const http=await evaluateApiControl('Ready?',{status:200,body:'Order 17'},
      {...options,allowRuntime:true,provider:{decideControl}});
    assert.equal(http.reasonCode,'RUNTIME_AI_'+reason);
    assert.equal(page.reasonCode,http.reasonCode);
    assert.equal(page.value,undefined);
    assert.equal(options.budget.remaining,0);
  }
});

for(const [name,envelope] of [
  ['provider error',choice=>({error:{message:'unavailable'},choices:[choice]})],
  ['multiple choices',choice=>({choices:[choice,choice]})],
  ['incomplete choice',choice=>({choices:[{...choice,finish_reason:null}]})],
  ['missing stop',choice=>({choices:[{message:choice.message}]})],
  ['wrong index',choice=>({choices:[{...choice,index:1}]})],
  ['wrong role',choice=>({choices:[{...choice,message:{...choice.message,role:'user'}}]})],
])test('buffered '+name+' prevents both conditional arms',async t=>{
  const {run,paths,receipts}=await fixture(t,{kind:'decision',value:true},envelope);
  await assert.rejects(run('http',undefined,false));
  assert.deepEqual(paths,['/order']);
  assert.equal(receipts[0].reasonCode,'RUNTIME_AI_DECISION_INVALID');
});
