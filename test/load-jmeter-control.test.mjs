// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createJmeterFileControl, createJmeterIncreaseOnlyControl, StaleJmeterObservation, jmeterIncreaseWatcherScript } from '../dist/executors/load/jmeter-control.js';

test('requires a generated, instrumented plan and independently measured drain state',()=>{
 assert.throws(()=>createJmeterFileControl({plan:'authored',targetFile:'/tmp/unused',observe:async()=>({active:1,draining:0,interrupted:0,target:1,revision:0})}),/generated/);
});
test('only acknowledges a target after the measured drain and never interrupts a held sample',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'jmeter-control-')),targetFile=join(dir,'target');let state={active:2,draining:0,interrupted:0,target:2,revision:0};
 try{const control=createJmeterFileControl({plan:'generated-ctg',targetFile,observe:async()=>state,pollMs:5});const controller=new AbortController();let done=false;
 const result=control.apply({runId:'r',sessionId:'s',revision:1,previousRevision:0,correlationId:'c',kind:'concurrency',target:1},controller.signal).then(x=>{done=true;return x});
 while(await readFile(targetFile,'utf8').catch(()=>null)!=='{"target":1,"revision":1}')await new Promise(r=>setTimeout(r,5));
 state={active:2,draining:1,interrupted:0,target:1,revision:1};await new Promise(r=>setTimeout(r,25));assert.equal(done,false);
 state={active:1,draining:0,interrupted:0,target:1,revision:1};assert.equal((await result).status,'applied');
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('a stale heartbeat after a written zero target requires fresh, uninterrupted evidence', async t => {
  const dir = await mkdtemp(join(tmpdir(),'jmeter-control-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const running = {active:1,nativeActive:1,draining:0,interrupted:0,target:1,revision:0};
  const idle = {...running,active:0,nativeActive:0,target:0,revision:1};
  const command = {runId:'r',sessionId:'s',revision:1,previousRevision:0,correlationId:'zero',kind:'concurrency',target:0};
  for (const outcome of ['idle','interrupted','unavailable','cancelled']) {
    await t.test(outcome, async () => {
      const abort = new AbortController();
      let polls = 0;
      const control = createJmeterFileControl({plan:'generated-ctg',targetFile:join(dir,outcome),pollMs:1,observe:async()=>{
        polls++;
        if (polls === 1) return running;
        if (polls === 2) throw new StaleJmeterObservation();
        if (outcome === 'unavailable') throw new Error('child exited');
        if (outcome === 'cancelled') { abort.abort(); throw new StaleJmeterObservation(); }
        return {...idle,interrupted:outcome === 'interrupted' ? 1 : 0};
      }});
      const result = await control.apply(command,abort.signal);
      assert.equal(polls,3);
      assert.equal(result.status,outcome === 'idle' ? 'applied' : 'partial');
      if (outcome === 'idle') assert.deepEqual(result.observed,idle);
    });
  }
});
test('failed observation or interruption never yields applied',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'jmeter-control-'));try{let calls=0;const control=createJmeterFileControl({plan:'generated-ctg',targetFile:join(dir,'target'),pollMs:1,observe:async()=>({active:1,draining:0,interrupted:calls++,target:1,revision:0})});
 const result=await control.apply({runId:'r',sessionId:'s',revision:1,previousRevision:0,correlationId:'c',kind:'concurrency',target:2},new AbortController().signal);assert.equal(result.status,'partial');assert.match(result.reason,/interrupt/);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('cancellation interrupts a stalled observer without accepting another overlapping command',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'jmeter-control-'));try{const control=createJmeterFileControl({plan:'generated-ctg',targetFile:join(dir,'target'),observe:()=>new Promise(()=>{})});const signal=new AbortController();const command={runId:'r',sessionId:'s',revision:1,previousRevision:0,correlationId:'c',kind:'concurrency',target:2};
 const first=control.apply(command,signal.signal);assert.equal((await control.apply(command,new AbortController().signal)).status,'rejected');signal.abort();assert.equal((await first).status,'rejected');
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('real JMeter CTG waits for held transactions during a decrease', {skip:!process.env.MINIPERF_JMETER_HOME || !process.env.MINIPERF_JMETER_PLUGINS || !process.env.JAVA_HOME,timeout:60000},async()=>{
 const {createServer}=await import('node:http');const {spawn}=await import('node:child_process');const {createHash}=await import('node:crypto');
 const {writeFile}=await import('node:fs/promises');
 const plugin=process.env.MINIPERF_JMETER_PLUGINS;
 for(const [name,sha] of [['casutg-3.1.1.jar','2a6bace601770a6932c691f7c1c9fd90b0925bfdaa7feb3dffac9cd86730bc4b'],['cmn-0.6.jar','1b951538abf489f0f8618ca599110f00283f42ba8c2ae52896b8f6547a3c0efb']]) assert.equal(createHash('sha256').update(await readFile(join(plugin,name))).digest('hex'),sha);
 const dir=await mkdtemp(join(tmpdir(),'jmeter-live-')),target=join(dir,'target.json'),ack=join(dir,'ack.json');let interrupted=0,held=[];
 const server=createServer((req,res)=>{if(req.url==='/favicon.ico'){res.end();return;}const item={req,res,released:false};held.push(item);res.on('close',()=>{held=held.filter(x=>x!==item);if(!item.released)interrupted++;});});await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const setup=jmeterIncreaseWatcherScript;
 const jmx=`<?xml version="1.0" encoding="UTF-8"?><jmeterTestPlan version="1.2" properties="5.0" jmeter="5.6.3"><hashTree><TestPlan guiclass="TestPlanGui" testclass="TestPlan" testname="fixture" enabled="true"><boolProp name="TestPlan.serialize_threadgroups">false</boolProp><elementProp name="TestPlan.user_defined_variables" elementType="Arguments"><collectionProp name="Arguments.arguments"/></elementProp></TestPlan><hashTree><SetupThreadGroup guiclass="SetupThreadGroupGui" testclass="SetupThreadGroup" testname="setup" enabled="true"><elementProp name="ThreadGroup.main_controller" elementType="LoopController"><boolProp name="LoopController.continue_forever">false</boolProp><stringProp name="LoopController.loops">1</stringProp></elementProp><stringProp name="ThreadGroup.num_threads">1</stringProp><stringProp name="ThreadGroup.ramp_time">0</stringProp></SetupThreadGroup><hashTree><JSR223Sampler guiclass="TestBeanGUI" testclass="JSR223Sampler" testname="watcher" enabled="true"><stringProp name="scriptLanguage">groovy</stringProp><stringProp name="script"><![CDATA[${setup}]]></stringProp></JSR223Sampler><hashTree/></hashTree><com.blazemeter.jmeter.threads.concurrency.ConcurrencyThreadGroup guiclass="com.blazemeter.jmeter.threads.concurrency.ConcurrencyThreadGroupGui" testclass="com.blazemeter.jmeter.threads.concurrency.ConcurrencyThreadGroup" testname="dynamic" enabled="true"><elementProp name="ThreadGroup.main_controller" elementType="com.blazemeter.jmeter.control.VirtualUserController"/><stringProp name="ThreadGroup.on_sample_error">continue</stringProp><stringProp name="TargetLevel">\${__P(miniperf_vus_target,2)}</stringProp><stringProp name="RampUp">0</stringProp><stringProp name="Steps">0</stringProp><stringProp name="Hold">45</stringProp><stringProp name="LogFilename"></stringProp><stringProp name="Iterations"></stringProp><stringProp name="Unit">S</stringProp></com.blazemeter.jmeter.threads.concurrency.ConcurrencyThreadGroup><hashTree><HTTPSamplerProxy guiclass="HttpTestSampleGui" testclass="HTTPSamplerProxy" testname="held" enabled="true"><stringProp name="HTTPSampler.domain">127.0.0.1</stringProp><stringProp name="HTTPSampler.port">${server.address().port}</stringProp><stringProp name="HTTPSampler.protocol">http</stringProp><stringProp name="HTTPSampler.path">/hold</stringProp><stringProp name="HTTPSampler.method">GET</stringProp><stringProp name="HTTPSampler.response_timeout">30000</stringProp></HTTPSamplerProxy><hashTree/></hashTree></hashTree></hashTree></jmeterTestPlan>`;
 await writeFile(join(dir,'fixture.jmx'),jmx);await writeFile(target,JSON.stringify({target:2,revision:0}));
 const child=spawn(join(process.env.JAVA_HOME,'bin/java'),['-Xms100m','-Xmx224m','-XX:MaxMetaspaceSize=128m','-jar',join(process.env.MINIPERF_JMETER_HOME,'bin/ApacheJMeter.jar'),'-n','-t',join(dir,'fixture.jmx'),'-j',join(dir,'jmeter.log'),`-Jsearch_paths=${plugin}`,`-Jminiperf.target.file=${target}`,`-Jminiperf.ack.file=${ack}`],{env:process.env,stdio:'ignore'});let exited=false;child.on('exit',()=>{exited=true});
 const wait=async(fn,ms=12000)=>{const end=Date.now()+ms;while(Date.now()<end){if(fn())return;if(exited)throw Error('JMeter exited early: '+await readFile(join(dir,'jmeter.log'),'utf8').catch(()=>''));await new Promise(r=>setTimeout(r,50));}throw Error('timed out waiting for JMeter; held='+held.length+' ack='+await readFile(ack,'utf8').catch(()=>'<none>')+' log='+ (await readFile(join(dir,'jmeter.log'),'utf8').catch(()=>'' )).slice(-10000));};
 const waitNative=async(count)=>{const end=Date.now()+5000;while(Date.now()<end){try{if(JSON.parse(await readFile(ack,'utf8')).active===count)return;}catch{}await new Promise(r=>setTimeout(r,25));}throw Error(`Native thread count did not become ${count}`);};
 const controller=new AbortController();let desired=2;
 const observe=async()=>{let accepted;try{accepted=JSON.parse(await readFile(ack,'utf8'));}catch{accepted={target:2,revision:0};}return {active:held.length,draining:Math.max(0,held.length-desired),interrupted,target:accepted.target,revision:accepted.revision};};
 const control=createJmeterFileControl({plan:'generated-ctg',targetFile:target,observe,pollMs:25});
 const growControl=createJmeterIncreaseOnlyControl({plan:'generated-ctg',targetFile:target,pollMs:25,observe:async()=>{const info=JSON.parse(await readFile(ack,'utf8'));return {active:info.active,target:info.target,revision:info.revision};}});
 try{
  await wait(()=>held.length===2);await waitNative(2);desired=4;const grow=growControl.apply({runId:'r',sessionId:'s',revision:1,previousRevision:0,correlationId:'grow',kind:'concurrency',target:4},controller.signal);await wait(()=>held.length===4);await waitNative(4);assert.equal((await grow).status,'applied');
  const refused=await growControl.apply({runId:'r',sessionId:'s',revision:2,previousRevision:1,correlationId:'refused',kind:'concurrency',target:1},controller.signal);assert.equal(refused.status,'rejected');assert.equal(JSON.parse(await readFile(target,'utf8')).target,4);
  desired=1;let settled=false;const shrink=control.apply({runId:'r',sessionId:'s',revision:2,previousRevision:1,correlationId:'shrink',kind:'concurrency',target:1},controller.signal).then(result=>{settled=true;return result;});await new Promise(r=>setTimeout(r,500));assert.equal(settled,false);assert.equal(held.length,4);for(const item of [...held]){item.released=true;item.res.end('ok');}await wait(()=>held.length===1);await waitNative(1);assert.equal((await shrink).status,'applied');await new Promise(r=>setTimeout(r,1000));assert.equal(held.length,1);assert.equal(interrupted,0);
 }finally{controller.abort();for(const item of held){item.released=true;item.res.end('ok');}child.kill('SIGTERM');await new Promise(r=>{if(exited)return r();const force=setTimeout(()=>child.kill('SIGKILL'),3000);force.unref();child.once('exit',()=>{clearTimeout(force);r();});});server.closeAllConnections();await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true});}
});

test('cancellation during the initial observation leaves the target file untouched',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'jmeter-control-'));try{const file=join(dir,'target');let resolve;const control=createJmeterFileControl({plan:'generated-ctg',targetFile:file,observe:()=>new Promise(r=>{resolve=r})});const controller=new AbortController();const command={runId:'r',sessionId:'s',revision:1,previousRevision:0,correlationId:'c',kind:'concurrency',target:2};const pending=control.apply(command,controller.signal);await new Promise(r=>setImmediate(r));controller.abort();resolve({active:1,draining:0,interrupted:0,target:1,revision:0});assert.equal((await pending).status,'rejected');await assert.rejects(readFile(file),e=>e.code==='ENOENT');}finally{await rm(dir,{recursive:true,force:true});}
});

