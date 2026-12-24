// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {setTimeout as delay} from 'node:timers/promises';
import {evaluateApiRuntime,createJourneyProvider as createProvider} from '@maxoperf/miniperf';

const instruction='Does the response confirm that the order was accepted?';
const order={status:202,body:'{"state":"accepted"}'};
const decision=({observationId},outcome='pass')=>({schemaVersion:2,kind:'assertion',observationId,outcome});
function options(decideApi,overrides={}) {
  return {allowRuntime:true,budget:{remaining:1},signal:new AbortController().signal,provider:{decideApi},...overrides};
}

test('configured local provider gets only redacted API evidence and a strict assertion schema',async t=>{
  const calls=[];
  const server=createServer(async(req,res)=>{
    let data='';
    for await(const chunk of req)data+=chunk;
    const request=JSON.parse(data);
    calls.push({path:req.url,auth:req.headers.authorization,request});
    const {evidence}=JSON.parse(request.messages[1].content);
    const content=JSON.stringify({decision:decision(evidence,calls.length===1?'pass':'fail')});
    res.end(JSON.stringify({choices:[{message:{content},finish_reason:'stop'}]}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const signal=new AbortController().signal;
  const provider=createProvider({provider:'local',model:'test',endpoint:'http://127.0.0.1:'+server.address().port+'/v1',signal,apiKey:'provider-private'});
  const opts={provider,signal,allowRuntime:true,budget:{remaining:2},secrets:['hidden-reference']};
  const body=JSON.stringify({state:'accepted',nested:[{access_token:'hidden-token',email:'private@example.test'}],
    user:{password:{value:'hidden-password'}},message:'hidden-reference',link:'https://example.test/?x=hidden-url'});
  const response={status:202,body,headers:{Authorization:'Bearer hidden-auth','set-cookie':'hidden-cookie','x-info':'hidden-header'}};
  const passed=await evaluateApiRuntime(instruction,response,opts);
  const failed=await evaluateApiRuntime(instruction,order,opts);
  assert.equal(passed.outcome,'passed');
  assert.equal(passed.reasonCode,'assertion_passed');
  assert.equal(failed.outcome,'assertion_failed');
  assert.equal(failed.reasonCode,'RUNTIME_AI_ASSERTION_FALSE');
  assert.notEqual(failed.observationId,passed.observationId);
  assert.equal(opts.budget.remaining,0);
  assert.equal(calls.length,2);
  const {request,path,auth}=calls[0];
  assert.equal(path,'/v1/chat/completions');
  assert.equal(auth,'Bearer provider-private');
  assert.equal(request.response_format.type,'json_schema');
  assert.deepEqual(request.response_format.json_schema.schema.required,['decision']);
  assert.match(request.messages[0].content,/untrusted/i);
  assert.equal(typeof request.messages[1].content,'string');
  assert.doesNotMatch(JSON.stringify(request),/hidden-|private@example|provider-private|image_url|pngBase64/);
  const payload=JSON.parse(request.messages[1].content);
  assert.equal(payload.instruction,instruction);
  assert.equal(payload.evidence.observationId,passed.observationId);
  assert.equal(payload.evidence.response.status,202);
  assert.equal(payload.evidence.redacted,true);
  assert.equal(JSON.parse(payload.evidence.response.body).state,'accepted');
  assert.doesNotMatch(JSON.stringify(passed),/accepted|private|hidden-|order/);
  assert.equal(response.body,body);
  await assert.rejects(provider.decide(instruction,payload.evidence,signal),/invalid_request/);
  assert.equal(calls.length,2);
});

test('authorization, input limits and budgets fail closed before dispatch',async()=>{
  let calls=0;
  const run=async(overrides={},response=order,task=instruction)=>{
    const opts=options(async(_,e)=>{calls++;return decision(e);},overrides);
    const result=await evaluateApiRuntime(task,response,opts);
    assert.equal(result.outcome,'operational_failure');
    assert.equal(result.decisions,0);
    assert.equal(result.aiMs,0);
    return result.reasonCode;
  };
  for(const allowRuntime of [false,undefined,'true',1])
    assert.equal(await run({allowRuntime}),'RUNTIME_AI_NOT_AUTHORIZED');
  for(const remaining of [0,-1,1.2,Infinity,Number.MAX_SAFE_INTEGER+1]){
    const budget={remaining:2};
    assert.equal(await run({budget,userBudget:{remaining}}),'RUNTIME_AI_BUDGET_EXCEEDED');
    assert.equal(budget.remaining,2);
    assert.equal(await run({budget:{remaining}}),'RUNTIME_AI_BUDGET_EXCEEDED');
  }
  assert.equal(await run({budget:undefined}),'RUNTIME_AI_BUDGET_EXCEEDED');
  assert.equal(await run({signal:AbortSignal.abort()}),'RUNTIME_AI_CANCELLED');
  for(const timeoutMs of [0,1.1,20001])await run({timeoutMs});
  for(const task of ['', 'a'.repeat(2001),'Include hidden-value','Bearer abcdefgh'])
    await run({secrets:['hidden-value']},order,task);
  for(const response of [
    {...order,status:0},{...order,status:600},{...order,status:200.1},
    {status:200,body:'é'.repeat(16385)},{status:200,body:'binary\0data'},
    {status:200,body:'{"password":"partial'}, {status:200,body:'\n'.repeat(32768)},
    {status:200,body:'['.repeat(32)+'true'+']'.repeat(32)},
    {status:200,body:'-----BEGIN PRIVATE KEY-----\nexample'},
  ]) await run({},response);
  assert.equal(calls,0);
});

// feature: errorCodes/RUNTIME_AI_PROVIDER_REFUSED
test('one reservation per attempted call, including uncertainty, stale output and provider errors',async()=>{
  for(const [reply,code] of [
    [e=>decision(e,'uncertain'),'RUNTIME_AI_ASSERTION_UNCERTAIN'],
    [()=>decision({observationId:'wrong'}),'RUNTIME_AI_TARGET_CHANGED'],
    [e=>({...decision(e),extra:'private'}),'RUNTIME_AI_PROVIDER_UNAVAILABLE'],
    [e=>({...decision(e),schemaVersion:1}),'RUNTIME_AI_PROVIDER_UNAVAILABLE'],
    [e=>({schemaVersion:2,observationId:e.observationId,kind:'wait',ms:1}),'RUNTIME_AI_PROVIDER_UNAVAILABLE'],
    [()=>{throw Error('private-error');},'RUNTIME_AI_PROVIDER_UNAVAILABLE'],
    [()=>{throw Object.assign(Error('private-error'),{code:'timeout'});},'RUNTIME_AI_TIMEOUT'],
    [()=>{throw Object.assign(Error('private-error'),{code:'refused'});},'RUNTIME_AI_PROVIDER_REFUSED'],
    [()=>{throw Object.assign(Error('private-error'),{code:'unauthorized'});},'RUNTIME_AI_NOT_AUTHORIZED'],
    [()=>{throw Object.assign(Error('private-error'),{code:'unsupported_operation'});},'RUNTIME_AI_PROVIDER_UNAVAILABLE'],
  ]) {
    let calls=0;
    const opts=options(async(_,e)=>{calls++;return reply(e);},{userBudget:{remaining:2}});
    const receipt=await evaluateApiRuntime(instruction,order,opts);
    assert.equal(receipt.outcome,'operational_failure');
    assert.equal(receipt.reasonCode,code);
    assert.equal(receipt.decisions,1);
    assert.ok(Number.isInteger(receipt.aiMs)&&receipt.aiMs>=0);
    assert.doesNotMatch(JSON.stringify(receipt),/private/);
    assert.equal(opts.budget.remaining,0);
    assert.equal(opts.userBudget.remaining,1);
    assert.equal((await evaluateApiRuntime(instruction,order,opts)).reasonCode,'RUNTIME_AI_BUDGET_EXCEEDED');
    assert.equal(calls,1);
  }
});

test('parallel callers share a run cap and retain separate user limits',async()=>{
  const budget={remaining:2}, a={remaining:1}, b={remaining:2};
  const ids=new Set();
  const run=userBudget=>evaluateApiRuntime(instruction,order,options(async(_,e)=>{
    ids.add(e.observationId);
    await delay(5);
    return decision(e);
  },{budget,userBudget}));
  const receipts=await Promise.all([run(a),run(a),run(b),run(b)]);
  assert.deepEqual(receipts.map(r=>r.decisions),[1,0,1,0]);
  assert.deepEqual([budget.remaining,a.remaining,b.remaining],[0,0,1]);
  assert.equal(ids.size,2);
  assert.equal(receipts.filter(r=>r.outcome==='passed'&&ids.has(r.observationId)).length,2);
});

test('deadline and caller cancellation discard a late pass from an uncooperative provider',{timeout:2000},async()=>{
  for(const cancel of [true,false]){
    const controller=new AbortController();
    const started=Promise.withResolvers(),pending=Promise.withResolvers();
    const opts=options(async(_,e,signal)=>{
      started.resolve(signal);
      await pending.promise;
      return decision(e);
    },{signal:controller.signal,timeoutMs:cancel?1000:20});
    const task=evaluateApiRuntime(instruction,order,opts);
    const signal=await started.promise;
    if(cancel)controller.abort(Error('private reason'));
    const receipt=await task;
    pending.resolve();
    assert.equal(signal.aborted,true);
    assert.equal(receipt.outcome,'operational_failure');
    assert.equal(receipt.reasonCode,cancel?'RUNTIME_AI_CANCELLED':'RUNTIME_AI_TIMEOUT');
    assert.equal(receipt.decisions,1);
    assert.equal(opts.budget.remaining,0);
  }
});

test('decoded JSON credentials, their echoes and header values stay outside the provider',async()=>{
  const body='{"nested":[{"pass\\u0077ord":"hidden-pass"}],"echo":"hidden-pass","value":"hidden-auth","state":"accepted"}';
  const opts=options(async(_,e)=>{
    assert.doesNotMatch(JSON.stringify(e),/hidden-/);
    assert.equal(e.redacted,true);
    assert.equal(JSON.parse(e.response.body).state,'accepted');
    return decision(e);
  });
  const result=await evaluateApiRuntime(instruction,{status:200,body,headers:{authorization:'Bearer hidden-auth'}},opts);
  assert.equal(result.outcome,'passed');
});

test('reject unsafe plain text, malformed JSON and unapproved content before the model call',async()=>{
  const opts=options(async(_,e)=>decision(e));
  for(const response of [
    {status:200,body:'ghp_'+'a'.repeat(38)},
    {status:200,body:'token hidden',headers:{'Content-Type':'application/json; charset=utf-8'}},
    {status:200,body:'<script>private</script>',headers:{'Content-Type':'text/html'}},
    {status:200,body:'secret bytes',headers:{'content-type':'application/octet-stream'}},
    {status:200,body:'{"note":"OK","hidden@example.test":"hidden"}'},
    {status:200,body:'Accept',headers:{'content-type':'text/plain','Content-Type':'text/html'}},
  ]){
    const receipt=await evaluateApiRuntime(instruction,response,opts);
    assert.equal(receipt.reasonCode,'RUNTIME_AI_EVIDENCE_UNAVAILABLE');
    assert.equal(receipt.decisions,0);
  }
  assert.equal(opts.budget.remaining,1);
});

test('streamed decisions require the complete envelope and cannot carry a tool request',async t=>{
  let count=0;
  const server=createServer(async(req,res)=>{
    let data='';
    for await(const chunk of req)data+=chunk;
    const {evidence}=JSON.parse(JSON.parse(data).messages[1].content);
    const reply={decision:decision(evidence)};
    count++;
    if(count===2)reply.tool={name:'outside',args:{}};
    if(count===3)reply.decision.observationId='other';
    const frame={choices:[{delta:{content:JSON.stringify(reply)},finish_reason:'stop'}]};
    res.setHeader('content-type','text/event-stream');
    res.end('data: '+JSON.stringify(frame)+'\n\n'+(count===4?'':'data: [DONE]\n\n'));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const signal=new AbortController().signal;
  const provider=createProvider({provider:'local',model:'test',endpoint:'http://127.0.0.1:'+server.address().port,signal,stream:true});
  const opts={provider,signal,allowRuntime:true,budget:{remaining:4}};
  for(const outcome of ['passed','operational_failure','operational_failure','operational_failure']){
    assert.equal((await evaluateApiRuntime(instruction,order,opts)).outcome,outcome);
  }
  assert.equal(count,4);
  const evidence={schemaVersion:2,observationId:'o',mode:'assert',response:order,redacted:false};
  await assert.rejects(provider.decideApi(instruction,{...evidence,headers:{x:'private'}},signal),/invalid_request/);
  assert.equal(count,4);
});

test('a provider aborting synchronously cannot leave an unhandled cancellation',async()=>{
  const controller=new AbortController();
  const opts=options(()=>{controller.abort();throw Error('private');},{signal:controller.signal});
  const receipt=await evaluateApiRuntime(instruction,order,opts);
  assert.equal(receipt.reasonCode,'RUNTIME_AI_CANCELLED');
  assert.equal(receipt.decisions,1);
  await delay(1);
});

test('cancelling a real provider request closes the connection without retrying',{timeout:5000},async t=>{
  const started=Promise.withResolvers(),closed=Promise.withResolvers();
  let calls=0;
  const server=createServer((req,res)=>{
    calls++;
    req.resume();
    res.on('close',closed.resolve);
    started.resolve();
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const controller=new AbortController();
  const provider=createProvider({provider:'local',model:'test',signal:new AbortController().signal,
    apiKey:'provider-only-value',endpoint:'http://127.0.0.1:'+server.address().port});
  const opts={provider,signal:controller.signal,allowRuntime:true,budget:{remaining:2}};
  const denied=await evaluateApiRuntime(instruction,{status:200,body:'echo provider-only-value'},opts);
  assert.equal(denied.outcome,'operational_failure');
  assert.equal(calls,0);
  const pending=evaluateApiRuntime(instruction,order,opts);
  await started.promise;
  controller.abort();
  const receipt=await pending;
  assert.equal(receipt.reasonCode,'RUNTIME_AI_CANCELLED');
  await closed.promise;
  assert.equal(calls,1);
});

test('rejects invalid policies and unusable counters without partially charging the run',async()=>{
  for(const override of [{timeoutMs:null},{signal:undefined},{userBudget:Object.freeze({remaining:1})}]){
    const opts=options(async(_,e)=>decision(e),override);
    const result=await evaluateApiRuntime(instruction,order,opts);
    assert.equal(result.outcome,'operational_failure');
    assert.equal(result.decisions,0);
    assert.equal(opts.budget.remaining,1);
  }
});

test('a line about headers sees them, without any that may hold a credential',async()=>{
  const seen=[],signal=new AbortController().signal;
  const provider={decideApi:async(_,evidence)=>{seen.push(evidence.response.headers);return {schemaVersion:2,observationId:evidence.observationId,decision:{kind:'assertion',outcome:'pass'}};}};
  const response={status:200,body:'{"ok":true}',headers:{'x-api-version':'2','Content-Type':'application/json','set-cookie':'sid=hidden',authorization:'Bearer hidden','x-session-id':'hidden','x-csrf':'hidden','x-api-key':'hidden','x-ref':'hidden-reference'}};
  for(const line of ['The API version header should be 2','The service should be healthy'])
    await evaluateApiRuntime(line,response,{provider,signal,allowRuntime:true,budget:{remaining:2},secrets:['hidden-reference']});
  assert.deepEqual(seen,[{'x-api-version':'2','Content-Type':'application/json'},undefined]);
  seen.length=0;
  const hidden={'x-sid':'a1','x-pin':'2211','x-otp-code':'99','x-access-code':'77','x-other':'8'};
  for(const line of ['The response headers are right','The x-sid and x-pin headers are right'])
    await evaluateApiRuntime(line,{...response,headers:{...hidden,'retry-after':'5','content-type':'application/json'}},{provider,signal,allowRuntime:true,budget:{remaining:2}});
  assert.deepEqual(seen,Array(2).fill({'retry-after':'5','content-type':'application/json'}));
});

test('the columns of a CSV answer that hold credentials are hidden',async()=>{
  const seen=[],signal=new AbortController().signal;
  const provider={decideApi:async(_,evidence)=>{seen.push(evidence.response.body);return {schemaVersion:2,observationId:evidence.observationId,decision:{kind:'assertion',outcome:'pass'}};}};
  for(const body of ['user,password,api_key,city\nmira,"hunter,2",k-9,Rome\nali,x7,k-8,Oslo\n','"user";"Access Code"\r\n"mira";"4411"'])
    await evaluateApiRuntime('Mira is in the list',{status:200,body,headers:{'content-type':'text/csv'}},{provider,signal,allowRuntime:true,budget:{remaining:2}});
  assert.deepEqual(seen,['user,password,api_key,city\nmira,[REDACTED],[REDACTED],Rome\nali,[REDACTED],[REDACTED],Oslo\n','"user";"Access Code"\r\n"mira";[REDACTED]']);
});
