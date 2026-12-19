import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {runNativeApi} from '../dist/journey/api-native-run.js';

for(const engine of ['k6','locust','jmeter','gatling']){
  const enabled=process.env['MINIPERF_'+engine.toUpperCase()+'_PATH'];
  test(engine+' executes a reviewed false decision through the local MiniPerf host',
    {skip:!enabled&&'Requires native '+engine,timeout:120000},async t=>{
    const paths=[],receipts=[],samples=[],questions=[];
    const shop=createServer((req,res)=>{
      paths.push([req.method,req.url,req.headers.authorization]);
      res.writeHead(202,{'Content-Type':'text/plain'}).end('Awaiting warehouse confirmation');
    });
    shop.listen(0,'127.0.0.1');
    await once(shop,'listening');
    t.after(()=>{shop.closeAllConnections();shop.close();});
    const request=(id,method='GET')=>({id,request:{method,url:'http://127.0.0.1:'+shop.address().port+'/'+id,status:202}});
    const yaml=JSON.stringify({version:1,execution:[{executor:'http',scenario:'shop'}],scenarios:{shop:{
      steps:[request('order','POST'),{id:'gate',if:{ai:'Has the warehouse confirmed?'},then:[request('receipt')],else:[request('pending')]}]}}});
    const options={allowGenerated:true,signal:t.signal,onControlReceipt:r=>receipts.push(r),sample:s=>samples.push(s),
      runtime:{allowRuntime:true,maxCalls:1,provider:{async decideControl(question,evidence){
        questions.push(question);
        assert.equal(evidence.response.status,202);
        return {schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:false};
      }}}};
    await assert.rejects(runNativeApi(yaml,engine,{...options,runtime:{...options.runtime,dedupe:true}}),/deduplicated/);
    assert.deepEqual(paths,[]);
    const result=await runNativeApi(yaml,engine,options);
    assert.equal(result.ok,true);
    assert.equal(result.completedIterations,1);
    assert.equal(result.runtime.passed,1);
    assert.deepEqual(questions,['Has the warehouse confirmed?']);
    assert.deepEqual(paths,[['POST','/order',undefined],['GET','/pending',undefined]]);
    assert.deepEqual(receipts.map(r=>r.event),['decision','terminal']);
    assert.equal(receipts[0].runId,receipts[1].runId);
    assert.ok(receipts[0].visitId);
    assert.equal(receipts[0].visitId,receipts[1].visitId);
    assert.deepEqual(receipts[1].skippedSlots,['then']);
    assert.equal(receipts[1].decisions,0);
    assert.equal(receipts[0].value,false);
    assert.deepEqual(samples.map(s=>s.label).sort(),['order','pending']);
  });
}
