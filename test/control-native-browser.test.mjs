// tier: integration
import {missingBrowserDriver} from './fixtures/control-browser-tools.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile, readFile, open, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { PNG } from 'pngjs';
import { startControlHost } from './fixtures/control-host.mjs';
import { playwrightControlExport } from '../dist/executors/functional/playwright-control-export.js';
import { seleniumControlExport } from '../dist/executors/functional/selenium-control-export.js';
import { k6BrowserControlExport } from '../dist/executors/load/k6-browser-control-export.js';
import { K6Results, k6BrowserRequest } from '../dist/executors/load/k6-results.js';

const require=createRequire(import.meta.url);
test('native browser exports use masked evidence and execute only the selected branch', {skip:missingBrowserDriver('selenium')||missingBrowserDriver('k6-browser'),timeout:120000}, async t=>{
  const children=[];
  const start=(command,args,options)=>{const child=spawn(command,args,{...options,detached:process.platform!=='win32'});child.stdout?.resume();child.stdio[3]?.on('error',()=>{});children.push(child);return child;};
  const stopChildren=()=>{for(const child of children)if(child.exitCode===null&&child.signalCode===null&&child.pid){try{if(process.platform==='win32')child.kill('SIGKILL');else process.kill(-child.pid,'SIGKILL');}catch{}}};
  t.signal.addEventListener('abort',stopChildren,{once:true});t.after(stopChildren);
  const host=await startControlHost([false],{token:'test-token'});
  t.after(()=>host.close());
  const effects=[]; let navigations=0,externalHits=0,changeGate;
  t.after(()=>changeGate?.end());
  const outside=createServer((_req,res)=>{externalHits++;res.end('outside');});
  await new Promise(resolve=>outside.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>outside.close(resolve)));
  const outsideOrigin=`http://127.0.0.1:${outside.address().port}`;
  const target=createServer((req,res)=>{
    if(req.url==='/redirect'){res.writeHead(302,{location:outsideOrigin+'/outside'}).end();return;}
    if(req.url==='/change-gate'){changeGate=res;return;}
    if(['/','/k6','/k6-mask','/k6-popup','/k6-changing','/popup','/yes','/no'].includes(req.url)){
      if(req.url==='/yes'||req.url==='/no')effects.push(req.url);else navigations++;
      res.setHeader('content-type','text/html');
      const privateInput=req.url==='/'?'<input value="private"><span>private</span>':req.url==='/k6-mask'?'<input value="private">':'';
      return res.end(privateInput+(req.url==='/k6-changing'?'<p id="state">Stable</p><script>fetch("/change-gate").then(()=>{document.querySelector("#state").textContent="Changed"})</script>':'')+(req.url==='/k6-popup'?'<a id="open" target="_blank" href="/popup">Open</a>':'')+'<a id="yes" href="/yes">Yes</a><a id="no" href="/no">No</a>');
    }
    res.writeHead(204).end();
  });
  await new Promise(resolve=>target.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>target.close(resolve)));
  const origin=`http://127.0.0.1:${target.address().port}`;
  const root=await mkdtemp(join(process.cwd(),'.control-browser-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const script=join(root,'run.mjs');
  const code=playwrightControlExport([{go:'/'},{if:{ai:'Available?'},then:[{click:'#yes'}],else:[{click:'#no'}]}],{
    origin,runtimeModule:pathToFileURL(resolve('dist/journey/runtime.js')).href,
    playwrightModule:pathToFileURL(require.resolve('playwright-core')).href,
  });
  await writeFile(script,code);
  const child=start(process.execPath,[script],{env:{...process.env,MINIPERF_RUNTIME_PORT:new URL(host.origin).port,MINIPERF_RUNTIME_TOKEN:'test-token',MINIPERF_RUNTIME_PROTOCOL:'3',MINIPERF_TEST_CHROME:process.env.MINIPERF_TEST_CHROME||'/usr/bin/google-chrome'},stdio:['ignore','pipe','pipe','pipe']});
  child.stdio[3].end(JSON.stringify(['private']));
  let errors='';child.stderr.on('data',data=>errors+=data);
  const exit=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',resolve)});
  assert.equal(exit,0,errors);
  assert.deepEqual(effects,['/no']);
  assert.deepEqual(host.requests.map(row=>row.kind),['handshake','visit-start','observation','acknowledgement','terminal']);
  const evidence=host.requests[2].evidence;
  assert.equal(evidence.mode,'decide');
  const png=PNG.sync.read(Buffer.from(evidence.pngBase64,'base64'));
  const pixel=(15*png.width+20)*4;
  assert.deepEqual([...png.data.subarray(pixel,pixel+3)],[0,0,0]);
  assert.ok(!JSON.stringify(evidence).includes('private'));
  assert.deepEqual(host.requests[4].skippedSlots,['then']);
  const denied=start(process.execPath,[script],{env:{...process.env,MINIPERF_RUNTIME_PORT:new URL(host.origin).port,MINIPERF_RUNTIME_TOKEN:'wrong',MINIPERF_RUNTIME_PROTOCOL:'3',MINIPERF_TEST_CHROME:process.env.MINIPERF_TEST_CHROME||'/usr/bin/google-chrome'},stdio:['ignore','ignore','ignore','pipe']});
  denied.stdio[3].end('[]');
  const deniedExit=await new Promise((resolve,reject)=>{denied.on('error',reject);denied.on('close',resolve)});
  assert.notEqual(deniedExit,0);
  assert.equal(navigations,1,'failed handshake must precede navigation');
  const old=await startControlHost([],{token:'test-token',reply:(frame,response)=>frame.kind==='handshake'?{schemaVersion:2,kind:'acknowledgement'}:response});
  t.after(()=>old.close());
  const downgraded=start(process.execPath,[script],{env:{...process.env,MINIPERF_RUNTIME_PORT:new URL(old.origin).port,MINIPERF_RUNTIME_TOKEN:'test-token',MINIPERF_RUNTIME_PROTOCOL:'3',MINIPERF_TEST_CHROME:process.env.MINIPERF_TEST_CHROME||'/usr/bin/google-chrome'},stdio:['ignore','ignore','ignore','pipe']});
  downgraded.stdio[3].end('[]');
  assert.notEqual(await new Promise((resolve,reject)=>{downgraded.on('error',reject);downgraded.on('close',resolve)}),0);
  assert.equal(navigations,1,'v2 downgrade must fail before navigation');
  const stale=await startControlHost([true],{token:'test-token',reply:(frame,response)=>frame.kind==='observation'?{...response,observationId:'stale'}:response});
  t.after(()=>stale.close());
  const staleChild=start(process.execPath,[script],{env:{...process.env,MINIPERF_RUNTIME_PORT:new URL(stale.origin).port,MINIPERF_RUNTIME_TOKEN:'test-token',MINIPERF_RUNTIME_PROTOCOL:'3',MINIPERF_TEST_CHROME:process.env.MINIPERF_TEST_CHROME||'/usr/bin/google-chrome'},stdio:['ignore','ignore','ignore','pipe']});
  staleChild.stdio[3].end(JSON.stringify(['private']));
  assert.notEqual(await new Promise((resolve,reject)=>{staleChild.on('error',reject);staleChild.on('close',resolve)}),0);
  assert.equal(navigations,2);
  assert.deepEqual(effects,['/no'],'stale observation ID must not dispatch either branch');
  const choices=await startControlHost(['ready'],{token:'test-token'});
  t.after(()=>choices.close());
  const switchScript=join(root,'switch.mjs');
  await writeFile(switchScript,playwrightControlExport([{go:'/'},{switch:{ai:'Status?'},cases:{ready:[{click:'#yes'}],pending:[{click:'#no'}]}}],{origin,runtimeModule:pathToFileURL(resolve('dist/journey/runtime.js')).href,playwrightModule:pathToFileURL(require.resolve('playwright-core')).href}));
  const choiceChild=start(process.execPath,[switchScript],{env:{...process.env,MINIPERF_RUNTIME_PORT:new URL(choices.origin).port,MINIPERF_RUNTIME_TOKEN:'test-token',MINIPERF_RUNTIME_PROTOCOL:'3',MINIPERF_TEST_CHROME:process.env.MINIPERF_TEST_CHROME||'/usr/bin/google-chrome'},stdio:['ignore','pipe','pipe','pipe']});
  choiceChild.stdio[3].end(JSON.stringify(['private']));
  let choiceError='';choiceChild.stderr.on('data',data=>choiceError+=data);
  assert.equal(await new Promise((resolve,reject)=>{choiceChild.on('error',reject);choiceChild.on('close',resolve)}),0,choiceError);
  assert.deepEqual(effects,['/no','/yes']);
  assert.deepEqual(choices.requests.at(-1).skippedSlots,['cases.pending']);
  const webDriverHost=await startControlHost([false],{token:'test-token'});
  t.after(()=>webDriverHost.close());
  const seleniumScript=join(root,'selenium.mjs');
  await writeFile(seleniumScript,seleniumControlExport([{go:'/'},{if:{ai:'Available?'},then:[{click:'#yes'}],else:[{click:'#no'}]}],{origin,runtimeModule:pathToFileURL(resolve('dist/journey/browser-control-selenium.js')).href}));
  const seleniumChild=start(process.execPath,[seleniumScript],{env:{...process.env,MINIPERF_RUNTIME_PORT:new URL(webDriverHost.origin).port,MINIPERF_RUNTIME_TOKEN:'test-token',MINIPERF_RUNTIME_PROTOCOL:'3',MINIPERF_TEST_CHROME:process.env.MINIPERF_TEST_CHROME||'/usr/bin/google-chrome'},stdio:['ignore','pipe','pipe','pipe']});
  seleniumChild.stdio[3].end(JSON.stringify(['private']));
  let seleniumError='';seleniumChild.stderr.on('data',data=>seleniumError+=data);
  assert.equal(await new Promise((resolve,reject)=>{seleniumChild.on('error',reject);seleniumChild.on('close',resolve)}),0,seleniumError);
  assert.deepEqual(effects,['/no','/yes','/no']);
  const seleniumEvidence=webDriverHost.requests.find(frame=>frame.kind==='observation').evidence;
  assert.ok(!JSON.stringify(seleniumEvidence).includes('private'));
  const seleniumPng=PNG.sync.read(Buffer.from(seleniumEvidence.pngBase64,'base64'));
  const seleniumPixel=(15*seleniumPng.width+20)*4;
  assert.deepEqual([...seleniumPng.data.subarray(seleniumPixel,seleniumPixel+3)],[0,0,0]);
  const effectsBeforeNodeRegressions=effects.length;
  // Both workers must keep decision bindings for the following predicate.
  for(const [name,exporter,opts] of [
    ['playwright',playwrightControlExport,{origin,runtimeModule:pathToFileURL(resolve('dist/journey/runtime.js')).href,playwrightModule:pathToFileURL(require.resolve('playwright-core')).href}],
    ['selenium',seleniumControlExport,{origin,runtimeModule:pathToFileURL(resolve('dist/journey/browser-control-selenium.js')).href}],
  ]){
    const decisionHost=await startControlHost([false],{token:'test-token'});t.after(()=>decisionHost.close());
    const decisionScript=join(root,name+'-saved.mjs');
    const beforeDecision=effects.length;
    await writeFile(decisionScript,exporter([{go:'/'},{decide:{ai:'Ready?'},save:'iteration.paid'},
      {if:'${iteration.paid}',then:[{click:'#yes'}],else:[{click:'#no'}]}],opts));
    const decisionChild=start(process.execPath,[decisionScript],{env:{...process.env,MINIPERF_RUNTIME_PROTOCOL:'3',MINIPERF_RUNTIME_PORT:new URL(decisionHost.origin).port,MINIPERF_RUNTIME_TOKEN:'test-token',MINIPERF_TEST_CHROME:process.env.MINIPERF_TEST_CHROME||'/usr/bin/google-chrome'},stdio:['ignore','pipe','pipe','pipe']});
    decisionChild.stdio[3].end('[]');let decisionError='';decisionChild.stderr.on('data',data=>decisionError+=data);
    assert.equal(await new Promise((resolve,reject)=>{decisionChild.on('error',reject);decisionChild.on('close',resolve)}),0,decisionError);
    assert.deepEqual(effects.slice(beforeDecision),['/no'],name+' must read the saved false decision');
    const missingEnv={...process.env,MINIPERF_RUNTIME_PORT:new URL(decisionHost.origin).port,MINIPERF_RUNTIME_TOKEN:'test-token'};
    delete missingEnv.MINIPERF_RUNTIME_PROTOCOL;
    const missing=start(process.execPath,[decisionScript],{env:missingEnv,stdio:['ignore','ignore','ignore','pipe']});
    missing.stdio[3].end('[]');
    const count=decisionHost.requests.length;
    assert.notEqual(await new Promise((resolve,reject)=>{missing.on('error',reject);missing.on('close',resolve)}),0);
    assert.equal(decisionHost.requests.length,count,'missing protocol must fail before handshake');
  }
  const playwrightOpts={origin,runtimeModule:pathToFileURL(resolve('dist/journey/runtime.js')).href,playwrightModule:pathToFileURL(require.resolve('playwright-core')).href,trustTools:true};
  const runPlaywright=async(name,steps)=>{
    const caseHost=await startControlHost([true],{token:'test-token'});t.after(()=>caseHost.close());
    const file=join(root,name+'.mjs');await writeFile(file,playwrightControlExport(steps,playwrightOpts));
    const child=start(process.execPath,[file],{env:{...process.env,MINIPERF_RUNTIME_PROTOCOL:'3',MINIPERF_RUNTIME_PORT:new URL(caseHost.origin).port,MINIPERF_RUNTIME_TOKEN:'test-token',MINIPERF_TEST_CHROME:process.env.MINIPERF_TEST_CHROME||'/usr/bin/google-chrome'},stdio:['ignore','pipe','pipe','pipe']});
    child.stdio[3].end('[]');let error='';child.stderr.on('data',data=>error+=data);
    const exit=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',resolve)});return {exit,error,requests:caseHost.requests};
  };
  const popupCase=await runPlaywright('transient-popup',[{go:'/'},{scriptEval:"const p=window.open('/popup');p.close()"},{if:{ai:'Ready?'},then:[{click:'#yes'}]}]);
  assert.notEqual(popupCase.exit,0,popupCase.error);
  assert.match(popupCase.error,/Error\]?: RUNTIME_AI_TARGET_CHANGED/);
  assert.ok(popupCase.requests.some(frame=>frame.kind==='handshake'));
  assert.equal(popupCase.requests.some(frame=>frame.kind==='observation'),false);
  const timeoutCase=await runPlaywright('script-timeout',[{go:'/'},{if:{ai:'Ready?'},then:[{scriptEval:'return new Promise(()=>{})'}]}]);
  assert.notEqual(timeoutCase.exit,0,timeoutCase.error);
  assert.match(timeoutCase.error,/Error: RUNTIME_AI_TIMEOUT/);
  assert.deepEqual(timeoutCase.requests.map(frame=>frame.kind),['handshake','visit-start','observation','acknowledgement','terminal']);
  assert.equal(timeoutCase.requests.at(-1).outcome,'operational_failure');
  effects.splice(effectsBeforeNodeRegressions);
  const k6Env=host=>({...process.env,MINIPERF_RUNTIME_PROTOCOL:'3',MINIPERF_RUNTIME_PORT:new URL(host.origin).port,
    MINIPERF_RUNTIME_TOKEN:'test-token',K6_BROWSER_EXECUTABLE_PATH:process.env.MINIPERF_TEST_CHROME||'/usr/bin/google-chrome',
    K6_BROWSER_ARGS:'no-sandbox'});
  const k6Host=await startControlHost([false],{token:'test-token'});t.after(()=>k6Host.close());
  const k6Script=join(root,'k6.js'),k6Output=join(root,'k6.json');
  await writeFile(k6Script,k6BrowserControlExport([{go:'/k6'},{if:{ai:'Available?'},then:[{click:'#yes'}],else:[{click:'#no'}]}],{origin,user:4,iteration:3,captureMode:'page'}));
  const secretPath=join(root,'secrets');const secretFile=await open(secretPath,'wx',0o600);await unlink(secretPath);await secretFile.writeFile('[]');
  const k6=start(process.env.MINIPERF_K6_PATH||'k6',['run','--out','json='+k6Output,k6Script],{env:k6Env(k6Host),stdio:['ignore','pipe','pipe',secretFile.fd]});
  await secretFile.close();
  let k6Error='',k6OutputText='';k6.stderr.on('data',data=>k6Error+=data);k6.stdout.on('data',data=>k6OutputText+=data);
  const k6Exit=await new Promise((resolve,reject)=>{k6.on('error',reject);k6.on('close',resolve)});
  const rawMetrics=await readFile(k6Output,'utf8').catch(()=> '');
  const events=rawMetrics.trim()?rawMetrics.trim().split('\n').map(line=>JSON.parse(line)):[];
  const browserPoint=events.find(event=>event.type==='Point'&&event.metric==='browser_http_req_duration');
  if(browserPoint){const copy=structuredClone(browserPoint);if(copy.data?.tags?.url)copy.data.tags.url='<synthetic>';console.log('Real k6 browser point:',JSON.stringify(copy));}
  assert.equal(k6Exit,0,k6Error);
  assert.deepEqual(k6Host.requests.map(frame=>frame.kind),['handshake','visit-start','observation','acknowledgement','terminal'],k6OutputText+'\n'+k6Error);
  assert.deepEqual(effects,['/no','/yes','/no','/no']);
  const visit=k6Host.requests.find(frame=>frame.kind==='visit-start');assert.equal(visit.user,4);assert.equal(visit.iteration,3);
  const k6Observation=k6Host.requests.find(frame=>frame.kind==='observation');
  assert.match(k6Observation.observationId,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  const k6Evidence=k6Observation.evidence;
  assert.ok(!JSON.stringify(k6Evidence).includes('private'));
  const k6Png=PNG.sync.read(Buffer.from(k6Evidence.pngBase64,'base64'));
  assert.ok(k6Png.width>0&&k6Png.height>0);
  const internal=events.filter(event=>event.type==='Point'&&event.metric==='http_req_duration');
  assert.ok(internal.length>0&&internal.every(event=>event.data.tags.miniperf_internal==='runtime'));
  const parser=new K6Results(),samples=[];for(const event of events)parser.json(event,0);await parser.flush(sample=>{samples.push(sample)},true);
  assert.equal(samples.length,0,'tagged runtime HTTP points must not become application samples');
  const loops=await startControlHost([false,true,true,false,false,true,false,'ready'],{token:'test-token'});t.after(()=>loops.close());
  const loopScript=join(root,'k6-loops.js');
  await writeFile(loopScript,k6BrowserControlExport([{go:'/k6'},
    {waitFor:{ai:'Ready?',maxAttempts:2,timeout:'20s',interval:'1ms'}},
    {while:{ai:'Continue?'},maxAttempts:2,timeout:'20s',interval:'1ms',steps:[{click:'#yes'}]},
    {repeat:2,until:{ai:'Done?'},timeout:'20s',interval:'1ms',steps:[{click:'#yes'}]},
    {decide:{ai:'Buy?'},save:'ready'},
    {if:'${ready}',then:[{click:'#yes'}],else:[{click:'#no'}]},
    {decide:{ai:'Status?',choices:['ready','pending']},save:'status'},
    {if:'${status} == "ready"',then:[{click:'#yes'}],else:[{click:'#no'}]}
  ],{origin,user:4,iteration:3}));
  const loopSecret=join(root,'loop-secrets');const loopFile=await open(loopSecret,'wx',0o600);await unlink(loopSecret);await loopFile.writeFile('[]');
  const loopChild=start(process.env.MINIPERF_K6_PATH||'k6',['run',loopScript],{env:k6Env(loops),stdio:['ignore','pipe','pipe',loopFile.fd]});await loopFile.close();
  let loopError='';loopChild.stderr.on('data',data=>loopError+=data);
  assert.equal(await new Promise((resolve,reject)=>{loopChild.on('error',reject);loopChild.on('close',resolve)}),0,loopError);
  assert.deepEqual(effects,['/no','/yes','/no','/no','/yes','/yes','/yes','/no','/yes']);
  assert.deepEqual(loops.requests.filter(frame=>frame.kind==='observation').map(frame=>frame.attempt),[1,2,1,2,1,2,1,1]);
  assert.deepEqual(loops.requests.filter(frame=>frame.kind==='terminal').map(frame=>frame.bodyCount),[0,1,2,0,0]);
  const blocked=await startControlHost([true],{token:'test-token'});t.after(()=>blocked.close());
  const beforeBlocked=navigations,blockedPath=join(root,'blocked-secrets');const blockedFile=await open(blockedPath,'wx',0o600);await unlink(blockedPath);await blockedFile.writeFile(JSON.stringify(['private']));
  const blockedChild=start(process.env.MINIPERF_K6_PATH||'k6',['run',k6Script],{env:k6Env(blocked),stdio:['ignore','ignore','ignore',blockedFile.fd]});await blockedFile.close();
  assert.notEqual(await new Promise((resolve,reject)=>{blockedChild.on('error',reject);blockedChild.on('close',resolve)}),0);
  assert.equal(navigations,beforeBlocked);assert.equal(blocked.requests.length,0);
  const oldK6=await startControlHost([],{token:'test-token',reply:(frame,response)=>frame.kind==='handshake'?{schemaVersion:2,kind:'acknowledgement'}:response});t.after(()=>oldK6.close());
  const oldFdPath=join(root,'old-fd');const oldFile=await open(oldFdPath,'wx',0o600);await unlink(oldFdPath);await oldFile.writeFile('[]');
  const oldChild=start(process.env.MINIPERF_K6_PATH||'k6',['run',k6Script],{env:k6Env(oldK6),stdio:['ignore','ignore','ignore',oldFile.fd]});await oldFile.close();
  assert.notEqual(await new Promise((resolve,reject)=>{oldChild.on('error',reject);oldChild.on('close',resolve)}),0);
  assert.deepEqual(oldK6.requests.map(frame=>frame.kind),['handshake']);
  assert.equal(navigations,beforeBlocked,'k6 v2 handshake must fail before navigation');
  const staleK6=await startControlHost([true],{token:'test-token',reply:(frame,response)=>frame.kind==='observation'?{...response,observationId:'stale'}:response});t.after(()=>staleK6.close());
  const staleFdPath=join(root,'stale-fd');const staleFile=await open(staleFdPath,'wx',0o600);await unlink(staleFdPath);await staleFile.writeFile('[]');
  const staleK6Child=start(process.env.MINIPERF_K6_PATH||'k6',['run',k6Script],{env:k6Env(staleK6),stdio:['ignore','pipe','pipe',staleFile.fd]});await staleFile.close();
  let staleError='';staleK6Child.stderr.on('data',data=>staleError+=data);
  const beforeEffects=effects.length;
  const staleExit=await new Promise((resolve,reject)=>{staleK6Child.on('error',reject);staleK6Child.on('close',resolve)});
  assert.notEqual(staleExit,0,staleError+' frames '+JSON.stringify(staleK6.requests.map(row=>({kind:row.kind,outcome:row.outcome}))));
  assert.equal(effects.length,beforeEffects,'stale k6 decision must not dispatch a branch');
  assert.equal(staleK6.requests.at(-1).outcome,'operational_failure');
  const exhausted=await startControlHost([false,false,false],{token:'test-token'});t.after(()=>exhausted.close());
  const exhaustionScript=join(root,'k6-exhausted.js');await writeFile(exhaustionScript,k6BrowserControlExport([{go:'/k6'},
    {while:{ai:'Continue?'},maxAttempts:2,timeout:'20s',interval:'1ms',steps:[{click:'#yes'}]},
    {waitFor:{ai:'Ready?',maxAttempts:2,timeout:'20s',interval:'1ms'}}, {click:'#yes'}],{origin}));
  const exhaustionPath=join(root,'exhaustion-fd');const exhaustionFile=await open(exhaustionPath,'wx',0o600);await unlink(exhaustionPath);await exhaustionFile.writeFile('[]');
  const exhaustionChild=start(process.env.MINIPERF_K6_PATH||'k6',['run',exhaustionScript],{env:k6Env(exhausted),stdio:['ignore','pipe','pipe',exhaustionFile.fd]});await exhaustionFile.close();
  const effectsBeforeExhaustion=effects.length;
  assert.notEqual(await new Promise((resolve,reject)=>{exhaustionChild.on('error',reject);exhaustionChild.on('close',resolve)}),0);
  assert.equal(effects.length,effectsBeforeExhaustion);
  assert.deepEqual(exhausted.requests.filter(frame=>frame.kind==='terminal').map(frame=>({outcome:frame.outcome,skippedSlots:frame.skippedSlots})),[
    {outcome:'passed',skippedSlots:['steps']},{outcome:'operational_failure',skippedSlots:[]}]);
  assert.deepEqual(exhausted.requests.filter(frame=>frame.kind==='observation').map(frame=>frame.attempt),[1,1,2]);


  const maskedHost=await startControlHost([true],{token:'test-token'});t.after(()=>maskedHost.close());
  const maskedScript=join(root,'k6-masked.js');await writeFile(maskedScript,k6BrowserControlExport([{go:'/k6-mask'},{if:{ai:'Ready?'},then:[{click:'#yes'}]}],{origin,captureMode:'page'}));
  const maskPath=join(root,'mask-secrets');const maskFile=await open(maskPath,'wx',0o600);await unlink(maskPath);await maskFile.writeFile('[]');
  const maskedChild=start(process.env.MINIPERF_K6_PATH||'k6',['run',maskedScript],{env:k6Env(maskedHost),stdio:['ignore','pipe','pipe',maskFile.fd]});await maskFile.close();
  let maskedError='';maskedChild.stderr.on('data',data=>maskedError+=data);
  assert.equal(await new Promise((resolve,reject)=>{maskedChild.on('error',reject);maskedChild.on('close',resolve)}),0,maskedError);
  const maskedEvidence=maskedHost.requests.find(frame=>frame.kind==='observation').evidence;
  assert.ok(maskedEvidence.maskBounds.length>0);
  const maskedPng=PNG.sync.read(Buffer.from(maskedEvidence.pngBase64,'base64'));
  const maskedPixel=(15*maskedPng.width+20)*4;assert.deepEqual([...maskedPng.data.subarray(maskedPixel,maskedPixel+3)],[0,0,0]);
  const beforeUnsupported=navigations;
  for(const unsupported of [{switchFrame:'iframe'},{openWindow:'/popup'}])
    assert.throws(()=>k6BrowserControlExport([{go:'/k6'},{if:{ai:'Ready?'},then:[{click:'#yes'}],else:[unsupported]}],{origin}),/unsupported/i);
  assert.equal(navigations,beforeUnsupported,'unsupported scope must fail during export');
  let caseNumber=0;
  const runK6Case=async(steps,host,options={})=>{
    const id=++caseNumber,file=join(root,'case-'+id+'.js'),fdPath=join(root,'case-'+id+'.secret');
    await writeFile(file,k6BrowserControlExport(steps,{origin,...options}));
    const fd=await open(fdPath,'wx',0o600);await unlink(fdPath);await fd.writeFile('[]');
    const child=start(process.env.MINIPERF_K6_PATH||'k6',['run',file],{env:k6Env(host),stdio:['ignore','pipe','pipe',fd.fd]});await fd.close();
    let error='';child.stderr.on('data',data=>error+=data);
    const exit=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',resolve)});return {exit,error};
  };
  const popupHost=await startControlHost([true],{token:'test-token'});t.after(()=>popupHost.close());
  const beforePopup=effects.length;
  const popup=await runK6Case([{go:'/k6-popup'},{click:'#open'},{if:{ai:'Ready?'},then:[{click:'#yes'}]}],popupHost);
  assert.notEqual(popup.exit,0,popup.error);
  assert.equal(effects.length,beforePopup,'popup must prevent later branch effects');
  assert.equal(popupHost.requests.some(frame=>frame.kind==='observation'),false);
  const redirectHost=await startControlHost([true],{token:'test-token'});t.after(()=>redirectHost.close());
  const redirect=await runK6Case([{go:'/redirect'},{if:{ai:'Ready?'},then:[{click:'#yes'}]}],redirectHost);
  assert.notEqual(redirect.exit,0,redirect.error);assert.ok(externalHits>0);
  assert.deepEqual(redirectHost.requests.map(frame=>frame.kind),['handshake']);
  const changingHost=await startControlHost([true],{token:'test-token'});t.after(()=>changingHost.close());
  let changeDelivered=false;
  const changingProxy=createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);const body=Buffer.concat(chunks);
    const request=JSON.parse(body.toString());
    const response=await fetch(changingHost.origin+'/v3/control',{method:'POST',headers:{authorization:'Bearer test-token','content-type':'application/json'},body});
    const result=await response.text();
    if(request.kind==='observation'){
      if(!changeGate){res.writeHead(500).end();return;}
      changeDelivered=true;changeGate.end('changed');changeGate=undefined;
      await new Promise(resolve=>setTimeout(resolve,300));
    }
    res.writeHead(response.status,{'content-type':'application/json'}).end(result);
  });
  await new Promise(resolve=>changingProxy.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>changingProxy.close(resolve)));
  const changingOrigin={origin:`http://127.0.0.1:${changingProxy.address().port}`};
  const beforeChange=effects.length;
  const changed=await runK6Case([{go:'/k6-changing'},{if:{ai:'Ready?'},then:[{click:'#yes'}]}],changingOrigin);
  assert.ok(changeDelivered,'test must deliver the page mutation after observation');
  assert.notEqual(changed.exit,0,changed.error);
  assert.equal(effects.length,beforeChange,'changed viewport must prevent the selected branch');
  assert.deepEqual(changingHost.requests.map(frame=>frame.kind),['handshake','visit-start','observation','terminal']);
  assert.equal(changingHost.requests.at(-1).outcome,'operational_failure');
  assert.equal(changingHost.requests.at(-1).staleObservationId,changingHost.requests[2].observationId);

  const verifiedHost=await startControlHost([false],{token:'test-token'});t.after(()=>verifiedHost.close());
  const verified=await runK6Case([{go:'/k6'},{if:{ai:'Ready?'},then:[{click:'#yes'}],else:[{click:'#no'}]}],verifiedHost,{captureMode:'host'});
  assert.equal(verified.exit,0,verified.error);
  assert.deepEqual(verifiedHost.requests.find(frame=>frame.kind==='observation').evidence,{kind:'capture'});



});

