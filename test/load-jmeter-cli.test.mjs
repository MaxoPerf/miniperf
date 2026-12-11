import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer as httpServer} from 'node:http';
import {connect} from 'node:net';
import {spawn} from 'node:child_process';
import {once} from 'node:events';

async function call(path,payload) {return await new Promise((resolve,reject)=>{let buf='';const s=connect(path);s.on('connect',()=>s.write(JSON.stringify(payload)+'\n'));s.on('data',x=>buf+=x);s.on('end',()=>resolve(JSON.parse(buf)));s.on('error',reject);});}
async function until(fn,timeout=30000) {const end=Date.now()+timeout;while(Date.now()<end){const x=await fn();if(x)return x;await new Promise(r=>setTimeout(r,25));}throw new Error('Timed out waiting for native effect');}

test('CLI IPC increases real generated JMeter workers and target observes additional held request', {skip:!(process.env.MINIPERF_JMETER_PATH && process.env.MINIPERF_JMETER_PLUGINS && process.env.JAVA_HOME) && 'set JMeter, plugin directory, and Java home'}, async t=>{
 const dir=await mkdtemp(join(tmpdir(),'load-ipc-')); t.after(()=>rm(dir,{recursive:true,force:true}));
 let active=0, interrupted=0; const pending=[];
 const target=httpServer((_req,res)=>{active++;let ended=false;pending.push(()=>{if(!ended){ended=true;active--;res.end('ok');}});res.on('close',()=>{if(!ended){ended=true;active--;interrupted++;}});});
 target.listen(0,'127.0.0.1');await once(target,'listening');t.after(()=>{pending.forEach(fn=>fn());target.closeAllConnections();target.close();});
 const config=join(dir,'config.json'),socket=join(dir,'control.sock'),token='local-control-secret-fixture';
 await writeFile(config,JSON.stringify({settings:{'artifacts-dir':join(dir,'artifacts'),captureErrorBodies:false},execution:{executor:'jmeter',scenario:'checkout',concurrency:1,'hold-for':'20s','live-control':{'max-vus':3,'plugins-dir':process.env.MINIPERF_JMETER_PLUGINS}},scenarios:{checkout:{requests:[`http://127.0.0.1:${target.address().port}/held`]}}}));
 const child=spawn(process.execPath,['dist/cli.js','--no-system-configs','--quiet',config],{cwd:process.cwd(),env:{...process.env,HOME:dir,MINIPERF_CONTROL_SOCKET:socket,MINIPERF_CONTROL_TOKEN:token,MINIPERF_CONTROL_RUN_ID:'run-fixture',MAXOPERF_RUNNER_ID:'runner-fixture'},stdio:['ignore','pipe','pipe']});
 let logs='';child.stdout.on('data',x=>logs+=x);child.stderr.on('data',x=>logs+=x);t.after(async()=>{if(child.exitCode===null && child.signalCode===null){child.kill('SIGINT');await once(child,'close');}});
 const actor=await until(async()=>{if(child.exitCode!==null)throw new Error(`CLI ended: ${logs}`);try{return (await call(socket,{id:'targets',token,op:'targets'})).targets?.find(x=>x.actorId==='jmeter:1' && x.revision===0);}catch{return undefined;}});
 await until(()=>active===1);
 assert.deepEqual(actor.capabilities,[{kind:'concurrency',unit:'virtual-users',direction:'increase-only'}]);
 assert.equal(actor.observed.active,1);
 const cmd={runId:'run-fixture',sessionId:actor.sessionId,revision:1,previousRevision:0,correlationId:'scale-1',kind:'concurrency',unit:'virtual-users',target:2};
 const receipt=await call(socket,{id:'scale',token,op:'command',actorId:actor.actorId,command:cmd});
 assert.equal(receipt.receipt.status,'applied');await until(()=>active===2);
 const live=(await call(socket,{id:'after',token,op:'targets'})).targets.find(x=>x.actorId===actor.actorId);
 assert.equal(live.observed.active,2); assert.equal(live.revision,1);
 assert.equal(interrupted,0);
 const shrink=await call(socket,{id:'shrink',token,op:'command',actorId:actor.actorId,command:{...cmd,revision:2,previousRevision:1,correlationId:'scale-2',target:1}});
 assert.equal(shrink.receipt.status,'rejected');assert.equal(interrupted,0);
 const second=await call(socket,{id:'grow-again',token,op:'command',actorId:actor.actorId,command:{...cmd,revision:3,previousRevision:2,correlationId:'scale-3',target:3}});
 assert.equal(second.receipt.status,'applied');await until(()=>active===3);assert.equal(interrupted,0);
 pending.forEach(fn=>fn());child.kill('SIGINT');await once(child,'close');
 const files=await import('node:fs/promises').then(fs=>fs.readdir(join(dir,'artifacts'),{recursive:true}));
 const result=files.find(name=>String(name).endsWith('samples.jtl'));assert.ok(result);
 const raw=await import('node:fs/promises').then(fs=>fs.readFile(join(dir,'artifacts',result),'utf8'));
 assert.ok(!raw.includes('control watcher'));
});

test('JMeter controlled plan refuses unverified plugin bytes before launching',async t=>{
 const {loadExecutors}=await import('../dist/executors/load.js'); const dir=await mkdtemp(join(tmpdir(),'jmeter-bad-plugin-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 await writeFile(join(dir,'casutg-3.1.1.jar'),'modified');await writeFile(join(dir,'cmn-0.6.jar'),'modified');
 const controller=new AbortController();let registered=false;
 const context={signal:controller.signal,emit:async()=>{},reportFailure:()=>{},registerControl:()=>{registered=true;}};
 const instance=await loadExecutors.jmeter.create({scenarioId:'s',scenario:{requests:['http://127.0.0.1:1/']},concurrency:1,'hold-for':'5s','live-control':{'max-vus':2,'plugins-dir':dir},artifactsDir:dir},context);
 await assert.rejects(instance.prepare(context),/unexpected digest/);assert.equal(registered,false);
});
