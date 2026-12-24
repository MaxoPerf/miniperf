// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {resolve} from 'node:path';
import {promisify} from 'node:util';

const revision='1'.repeat(64), frozen='2'.repeat(64), key='compile_001';
const token='only-in-the-header', env='MP_TEST_CLOUD_COMPILE_TOKEN';
const selection={revision,testId:'tst-0123456789',output:'pinned',maxCalls:2,key};
const ready={state:'ready',name:selection.output,revision:frozen};
const base='/v1/projects/prj-0123456789/miniperf/';

async function fixture(t){
  const calls=[];
  const server=createServer(async(req,res)=>{
    let bytes='';
    for await(const chunk of req) bytes+=chunk;
    calls.push({path:req.url,headers:req.headers,method:req.method,body:bytes?JSON.parse(bytes):undefined});
    if(state.drop)return res.destroy();
    res.writeHead(state.status,{'content-type':'application/json'}).end(JSON.stringify(state.response));
  });
  const state={calls,status:200,drop:false,response:ready};
  t.after(()=>{server.closeAllConnections();server.close();});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const scope={origin:'http://127.0.0.1:'+server.address().port,account:'account-1',project:'prj-0123456789',name:'draft','token-env':env};
  const options={...scope,revision,test:selection.testId,output:selection.output,'max-calls':'2',key};
  const invoke=(action,extra=[],change={},credential=token)=>promisify(execFile)(process.execPath,[
    resolve('dist/cli.js'),'cloud',action,...Object.entries({...options,...change}).flatMap(
      ([name,value])=>value===undefined?[]:['--'+name,value]),...extra
  ],{env:{...process.env,[env]:credential},timeout:15000});
  return {state,scope,invoke};
}

test('cloud compile previews without a credential and requires explicit generation approval',async t=>{
  const {state,scope,invoke}=await fixture(t);
  const {stdout}=await invoke('compile',['--json'],{},'');
  assert.deepEqual(JSON.parse(stdout),{
    schemaVersion:'1.0.0',action:'compile',destination:{origin:scope.origin,account:scope.account,project:scope.project,name:scope.name},
    sourceRevision:revision,testId:selection.testId,output:'pinned',key,maxCalls:2,startsTest:false,apply:false,state:'preview'
  });
  const human=await invoke('compile',[],{'max-calls':'0'});
  assert.match(human.stdout,/--apply --authorize-generation/);
  assert.match(human.stdout,/draft/);
  assert.match(human.stdout,/pinned/);
  assert.doesNotMatch(human.stdout,/only-in-the-header/);
  assert.deepEqual(state.calls,[]);
});

test('cloud compile creates a separate copy and checks its receipt using the original key',async t=>{
  const {state,invoke}=await fixture(t);
  const applied=await invoke('compile',['--apply','--authorize-generation','--json']);
  const receipt=JSON.parse(applied.stdout);
  assert.equal(receipt.apply,true);
  assert.equal(receipt.startsTest,false);
  assert.equal(receipt.state,'ready');
  assert.equal(receipt.sourceRevision,revision);
  assert.equal(receipt.revision,frozen);
  assert.equal(receipt.name,selection.output);
  assert.doesNotMatch(applied.stdout+applied.stderr,/only-in-the-header/);
  const status=JSON.parse((await invoke('compile-status',['--json'])).stdout);
  assert.deepEqual(status,{...receipt,apply:false,action:'compile-status'});
  assert.deepEqual(state.calls.map(c=>c.path),[base+'compilations',base+'compilation-receipts']);
  const body={name:'draft',revision,testId:selection.testId,output:'pinned',maxCalls:2};
  for(const [index,call] of state.calls.entries()){
    assert.equal(call.method,'POST');
    assert.equal(call.headers.authorization,'Bearer '+token);
    assert.equal(call.headers['x-account-id'],'account-1');
    assert.equal(call.headers['idempotency-key'],key);
    assert.deepEqual(call.body,index===0?{...body,authorizeGeneration:true}:body);
  }
});

// integration feature: cliFlags/max-calls
test('cloud compilation rejects invalid scope, approval, selection and unrelated flags without requests',async t=>{
  const {scope,state}=await fixture(t);
  const {cloudCommand}=await import('../dist/journey/cloud.js');
  const prev=process.env[env];
  process.env[env]=token;
  t.after(()=>{if(prev===undefined)delete process.env[env];else process.env[env]=prev;});
  const flags=Object.entries(scope).flatMap(([k,v])=>['--'+k,v]);
  const args=['--revision',revision,'--test',selection.testId,'--key',key,'--output','pinned','--max-calls','1'];
  const approval=['--apply','--authorize-generation'];
  for(const [command,extra] of [
    ['compile',['--apply']],['compile',['--authorize-generation']],['compile',['--authorize-load']],
    ['compile',['--key','different']],['compile',['file.yaml']],['compile',['--max-calls','2']],
    ['compile-status',approval],['compile-status',['--apply']],['compile-status',['--authorize-generation']],
    ['compile-status',['--base','new']],['push',[]],['register',[]]
  ])await assert.rejects(cloudCommand([command,...flags,...args,...extra]));
  for(const [flag,value] of [
    ['--max-calls','1.5'],['--max-calls','101'],['--max-calls','1e1'],['--test','bad'],
    ['--output','draft'],['--output','invalid/name'],['--key','short'],['--revision','0'],
    ['--origin','https://user:pass@example.org'],['--token-env','invalid name']
  ]){
    const changed=['compile',...flags,...args,...approval];
    changed[changed.indexOf(flag)+1]=value;
    await assert.rejects(cloudCommand(changed));
  }
  assert.deepEqual(state.calls,[]);
});