test('stale revision is rejected without changing the target file',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'jmeter-control-'));try{const file=join(dir,'target');const control=createJmeterFileControl({plan:'generated-ctg',targetFile:file,observe:async()=>({active:2,draining:0,interrupted:0,target:2,revision:3})});
 const result=await control.apply({runId:'r',sessionId:'s',revision:2,previousRevision:1,correlationId:'c',kind:'concurrency',target:3},new AbortController().signal);assert.equal(result.status,'rejected');assert.match(result.reason,/stale/);await assert.rejects(readFile(file),e=>e.code==='ENOENT');}finally{await rm(dir,{recursive:true,force:true});}
});

test('increase-only JMeter control reads real state and refuses decreases',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'jmeter-up-'));let state={active:2,target:2,revision:0};
 try{const control=createJmeterIncreaseOnlyControl({plan:'generated-ctg',targetFile:join(dir,'target'),observe:async()=>state,pollMs:5});const signal=new AbortController().signal;
  const down=await control.apply({runId:'r',sessionId:'s',revision:1,previousRevision:0,correlationId:'down',kind:'concurrency',target:1},signal);assert.equal(down.status,'rejected');await assert.rejects(readFile(join(dir,'target')),e=>e.code==='ENOENT');
  const up=control.apply({runId:'r',sessionId:'s',revision:1,previousRevision:0,correlationId:'up',kind:'concurrency',target:4},signal);while(!await readFile(join(dir,'target')).catch(()=>null))await new Promise(r=>setTimeout(r,5));state={active:4,target:4,revision:1};const result=await up;assert.equal(result.status,'applied');assert.equal(result.observed.active,4);assert.equal(control.capabilities[0].direction,'increase-only');
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('a rejected revision can be followed by a newer safe increase',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'jmeter-up-'));let state={active:2,target:2,revision:0};try{
 const control=createJmeterIncreaseOnlyControl({plan:'generated-ctg',targetFile:join(dir,'target'),observe:async()=>state,pollMs:5}),signal=new AbortController().signal;
 const base={runId:'r',sessionId:'s',kind:'concurrency'};assert.equal((await control.apply({...base,revision:1,previousRevision:0,correlationId:'down',target:1},signal)).status,'rejected');
 const up=control.apply({...base,revision:2,previousRevision:1,correlationId:'up',target:3},signal);while(!await readFile(join(dir,'target')).catch(()=>null))await new Promise(r=>setTimeout(r,5));state={active:3,target:3,revision:2};assert.equal((await up).status,'applied');
 }finally{await rm(dir,{recursive:true,force:true});}
});
