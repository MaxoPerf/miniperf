// tier: integration
import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {runLocalNativeJourney} from '../dist/journey/api-native-run.js'
for (const driver of ['k6','locust','jmeter','gatling']) test(driver+' current JSON predicate + mixed', {skip: !process.env['MINIPERF_'+driver.toUpperCase()+'_PATH'] && !process.env.MINIPERF_TEST_HTTP_DRIVERS?.split(',').includes(driver), timeout:300000},async t=>{
  const paths=[],messages=[],ids=new Set()
  let status='confirmed'
  const server=createServer((req,res)=>{paths.push([req.method,req.url]);res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({status}))}).listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.closeAllConnections();server.close()})
  const request=id=>({id,request:{url:'http://127.0.0.1:'+server.address().port+'/'+id,status:200}})
  const rule={version:1,domain:'http',cases:[{test:{kind:'json',path:'$.status',equals:'confirmed'},value:true}]}
  const steps=[request('order'),{if:{ai:'Is the order confirmed?'},then:[request('ship')],else:[request('hold')]}]
  const source=()=>JSON.stringify({version:1,execution:[{executor:'http',scenario:'shop'}],scenarios:{shop:{steps}}})
  for(const [state,mixed,branch] of [['pending',false,'hold'],['confirmed',false,'ship'],['confirmed',true,'ship']]){
    status=state;paths.length=0
    if (mixed) steps.push(request('check'),{if:{ai:'Notify?'},then:[request('notify')],else:[request('skip')]})
    const receipts=[],samples=[]
    const opts={allowGenerated:true,signal:t.signal,onControlReceipt:r=>receipts.push(r),sample:s=>samples.push(s)}
    if(mixed)opts.runtime={allowRuntime:true,maxCalls:1,provider:{async decideControl(question,e){
      messages.push(question);return {schemaVersion:3,kind:'decision',observationId:e.observationId,value:true}
    }}}
    const result=await runLocalNativeJourney(source(),driver,opts,undefined,undefined,new Map([['steps[1]',rule]]))
    const decisions=receipts.filter(r=>r.event==='decision')
    assert.equal(result.ok,true)
    assert.equal(result.summary.runtimeCalls,Number(mixed))
    assert.deepEqual(messages,mixed?['Notify?']:[])
    assert.deepEqual(paths,['order',branch,...(mixed?['check','notify']:[])].map(id=>['GET','/'+id]))
    assert.deepEqual(decisions.map(r=>[r.value,r.decisions]),[[state==='confirmed',0],...(mixed?[[true,1]]:[])])
    assert.deepEqual(samples.map(s=>s.label).sort(),paths.map(p=>p[1].slice(1)).sort())
    for(const r of decisions){assert.ok(r.observationId);assert.ok(!ids.has(r.observationId));ids.add(r.observationId)}
  }
})
