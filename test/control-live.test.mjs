// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CohortController } from '../dist/control.js';
const cmd=(revision,kind,extra={})=>({runId:'run',sessionId:'session',revision,previousRevision:revision-1,correlationId:`c${revision}`,kind,deadlineMs:1000,...extra});
async function until(fn){let end=Date.now()+2000; while(!fn()){if(Date.now()>end) throw Error('timed out'); await new Promise(r=>setTimeout(r,5));}}
test('open-ended work applies rate, properties, and config at future admissions',async()=>{
 const observed=[]; const controller=new CohortController({runId:'run',sessionId:'session',runnerId:'r',scenarioId:'s',createWork:i=>i,throughputUnit:'iterations/s',execute:async(item,ctx)=>{observed.push({item,time:performance.now(),properties:ctx.properties,config:ctx.config});}});
 controller.start(1); await until(()=>observed.length>2);
 const pause=await controller.command(cmd(1,'pause')); assert.equal(pause.status,'applied');
 const rate=controller.command(cmd(2,'throughput',{target:20,unit:'iterations/s'}));
 assert.equal((await controller.command(cmd(3,'resume'))).status,'applied'); assert.equal((await rate).status,'partial');
 const props=await controller.command(cmd(4,'properties',{value:{token:'new'}})); assert.equal(props.status,'applied');
 const config=await controller.command(cmd(5,'config-file',{value:{mode:'safe'}})); assert.equal(config.status,'applied');
 const before=observed.length; await until(()=>observed.length>=before+3);
 const tail=observed.slice(-3); assert.ok(tail[2].time-tail[0].time>=80); assert.equal(tail[2].properties.token,'new'); assert.equal(tail[2].config.mode,'safe');
 assert.equal((await controller.command(cmd(6,'stop'))).status,'applied'); await controller.finished;
});

test('open-ended workers scale and drain with target-side held operations',async t=>{
 const {createServer}=await import('node:http'); const {once}=await import('node:events');
 const active=[]; const server=createServer((req,res)=>{const u=new URL(req.url,'http://fixture'); active.push({worker:u.searchParams.get('worker'),release:()=>{if(!res.writableEnded) res.end('ok')}})});
 server.listen(0,'127.0.0.1'); await once(server,'listening'); t.after(()=>{active.forEach(item=>item.release()); server.closeAllConnections();server.close();});
 const controller=new CohortController({runId:'run',sessionId:'session',runnerId:'r',scenarioId:'s',createWork:i=>i,throughputUnit:'iterations/s',execute:async(_,ctx)=>{await fetch(`http://127.0.0.1:${server.address().port}/?worker=${ctx.workerId}`,{signal:ctx.signal});}});
 controller.start(1); await until(()=>active.length===1);
 assert.equal((await controller.command(cmd(1,'concurrency',{target:2}))).status,'applied'); await until(()=>active.length===2); assert.notEqual(active[0].worker,active[1].worker);
 const shrink=controller.command(cmd(2,'concurrency',{target:1})); await until(()=>controller.snapshot().draining===1); active[1].release(); assert.equal((await shrink).status,'applied');
 const stop=controller.command(cmd(3,'stop')); await until(()=>controller.snapshot().stopped); active[0].release(); assert.equal((await stop).status,'applied'); await controller.finished; assert.equal(active.length,2);
});
