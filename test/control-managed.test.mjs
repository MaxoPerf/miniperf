// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {createServer as http} from 'node:http';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {once} from 'node:events';
import {compileJourney,runJourney} from '@maxoperf/miniperf';
import {inspectFrozenPlan} from '../dist/journey/api.js';
import {previewJourneyBundle} from '../dist/journey/exchange.js';
import {startNativeControlBridge} from '../dist/journey/api-native-control.js';

const drivers=[[undefined,false],['k6',!process.env.MINIPERF_K6_PATH&&'Set MINIPERF_K6_PATH'],['locust',!process.env.MINIPERF_LOCUST_PATH&&'Set MINIPERF_LOCUST_PATH']];
for(const [driver,skip] of drivers)
for(const fault of ['none','permission','origin','confirmation','mixed','wrongAssertion','unconfirmedAssertion','refresh','privateDestination',...(driver?[]:['compiledParent','lastBodyPassed','lastBodyFailed','lastBodyTimedOut','nestedExhaustion','inheritedTimeout'])]){
  test('managed HTTP controls reconcile receipts before routing, '+(driver??'built-in')+' '+fault,{skip},async t=>{
    const dir=await mkdtemp(join(tmpdir(),'managed-'));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const path=join(dir,'s'),manifestPath=join(dir,'manifest.json'),file=join(dir,'shop.yaml');
    const events=[],receipts=[],terminals=[];
    const app=http((req,res)=>{
      events.push(req.url);
      if(req.url==='/body'&&['lastBodyTimedOut','inheritedTimeout'].includes(fault))return;
      res.writeHead(req.url==='/body'&&fault==='lastBodyFailed'?500:202).end('still under review');
    });
    app.listen(0,'127.0.0.1');await once(app,'listening');
    t.after(()=>{app.closeAllConnections();app.close();});
    const origin='http://127.0.0.1:'+app.address().port;
    const request=url=>({request:{url:origin+url,status:202}});
    const mixed=['mixed','wrongAssertion','unconfirmedAssertion'].includes(fault);
    const check={mode:'runtime',ai:'Check the order status.'};
    if(fault==='privateDestination')await writeFile(join(dir,'choose.yaml'),JSON.stringify({steps:[
      request('/order'),{decide:{ai:'Confirmed?'},save:'flow.ready'},
      {if:'${flow.ready}',then:[request('/buy')],else:[request('/wait')]}
    ]}));
    const nested=fault==='nestedExhaustion'||fault==='inheritedTimeout';
    const nestedBody=fault==='inheritedTimeout'?[request('/ready'),{id:'inner',if:{ai:'Ready?'},then:[request('/body')]}]:
      [{id:'inner',waitFor:{ai:'Done?',timeout:'5s',maxAttempts:1,refresh:{url:origin+'/ready'}}}];
    const steps=nested?[{id:'outer',while:{ai:'Continue?'},maxAttempts:1,timeout:fault==='inheritedTimeout'?'500ms':'5s',
      refresh:{url:origin+'/status'},steps:nestedBody}]:fault.startsWith('lastBody')?[{while:{ai:'Continue?'},maxAttempts:1,timeout:fault==='lastBodyTimedOut'?'500ms':'5s',
      refresh:{url:origin+'/status'},steps:[request('/body')]}]:fault==='privateDestination'?[{id:'choice',use:'./choose.yaml'}]:fault==='refresh'?[{waitFor:{ai:'Visible?',maxAttempts:2,timeout:'5s',interval:'10ms',
      refresh:{url:origin+'/status',method:'GET'}}}]:mixed?[
      request('/order'),{switch:{ai:'Which state?'},cases:{
        paid:[request('/buy'),check],pending:[request('/wait'),check,request('/done')],refunded:[request('/refund'),check]
      }}
    ]:[
      request('/order'),{id:'gate',if:{ai:'Confirmed?'},then:[request('/buy')],else:[request('/wait')]}
    ];
    const compiledParent=fault==='compiledParent';
    const tree=compiledParent?[request('/status'),{id:'cached',if:{ai:'Was the order accepted?',mode:'compiled'},then:steps,else:[request('/invalid')]}]:steps;
    await writeFile(file,JSON.stringify({version:1,execution:[{executor:'http',scenario:'shop',driver}],scenarios:{shop:{steps:tree}}}));
    const compileProvider=compiledParent?{compilePredicate:async()=>({kind:'compiled',predicate:{
      version:1,domain:'http',cases:[{test:{kind:'status',equals:202},value:true}]
    }})}:undefined;
    await compileJourney(file,{signal:t.signal,compileProvider});
    await writeFile(manifestPath,JSON.stringify({version:1,scenarios:[
      {executor:'http',executionIndex:0,scenarioRef:'shop',scenarioId:'scn-0000000000',artifactStem:'00-scn-0000000000'}
    ]}));
    const nodes=[];
    const {decisionBudget,executions}=await inspectFrozenPlan(file,t.signal,nodes);
    assert.deepEqual(executions[0].evidenceOrigins,[origin]);
    const revision=previewJourneyBundle(file).revision;
    const supervisor=createServer(socket=>{
      let observations=0,nodeId;
      let buffer='';
      socket.on('data',data=>{
        buffer+=data;
        while(buffer.includes('\n')){
          const split=buffer.indexOf('\n');
          const f=JSON.parse(buffer.slice(0,split));buffer=buffer.slice(split+1);
          if(!f.kind)nodeId=f.nodeId;
          if(f.kind==='terminal')terminals.push(f);
          if(f.kind==='observation')assert.equal(++observations,1,'each observation needs its own connection');
          events.push(f.kind??f.operation??f.stepId??'hello');
          const reply=f.schemaVersion===1?{schemaVersion:2,runId:'run',runnerId:'runner',
            node:{id:nodes[fault==='wrongAssertion'?0:1].id,mode:'assert',op:'assert',refs:[],origins:[origin]}}:
            f.operation==='evaluate'?{decision:{schemaVersion:2,kind:'assertion',observationId:f.body.observation.observationId,outcome:'pass'}}:
            f.operation==='complete'?{accepted:fault!=='unconfirmedAssertion'}:
            !f.kind?{schemaVersion:3,capability:'aiControlV1',runId:'run',runnerId:'runner',revision,node:nodes.find(n=>n.control?.id===nodeId).control,
            grant:{modes:mixed?['decide','assert']:[fault==='permission'?'assert':'decide'],origins:[fault==='origin'?'https://other.invalid':origin],
              maxDecisions:decisionBudget.maxDecisions,shareEvidence:true}}:
            f.kind==='observation'?{schemaVersion:3,kind:'decision',observationId:f.observationId,value:mixed?'pending':nested?nodeId==='outer'||fault==='inheritedTimeout':fault.startsWith('lastBody')||f.attempt===2}:
            {schemaVersion:3,kind:'acknowledgement',visitId:f.visitId,observationId:f.kind==='complete'?f.observationId:null,
              accepted:f.kind!=='complete'||fault!=='confirmation',...(f.kind==='visit-start'?{fresh:true}:{})};
          socket.write(JSON.stringify(reply)+'\n');
        }
      });
    });
    supervisor.listen(path);await once(supervisor,'listening');
    t.after(()=>supervisor.close());
    const run=()=>runJourney(file,{signal:t.signal,directory:join(dir,'out'),frozen:true,onRuntimeReceipt:r=>receipts.push(r),
      assignment:{manifestPath,nativeApiEngine:driver,runId:'run',runnerId:'runner',broker:{path,handshake:'a'.repeat(64)}}});
    if(nested){
      await assert.rejects(run());
      const timeout=fault==='inheritedTimeout';
      assert.deepEqual(terminals.map(({outcome,exhausted,timedOut})=>[outcome,exhausted,timedOut]),[
        ['operational_failure',timeout?undefined:true,timeout?true:undefined],
        ['operational_failure',undefined,timeout?true:undefined]
      ]);
      if(!timeout)assert.deepEqual(receipts.filter(row=>row.event==='terminal').map(row=>row.reasonCode),
        ['RUNTIME_AI_ATTEMPTS_EXHAUSTED','RUNTIME_AI_CONTROL_FAILED']);
    }else if(fault.startsWith('lastBody')){
      await assert.rejects(run());
      assert.deepEqual(events.filter(e=>e.startsWith('/')),['/status','/body']);
      assert.equal(terminals.length,1);
      const [row]=terminals;
      assert.equal(row.outcome,'operational_failure');
      assert.equal(row.bodyCount,1);
      assert.equal(row.exhausted,fault==='lastBodyPassed'?true:undefined);
      assert.equal(row.timedOut,fault==='lastBodyTimedOut'?true:undefined);
    }else if(mixed){
      assert.equal(decisionBudget.maxDecisions,2);
      if(fault==='mixed')await run();
      else await assert.rejects(run());
      const expected=['hello','/order','hello','visit-start','hello','observation','complete','/wait',nodes[1].id];
      if(fault!=='wrongAssertion')expected.push('evaluate','complete');
      if(fault==='mixed')expected.push('/done');
      expected.push('hello','terminal');
      assert.deepEqual(events,expected);
      const rows=receipts.filter(r=>r.mode==='assert');
      assert.deepEqual(rows.map(r=>[r.stepId,r.path,r.outcome]),fault==='wrongAssertion'?[]:[
        [nodes[1].id,'steps[1].cases.pending[1]',fault==='mixed'?'passed':'operational_failure']
      ]);
      assert.deepEqual(receipts.filter(r=>r.event==='terminal').map(r=>[r.outcome,r.skippedSlots]),
        [[fault==='mixed'?'passed':'operational_failure',['cases.paid','cases.refunded']]]);
    }else if(compiledParent){
      assert.deepEqual(nodes.map(node=>node.id),['gate']);
      assert.equal(decisionBudget.maxDecisions,1);
      await run();
      assert.deepEqual(events,['hello','/status','/order','hello','visit-start','hello','observation','complete','/wait','hello','terminal']);
      assert.deepEqual(receipts.filter(row=>row.event==='decision').map(row=>[row.decisions,row.chargeStatus]),[[0,'unbilled'],[1,'unknown']]);
    }else if(fault==='privateDestination'){
      assert.match(nodes.find(node=>node.control).control.destination,/^flow\._\d+\.ready$/);
      await run();
      assert.deepEqual(events.filter(path=>path.startsWith('/')),['/order','/wait']);
      assert.deepEqual(receipts.filter(row=>row.event==='terminal').map(row=>row.outcome),['passed']);
    }else if(fault==='refresh'){
      await run();
      assert.deepEqual(events,['hello','hello','visit-start','/status','hello','observation','complete','/status','hello','observation','complete','hello','terminal']);
    }else if(fault==='permission'||fault==='origin'){
      await assert.rejects(run(),/NOT_AUTHORIZED/);
      assert.deepEqual(events,['hello']);
    }else if(fault==='confirmation'){
      await assert.rejects(run());
      assert.ok(events.includes('complete'));
      assert.deepEqual(events.filter(e=>e.startsWith('/')),['/order']);
    }else{
      await run();
      assert.deepEqual(events,['hello','/order','hello','visit-start','hello','observation','complete','/wait','hello','terminal']);
    }
  });
}

