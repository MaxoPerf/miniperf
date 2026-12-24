// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, rm, readdir, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer as httpServer} from 'node:http';
import {connect} from 'node:net';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
async function call(path,payload){return await new Promise((resolve,reject)=>{let buf='';const s=connect(path);s.on('connect',()=>s.write(JSON.stringify(payload)+'\n'));s.on('data',x=>buf+=x);s.on('end',()=>resolve(JSON.parse(buf)));s.on('error',reject);});}
async function until(fn,timeout=20000){const end=Date.now()+timeout;while(Date.now()<end){const x=await fn();if(x)return x;await new Promise(r=>setTimeout(r,25));}throw Error('Timed out waiting for native effect');}

// feature: workloadKeys/cohort-control workloadKeys/max-vus
test('CLI generated k6 cohort drains one held worker and preserves remaining worker session', {skip:!process.env.MINIPERF_K6_PATH && 'set MINIPERF_K6_PATH to real k6'}, async t=>{
 const dir=await mkdtemp(join(tmpdir(),'cohort-k6-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 let interrupted=0; const requests=[];let cookieId=0;
 const target=httpServer((req,res)=>{const entry={cookie:req.headers.cookie ?? '',released:false,release(){if(!entry.released){entry.released=true;if(!entry.cookie)res.setHeader('Set-Cookie',`sid=${++cookieId}; Path=/`);res.end('ok');}}};requests.push(entry);res.on('close',()=>{if(!entry.released)interrupted++;});});
 target.listen(0,'127.0.0.1');await once(target,'listening');t.after(()=>{requests.forEach(x=>x.release());target.closeAllConnections();target.close();});
 const config=join(dir,'config.json'),socket=join(dir,'control.sock'),token='cohort-control-secret';
 const xml=join(dir,'artifacts','criteria.xml');
 const criteria=[...['<','>'].map(condition=>({tier:'transaction',subject:'rc200',label:'held',condition,threshold:5})),
   {tier:'request',subject:'hits',condition:'=',threshold:0}];
 await writeFile(config,JSON.stringify({settings:{'artifacts-dir':join(dir,'artifacts'),captureErrorBodies:false},reporting:[{module:'passfail',criteria},{module:'junit-xml','data-source':'pass-fail',filename:xml}],execution:{executor:'k6',scenario:'checkout',concurrency:2,iterations:5,'cohort-control':{'max-vus':3}},scenarios:{checkout:{requests:[{url:`http://127.0.0.1:${target.address().port}/held`,label:'held'}]}}}));
 const child=spawn(process.execPath,['dist/cli.js','--no-system-configs','--quiet',config],{cwd:process.cwd(),env:{...process.env,HOME:dir,MINIPERF_CONTROL_SOCKET:socket,MINIPERF_CONTROL_TOKEN:token,MINIPERF_CONTROL_RUN_ID:'run-cohort',MAXOPERF_RUNNER_ID:'runner-cohort'},stdio:['ignore','pipe','pipe']});
 let logs='';child.stdout.on('data',x=>logs+=x);child.stderr.on('data',x=>logs+=x);t.after(async()=>{if(child.exitCode===null && child.signalCode===null){child.kill('SIGINT');await once(child,'close');}});
 const actor=await until(async()=>{if(child.exitCode!==null)throw Error('CLI exited: '+logs);try{return (await call(socket,{id:'targets',token,op:'targets'})).targets?.find(x=>x.actorId==='k6:1' && x.observed?.workers?.length===2);}catch{return undefined;}});
 await until(()=>requests.length===2);
 const childrenFile=`/proc/${child.pid}/task/${child.pid}/children`;
 const children=async()=>process.platform==='linux' ? (await readFile(childrenFile,'utf8')).trim().split(/\s+/).filter(Boolean) : [];
 const pids=await children(); if(process.platform==='linux')assert.equal(pids.length,2);
 const initialIds=actor.observed.workers.map(w=>w.id);assert.equal(new Set(initialIds).size,2);
 const command={runId:'run-cohort',sessionId:actor.sessionId,revision:1,previousRevision:0,correlationId:'shrink',kind:'concurrency',target:1,deadlineMs:10000};
 let completed=false;const shrink=call(socket,{id:'shrink',token,op:'command',actorId:actor.actorId,command}).then(x=>{completed=true;return x;});
 await new Promise(r=>setTimeout(r,200));assert.equal(completed,false);assert.equal(interrupted,0);
 requests.slice(0,2).forEach(x=>x.release()); const receipt=await shrink;assert.equal(receipt.receipt.status,'applied');
 assert.equal(receipt.receipt.observed.workers.length,1);assert.ok(initialIds.includes(receipt.receipt.observed.workers[0].id));assert.equal(interrupted,0);
 if(process.platform==='linux'){const remaining=await children();assert.equal(remaining.length,1);assert.ok(pids.includes(remaining[0]));}
 for(let n=3;n<=5;n++){await until(()=>requests.length>=n); assert.match(requests[n-1].cookie,/sid=/);requests[n-1].release();}
 const [code]=await once(child,'close');assert.equal(code,0,logs);assert.equal(interrupted,0);assert.equal(requests.length,5);
 const files=await readdir(join(dir,'artifacts')); const kpi=files.find(x=>x.startsWith('maxoperf-kpi')&&x.endsWith('.ldjson'));assert.ok(kpi);
 const rows=(await readFile(join(dir,'artifacts',kpi),'utf8')).trim().split('\n').map(JSON.parse);
 assert.equal(rows.filter(x=>x.label==='held'&&x.outcome==='passed').reduce((n,x)=>n+x.count,0),5);
 const report=await readFile(xml,'utf8');
 assert.equal((report.match(/Criterion data unavailable/g)??[]).length,1,report);
 assert.match(report,/<testcase classname="pass_fail" name="hits=0"><error message="Criterion data unavailable"/);
 assert.equal(report.includes('pass/fail criteria triggered'),false,report);
});

test('force stop interrupts a held cohort iteration and reports the distinction', {skip:!process.env.MINIPERF_K6_PATH && 'set MINIPERF_K6_PATH to real k6'}, async t=>{
 const dir=await mkdtemp(join(tmpdir(),'cohort-k6-force-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 let active=0, interrupted=0; const target=httpServer((_req,res)=>{active++;res.on('close',()=>{active--;interrupted++;});}); target.listen(0,'127.0.0.1');await once(target,'listening');t.after(()=>{target.closeAllConnections();target.close();});
 const config=join(dir,'config.json'),socket=join(dir,'control.sock'),token='cohort-control-secret';
 await writeFile(config,JSON.stringify({settings:{'artifacts-dir':join(dir,'artifacts'),captureErrorBodies:false},execution:{executor:'k6',scenario:'x',concurrency:1,iterations:3,'cohort-control':{'max-vus':2}},scenarios:{x:{requests:[`http://127.0.0.1:${target.address().port}/held`]}}}));
 const child=spawn(process.execPath,['dist/cli.js','--no-system-configs','--quiet',config],{env:{...process.env,HOME:dir,MINIPERF_CONTROL_SOCKET:socket,MINIPERF_CONTROL_TOKEN:token,MINIPERF_CONTROL_RUN_ID:'run-cohort',MAXOPERF_RUNNER_ID:'runner-cohort'},stdio:['ignore','pipe','pipe']});let logs='';child.stdout.on('data',x=>logs+=x);child.stderr.on('data',x=>logs+=x);t.after(async()=>{if(child.exitCode===null&&child.signalCode===null){child.kill('SIGINT');await once(child,'close');}});
 const actor=await until(async()=>{if(child.exitCode!==null)throw Error('CLI exited: '+logs);try{return (await call(socket,{id:'targets',token,op:'targets'})).targets?.find(x=>x.actorId==='k6:1'&&x.observed?.workers?.length===1);}catch{return undefined;}}); await until(()=>active===1);
 const cmd={runId:'run-cohort',sessionId:actor.sessionId,revision:1,previousRevision:0,correlationId:'stop',kind:'stop',mode:'force',deadlineMs:5000};
 const receipt=await call(socket,{id:'force',token,op:'command',actorId:actor.actorId,command:cmd});
 assert.equal(receipt.receipt.status,'applied'); assert.equal(receipt.receipt.observed.stopped,true);assert.equal(receipt.receipt.observed.failed,1);
 await until(()=>interrupted===1); assert.equal(active,0);
 await once(child,'close');
});

test('cohort emits actual native failure when target drops the connection', {skip:!process.env.MINIPERF_K6_PATH && 'set MINIPERF_K6_PATH to real k6',timeout:20000}, async t=>{
 const dir=await mkdtemp(join(tmpdir(),'cohort-k6-error-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const target=httpServer(req=>req.socket.destroy());target.listen(0,'127.0.0.1');await once(target,'listening');t.after(()=>{target.closeAllConnections();target.close();});
 const config=join(dir,'config.json');await writeFile(config,JSON.stringify({settings:{'artifacts-dir':join(dir,'artifacts'),captureErrorBodies:true},execution:{executor:'k6',scenario:'x',concurrency:1,iterations:1,'cohort-control':{'max-vus':1}},scenarios:{x:{requests:[{url:`http://127.0.0.1:${target.address().port}/drop`,label:'drop'}]}}}));
 const child=spawn(process.execPath,['dist/cli.js','--no-system-configs','--quiet',config],{env:{...process.env,HOME:dir},stdio:['ignore','pipe','pipe']});let logs='';child.stdout.on('data',x=>logs+=x);child.stderr.on('data',x=>logs+=x);t.after(async()=>{if(child.exitCode===null&&child.signalCode===null){child.kill('SIGINT');await once(child,'close');}});
 const [code]=await once(child,'close');assert.equal(code,0,logs);
 const files=await readdir(join(dir,'artifacts')); const kpi=files.find(x=>x.startsWith('maxoperf-kpi')&&x.endsWith('.ldjson'));assert.ok(kpi);
 const rows=(await readFile(join(dir,'artifacts',kpi),'utf8')).trim().split('\n').map(JSON.parse);
 assert.equal(rows.filter(x=>x.label==='drop'&&x.outcome==='failed_error_code').reduce((n,x)=>n+x.count,0),1);
 const evidence=JSON.parse(await readFile(join(dir,'artifacts',files.find(x=>x.startsWith('maxoperf-error-bodies.'))),'utf8'));
 const retained=evidence.filter(x=>x.role==='last_n');assert.equal(retained.length,1);
 assert.equal(retained[0].sample_label,'drop');assert.equal(retained[0].scenario_ref,'x');
 assert.equal(retained[0].response.status,null);assert.equal(retained[0].response.body_availability,'unavailable');
});

test('cohort emits redirect-chain native samples once per iteration', {skip:!process.env.MINIPERF_K6_PATH && 'set MINIPERF_K6_PATH to real k6'}, async t=>{
 const dir=await mkdtemp(join(tmpdir(),'cohort-k6-redirect-'));t.after(()=>rm(dir,{recursive:true,force:true}));let hits=0;
 const target=httpServer((req,res)=>{hits++;if(req.url==='/start'){res.writeHead(302,{Location:'/end'});res.end();}else res.end('ok');});target.listen(0,'127.0.0.1');await once(target,'listening');t.after(()=>{target.closeAllConnections();target.close();});
 const config=join(dir,'config.json');await writeFile(config,JSON.stringify({settings:{'artifacts-dir':join(dir,'artifacts'),captureErrorBodies:false},execution:{executor:'k6',scenario:'x',concurrency:1,iterations:2,'cohort-control':{'max-vus':1}},scenarios:{x:{requests:[{url:`http://127.0.0.1:${target.address().port}/start`,label:'redirect'}]}}}));
 const child=spawn(process.execPath,['dist/cli.js','--no-system-configs','--quiet',config],{env:{...process.env,HOME:dir},stdio:['ignore','pipe','pipe']});let logs='';child.stdout.on('data',x=>logs+=x);child.stderr.on('data',x=>logs+=x);t.after(async()=>{if(child.exitCode===null&&child.signalCode===null){child.kill('SIGINT');await once(child,'close');}});
 const [code]=await once(child,'close');assert.equal(code,0,logs);assert.equal(hits,4);
 const files=await readdir(join(dir,'artifacts')); const kpi=files.find(x=>x.startsWith('maxoperf-kpi')&&x.endsWith('.ldjson'));assert.ok(kpi);
 const rows=(await readFile(join(dir,'artifacts',kpi),'utf8')).trim().split('\n').map(JSON.parse);
 assert.equal(rows.filter(x=>x.label==='redirect'&&x.outcome==='passed').reduce((n,x)=>n+x.count,0),4);
});
