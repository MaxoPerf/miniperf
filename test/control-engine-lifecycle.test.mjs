// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:http';
import {createServer as socketServer} from 'node:net';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {parseProject} from '../dist/journey/project.js';
import {executeProject} from '../dist/journey/engine.js';
import {skipSteps} from '../dist/journey/outcomes.js';

async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'ctl-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const requests=[],receipts=[],samples=[];
  const server=createServer(async(req,res)=>{
    requests.push({url:req.url,header:req.headers['x-sequence']});
    if(req.url==='/slow')await delay(150);
    res.setHeader('content-type','application/json');res.end('{}');
  }).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  const refresh={url:origin+'/poll'};
  const wait=(extra={})=>({waitFor:{ai:'Ready?',maxAttempts:2,timeout:'2s',interval:'1ms',refresh,...extra}});
  const project=(steps,props={},execution={})=>parseProject(JSON.stringify({
    version:1,...props,execution:[{scenario:'shop',executor:'http',...execution}],scenarios:{shop:{steps}}
  }),join(root,'test.yaml'));
  const invoke=(bundle,options={},assignment)=>executeProject(bundle,{
    directory:join(root,'out'),signal:t.signal,trustTools:true,
    provider:{decideControl:async(_q,e)=>({schemaVersion:3,kind:'decision',observationId:e.observationId,value:true})},
    onRuntimeReceipt:r=>receipts.push(r),sample:s=>samples.push(s),...options
  },assignment);
  return {root,origin,refresh,requests,receipts,samples,wait,project,invoke};
}

test('skipped decision containers report their own positions even with empty arms',async()=>{
  const outcomes=[];
  await skipSteps([{if:false,then:[{if:{ai:'Ready?'},then:[]},{while:{ai:'Continue?'},steps:[]},{repeat:1,until:{ai:'Done?'},steps:[]}]}],'',
    async(kind,path)=>outcomes.push([kind,path]));
  assert.deepEqual(outcomes,[['step','1.then.1'],['step','1.then.2'],['step','1.then.3']]);
});

test('each refresh runs request hooks with fresh step headers and response',async t=>{
  const f=await fixture(t);
  await writeFile(join(f.root,'hooks.mjs'),`let n=0;export function sign(){return {'x-sequence':'session-'+(++n)}};export function check({status}){if(status!==200)throw Error('missing response')}`);
  const hooks={beforeRequest:[{call:'policy.sign',save:'step.headers'}],afterRequest:[{call:'policy.check',with:{status:'${step.response.status}'}}]};
  await f.invoke(f.project([{request:{url:f.origin} },f.wait()],{tools:{policy:'./hooks.mjs'},hooks}));
  assert.deepEqual(f.requests.map(r=>r.header),['session-1','session-2']);
});

for(const phase of ['inference','sleep','refresh','before hook','synchronous hook','tool']){
  test('control timeout during '+phase+' prevents subsequent effects',async t=>{
    const f=await fixture(t);
    await writeFile(join(f.root,'hooks.mjs'),`
      import {setTimeout as delay} from 'node:timers/promises';
      import {writeFile} from 'node:fs/promises';
      export async function slow(_args,{signal}){await delay(300,undefined,{signal});await effect()}
      export function busy(){const end=performance.now()+200;while(performance.now()<end){}}
      export async function effect(){await writeFile(new URL('./effect',import.meta.url),'effect')}
    `);
    const opts={timeout:'100ms',interval:'1s',refresh:{url:f.origin+(phase==='refresh'?'/slow':'/poll')}};
    const body=['before hook','synchronous hook','tool'].includes(phase);
    const control=body?{repeat:1,until:{ai:'Done?'},...opts,steps:[
      phase==='tool'?{call:'tools.slow'}:{hooks:{before:[{call:phase==='synchronous hook'?'tools.busy':'tools.slow'}]},call:'tools.effect'}
    ]}:f.wait(opts);
    await assert.rejects(f.invoke(f.project([control,{request:{url:f.origin+'/after'}}],{tools:{tools:'./hooks.mjs'}}),{
      provider:{decideControl:async (_q,e,signal)=>{
        if(phase==='inference')await delay(1000,undefined,{signal});
        return {schemaVersion:3,kind:'decision',observationId:e.observationId,value:false};
      }}
    }),/RUNTIME_AI_TIMEOUT/);
    assert.deepEqual(f.receipts.filter(r=>r.event==='terminal').map(r=>r.reasonCode),['RUNTIME_AI_TIMEOUT']);
    if(phase==='inference')assert.equal(f.receipts.find(r=>r.event==='decision').reasonCode,'RUNTIME_AI_TIMEOUT');
    assert.ok(!f.requests.some(r=>r.url==='/after'));
    await assert.rejects(readFile(join(f.root,'effect')),{code:'ENOENT'});
  });
}