for(const fault of ['missing acknowledgement','rejected terminal']){
  test('managed native closure settles nested visits once after '+fault,async t=>{
    const finished=[],terminals=[],receipts=[];
    const node=(id,then=[])=>({id,kind:'if',path:id,question:'Ready?',children:{then,else:[]}});
    const bridge=await startNativeControlBridge({users:1,iterations:1,control:[node('outer',[node('inner')])],
      signal:t.signal,allowRuntime:true,maxCalls:2,provider:{},
      async openVisit({visitId}){
        return {visitId,close(){},async confirm(){},
          async decideControl(_,e){return {schemaVersion:3,kind:'decision',observationId:e.observationId,value:true};},
          async finish(outcome){
            finished.push([visitId,outcome]);
            if(visitId==='inner'&&fault==='rejected terminal')throw Error('Rejected');
          }};
      },
      onReceipt:(_,attempt,row)=>receipts.push([row.outcome,row.value]),
      onTerminal:row=>terminals.push([row.visitId,row.outcome,row.skippedSlots])});
    t.after(()=>bridge.close());
    const {MINIPERF_RUNTIME_PORT:port,MINIPERF_RUNTIME_TOKEN:token}=bridge.environment;
    async function send(kind,fields,status=200){
      const res=await fetch('http://127.0.0.1:'+port+'/v3/control',{method:'POST',
        headers:{authorization:'Bearer '+token},body:JSON.stringify({schemaVersion:3,kind,...fields})});
      assert.equal(res.status,status);
      await res.text();
    }
    await send('handshake',{capability:'aiControlV1'});
    for(const visitId of ['outer','inner']){
      const observationId='obs-'+visitId;
      await send('visit-start',{visitId,nodeId:visitId,path:visitId,user:1,iteration:1,loop:[]});
      await send('observation',{visitId,observationId,attempt:1,evidence:{status:200,body:'ok'}});
      if(visitId==='inner'&&fault==='missing acknowledgement')break;
      await send('acknowledgement',{visitId,observationId});
      if(visitId==='inner')await send('terminal',{visitId,observationId,outcome:'passed',bodyCount:0,skippedSlots:['else']},409);
    }
    await bridge.close();
    const innerPassed=fault==='rejected terminal';
    assert.deepEqual(finished,[['inner',innerPassed?'passed':'operational_failure'],['outer','operational_failure']]);
    assert.deepEqual(terminals,[['inner','operational_failure',innerPassed?['else']:['then','else']],['outer','operational_failure',['else']]]);
    assert.deepEqual(receipts,[['passed',true],innerPassed?['passed',true]:['operational_failure',undefined]]);
    assert.throws(()=>bridge.finish(),/incomplete/i);
  });
}