test('k6 browser points retain status and timing without exposing page URLs',()=>{
  const point={type:'Point',metric:'browser_http_req_duration',data:{time:'2026-12-19T20:35:58.105464128Z',value:7.624,tags:{from_cache:'false',from_prefetch_cache:'false',from_service_worker:'false',group:'',method:'GET',proto:'http/1.1',scenario:'browser',status:'200',url:'http://127.0.0.1:33507/'}}};
  assert.deepEqual(k6BrowserRequest(point),{timestampMs:Date.parse(point.data.time),elapsedMs:7.624,label:'browser',passed:true});
  assert.equal(k6BrowserRequest({...point,data:{...point.data,tags:{...point.data.tags,status:'503'}}}).passed,false);
  assert.equal(k6BrowserRequest({...point,data:{...point.data,tags:{...point.data.tags,status:''}}}),undefined);
  assert.equal(k6BrowserRequest({...point,metric:'http_req_duration'}),undefined);
});

test('v3 host accepts a stale page only on the failed final frame for that observation', async t => {
  const host = await startControlHost([true, true]);
  t.after(host.close);
  const send = async (kind, fields) => (await fetch(host.origin, {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({schemaVersion:3,kind,...fields})})).status;
  const visitId = 'v1', observationId = 'e65c20af-3509-453d-8fe1-647dc795a409';
  assert.equal(await send('handshake',{capability:'aiControlV1'}),200);
  assert.equal(await send('visit-start',{visitId,nodeId:'n',path:'steps[0]',user:1,iteration:1,loop:[]}),200);
  assert.equal(await send('observation',{visitId,observationId,attempt:1,evidence:{kind:'capture'}}),200);
  const terminal = {visitId,observationId,staleObservationId:observationId,outcome:'operational_failure',bodyCount:0,skippedSlots:['then']};
  assert.equal(await send('terminal',{...terminal,extra:true}),400);
  assert.equal(await send('terminal',{...terminal,outcome:'passed'}),409);
  assert.equal(await send('terminal',{...terminal,staleObservationId:'4da9dd52-acc6-497c-aa5d-f3e0c36974cd'}),409);
  assert.equal(await send('terminal',terminal),200);
  assert.equal(await send('terminal',terminal),409);
  const api = {visitId:'api',observationId:'7c38450b-3b1a-47eb-b428-0ca1c6a9cdbf'};
  assert.equal(await send('visit-start',{visitId:api.visitId,nodeId:'n',path:'steps[1]',user:1,iteration:1,loop:[]}),200);
  assert.equal(await send('observation',{...api,attempt:1,evidence:{status:202,body:'pending'}}),200);
  assert.equal(await send('terminal',{...terminal,...api,staleObservationId:api.observationId}),409);
});