test('AI bodies bind loop counters and restore the enclosing loop',async t=>{
  const f=await fixture(t);
  const request=path=>({request:{url:f.origin+'/'+path}});
  const props={timeout:'2s',interval:'1ms',refresh:f.refresh};
  const inner={repeat:2,until:{ai:'Done?'},...props,steps:[request('until/${loop.parent.number}/${loop.number}')]};
  const outer={while:{ai:'Again?'},maxAttempts:2,...props,steps:[inner,request('while/${loop.number}')]};
  const answers=[true,false,true,false];
  await f.invoke(f.project([outer]),{provider:{decideControl:async (_q,e)=>({schemaVersion:3,kind:'decision',observationId:e.observationId,value:answers.shift()})}});
  assert.deepEqual(f.requests.filter(r=>r.url!='/poll').map(r=>r.url),['/until/1/1','/until/1/2','/while/1']);
});

test('iteration initialization restores reached decision writes and keeps dormant defaults',async t=>{
  const f=await fixture(t);
  const steps=[{assert:'${copy} == true'},{assert:'${unchanged} == true'},
    {if:false,then:[{request:{url:f.origin}},{decide:{ai:'Other?'},save:'unchanged'}]},
    {request:{url:f.origin}},{decide:{ai:'Ready?'},save:'user.ready'},{decide:{ai:'Ready?'},save:'plain'},
    {assert:'${user.ready} == false'},{assert:'${plain} == false'}];
  steps.unshift({assert:'${plain} == ${iteration.id}'});
  await f.invoke(f.project(steps,{variablesLifetime:'virtualUser',variables:{user:{ready:true},copy:'${user.ready}',plain:'${iteration.id}',unchanged:true}},{iterations:2}),
    {provider:{decideControl:async (_q,e)=>({schemaVersion:3,kind:'decision',observationId:e.observationId,value:false})}});
  assert.equal(f.requests.length,2);
});

for(const [mode,title] of [
  ['cancel-observation','cancelled visit settles once with a fresh signal'],
  ['cancel-complete','external cancellation during confirmation settles as cancelled'],
  ['reject-complete','a rejected completion settles the attempted observation without running the next step'],
  ['pass','broker acknowledgements are excluded from application time']
]){
  test(title,async t=>{
    const f=await fixture(t);
    const stop=new AbortController();
    const bundle=f.project([f.wait({refresh:{url:f.origin+'/slow'}}),{request:{url:f.origin+'/after'}}]);
    const node=bundle.plans[0].controls[0];
    const revision='a'.repeat(64),path=join(f.root,'s'),frames=[];
    const server=socketServer(socket=>{
      let buffer='';
      socket.on('error',()=>{});
      socket.on('data',async chunk=>{
        buffer+=chunk;
        if(!buffer.endsWith('\n'))return;
        const frame=JSON.parse(buffer);buffer='';
        frames.push(frame);
        let reply;
        if(!frame.kind)reply={schemaVersion:3,capability:'aiControlV1',runId:'run',runnerId:'worker',revision,node,
          grant:{modes:['decide'],origins:[f.origin],maxDecisions:3,shareEvidence:true}};
        else if(frame.kind==='observation'){
          if(mode==='cancel-observation'){stop.abort();return;}
          reply={schemaVersion:3,kind:'decision',observationId:frame.observationId,value:true};
        }else{
          if(mode==='cancel-complete'&&frame.kind==='complete'){stop.abort();return;}
          if(mode==='pass')await delay(60);
          reply={schemaVersion:3,kind:'acknowledgement',visitId:frame.visitId,observationId:frame.kind==='complete'?frame.observationId:null,
            accepted:mode!=='reject-complete'||frame.kind!=='complete',...(frame.kind==='visit-start'&&{fresh:true})};
        }
        socket.write(JSON.stringify(reply)+'\n');
      });
    }).listen(path);
    await once(server,'listening');
    t.after(()=>server.close());
    const work=f.invoke(bundle,{signal:stop.signal},{broker:{path,revision,handshake:'b'.repeat(64)},runId:'run',runnerId:'worker'});
    if(mode!=='pass'){
      await assert.rejects(work);
      const rejected=mode==='reject-complete',observation=frames.find(r=>r.kind==='observation');
      const terminal=frames.filter(r=>r.kind==='terminal');
      assert.equal(terminal.length,1);
      assert.equal(terminal[0].visitId,observation.visitId);
      assert.equal(terminal[0].observationId,rejected?observation.observationId:null);
      assert.equal(terminal[0].outcome,rejected?'operational_failure':'cancelled');
      assert.equal(terminal[0].unconfirmed,rejected?true:undefined);
      assert.equal(terminal[0].bodyCount,0);
      assert.deepEqual(f.receipts.filter(r=>['decision','terminal'].includes(r.event)).map(r=>r.reasonCode),
        Array(2).fill(rejected?'RUNTIME_AI_RECEIPT_UNCONFIRMED':'RUNTIME_AI_CANCELLED'));
      assert.deepEqual(f.requests.map(r=>r.url),['/slow']);
    }else{
      await work;
      const transaction=f.samples.find(r=>r.sampleKind==='transaction');
      assert.ok(transaction.wallMs-transaction.elapsedMs>=175,JSON.stringify(transaction));
      assert.ok(transaction.elapsedMs>=140,JSON.stringify(transaction));
    }
  });
}