test('lost compilation response is resolved by status without retrying generation',async t=>{
  const {state,invoke}=await fixture(t);
  state.drop=true;
  await assert.rejects(invoke('compile',['--apply','--authorize-generation']),/cloud compile-status/);
  assert.equal(state.calls.length,1);
  state.drop=false;
  for(const current of ['missing','pending','ready']){
    state.response=current==='ready'?ready:{state:current};
    const result=JSON.parse((await invoke('compile-status',['--json'])).stdout);
    assert.equal(result.state,current);
    assert.equal(result.apply,false);
    assert.equal(result.startsTest,false);
  }
  assert.equal(state.calls.length,4);
  for(const call of state.calls.slice(1)){
    assert.equal(call.path,base+'compilation-receipts');
    assert.equal(call.headers['idempotency-key'],key);
    assert.equal(Object.hasOwn(call.body,'authorizeGeneration'),false);
  }
});

test('compilation rejects malformed or contradictory receipts and redacts transport failures',async t=>{
  const {scope,state}=await fixture(t);
  const {cloudCompile}=await import('../dist/journey/cloud-compile.js');
  const prev=process.env[env];
  process.env[env]=token;
  t.after(()=>{if(prev===undefined)delete process.env[env];else process.env[env]=prev;});
  await assert.rejects(cloudCompile(scope,selection,'apply',AbortSignal.abort()),/cancelled/);
  assert.equal(state.calls.length,0);
  for(const [status,response,expected] of [
    [200,{...ready,revision},/receipt/],[200,{...ready,name:'other'},/receipt/],
    [200,{...ready,revision:'bad'},/receipt/],[200,{...ready,extra:'private-response'},/receipt/],
    [200,{state:'missing'},/receipt/],[200,{state:'failed',reason:'private-response'},/receipt/],
    [201,ready,/compile-status/],[503,{detail:'private-response'},/compile-status/],
    [403,{detail:'private-response'},/denied/],[409,{detail:'private-response'},/conflict/]
  ]){
    state.status=status;
    state.response=response;
    const count=state.calls.length;
    await assert.rejects(cloudCompile(scope,selection,'apply'),err=>{
      assert.match(err.message,expected);
      assert.doesNotMatch(err.message,/only-in-the-header|private-response/);
      return true;
    });
    assert.equal(state.calls.length,count+1);
  }
});

// feature: commands/compile cliFlags/apply cliFlags/authorize-generation
test('failed compilation returns a structured reason and a nonzero exit code',async t=>{
  const {state,invoke}=await fixture(t);
  for(const [action,reason] of [['compile','compile_failed'],['compile-status','compile_timeout']]){
    state.response={state:'failed',reason};
    await assert.rejects(invoke(action,action==='compile'?['--apply','--authorize-generation','--json']:['--json']),err=>{
      assert.equal(err.code,1);
      const result=JSON.parse(err.stdout);
      assert.equal(result.reason,reason);
      assert.equal(result.state,'failed');
      assert.equal(result.startsTest,false);
      return true;
    });
  }
});

test('managed SDK binds generation approval to the reviewed selection and destination and looks up receipts without a retry',async t=>{
  const {managedJourneys}=await import('../dist/index.js');
  const {state,scope}=await fixture(t);
  const old=process.env[env];
  process.env[env]=token;
  t.after(()=>{if(old===undefined)delete process.env[env];else process.env[env]=old;});
  const client=managedJourneys({...scope,tokenEnv:env});
  const plan=await client.previewCompilation(selection);
  assert.equal(plan.startsTest,false);
  assert.match(plan.confirm,/^[a-f0-9]{64}$/);
  const approval={confirm:plan.confirm,authorizeGeneration:true};
  for(const change of [{revision:frozen},{output:'elsewhere'},{key:'new-key-123'},{maxCalls:4},{testId:'tst-0123456780'}])
    await assert.rejects(client.compile({...selection,...change},approval),/Approve the exact/);
  await assert.rejects(client.compile(selection,{confirm:plan.confirm}),/Approve the exact/);
  await assert.rejects(managedJourneys({...scope,tokenEnv:env,name:'different'}).compile(selection,approval),/Approve the exact/);
  assert.equal(state.calls.length,0);
  const editable={...selection};
  const generation=client.compile(editable,approval);
  editable.maxCalls=99;
  assert.equal((await generation).revision,frozen);
  assert.equal((await client.compilationStatus(selection)).state,'ready');
  assert.equal(state.calls[0].body.maxCalls,2);
  assert.equal(state.calls[0].body.authorizeGeneration,true);
  assert.equal(state.calls[1].body.authorizeGeneration,undefined);
  const row={name:scope.name,revision,sequence:1,createdAt:'2026-12-01T10:00:00Z'};
  state.response={sources:[row,{...row,name:'different'}]};
  assert.deepEqual(await client.sources(),[row]);
  assert.equal(state.calls.length,3);
});