test('ordinary writes survive the expiration of overlapping iteration decisions',async()=>{
  const {createVariables,assign,resetVariables}=await import('../dist/journey/variables.js');
  const user=createVariables({variablesLifetime:'virtualUser',variables:{kept:1}},'.').user(1);
  const scope=user(1);
  assign(scope,'user.created.choice',false,true);
  assign(scope,'user.created.other','saved');
  assign(scope,'user.root.nested',true,true);
  assign(scope,'user.root',false,true);
  assign(scope,'prior','before');
  assign(scope,'prior','decision',true);
  assign(scope,'kept',false,true);
  resetVariables(scope,['kept']);
  assign(scope,'replaced',true,true);
  assign(scope,'replaced','later');
  const next=user(2);
  assert.deepEqual(next.user,{id:1,created:{other:'saved'}});
  assert.equal(next.prior,'before');
  assert.equal(next.kept,1);
  assert.equal(next.replaced,'later');
});

test('a confirmed switch value without an executable case fails the visit',async t=>{
  const f=await fixture(t);
  const bundle=f.project([{request:{url:f.origin}},{switch:{ai:'Which?'},cases:{ready:[],busy:[]}},{request:{url:f.origin+'/after'}}]);
  const receipts=f.receipts;
  await assert.rejects(f.invoke(bundle,{provider:{decideControl:async (_q,e)=>{
    delete bundle.plans[0].steps[1].cases.ready;
    return {schemaVersion:3,kind:'decision',observationId:e.observationId,value:'ready'};
  }}}),/RUNTIME_AI_DECISION_INVALID/);
  assert.equal(receipts.at(-1).outcome,'operational_failure');
  assert.deepEqual(f.requests.map(r=>r.url),['/']);
});

// feature: stepActions/if
test('a live answer after a plugin step in a brokered run needs the granted node, not an origin',async t=>{
  const f=await fixture(t);
  await writeFile(join(f.root,'tools.mjs'),"export function status(){return {state:'confirmed'};}");
  for(const granted of [true,false]){
    const bundle=f.project([{call:'orders.status'},{if:{ai:'Is it confirmed?'},then:[{request:{url:f.origin+'/yes'}}]}],{tools:{orders:'./tools.mjs'}});
    const node=bundle.plans[0].controls[0],revision='a'.repeat(64),path=join(f.root,'s'+granted),frames=[];
    const server=socketServer(socket=>{
      let buffer='';
      socket.on('error',()=>{});
      socket.on('data',chunk=>{
        buffer+=chunk;
        if(!buffer.endsWith('\n'))return;
        const frame=JSON.parse(buffer);buffer='';
        frames.push(frame);
        const reply=!frame.kind?{schemaVersion:3,capability:'aiControlV1',runId:'run',runnerId:'worker',revision,node:granted?node:{...node,id:'other'},
          grant:{modes:['decide'],origins:[f.origin],maxDecisions:3,shareEvidence:true}}
          :frame.kind==='observation'?{schemaVersion:3,kind:'decision',observationId:frame.observationId,value:true}
          :{schemaVersion:3,kind:'acknowledgement',visitId:frame.visitId,observationId:frame.kind==='complete'?frame.observationId:null,accepted:true,
            ...(frame.kind==='visit-start'&&{fresh:true})};
        socket.write(JSON.stringify(reply)+'\n');
      });
    }).listen(path);
    await once(server,'listening');
    t.after(()=>server.close());
    const work=f.invoke(bundle,{directory:join(f.root,'out'+granted)},{broker:{path,revision,handshake:'b'.repeat(64)},runId:'run',runnerId:'worker'});
    if(granted){
      await work;
      assert.deepEqual(frames.filter(r=>r.kind==='observation').map(r=>r.origin),[f.origin]);
      assert.deepEqual(f.requests.map(r=>r.url),['/yes']);
    }else{
      await assert.rejects(work,/NOT_AUTHORIZED/);
      assert.equal(frames.some(r=>r.kind==='observation'),false);
    }
  }
});
