// tier: e2e
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import test from 'node:test';
import {promisify} from 'node:util';
import {parseCsvRows} from '../dist/csv.js';

const exec=promisify(execFile);
const native=process.env.MINIPERF_JMETER_PATH && process.env.MINIPERF_URL_PLUGIN_CACHE;

async function nativeRows(dir) {
  const csv=await readFile(join(dir,'samples.jtl'),'utf8');
  const [columns,...rows]=parseCsvRows(csv,true,'native JTL');
  return rows.map(fields=>Object.fromEntries(columns.map((name,i)=>[name,fields[i]])));
}

function correlation(calls,samples,log) {
  const responses=new Set(),duplicates=[];
  for(const row of samples) {
    if(responses.has(row.responseMessage) && row.responseMessage?.startsWith('arrival-')) duplicates.push(row.responseMessage);
    responses.add(row.responseMessage);
  }
  const missing=calls.filter(call=>!responses.has('arrival-'+call.id));
  const failures=samples.filter(row=>row.success!=='true');
  const terminalEvents=log.split('\n').filter(line=>/stopping|interrupt|exception|error|thread finished/i.test(line)).slice(-20);
  return JSON.stringify({arrivals:calls.length,completed:calls.filter(c=>c.finished).length,
    aborted:calls.filter(c=>c.aborted).length,jtl:samples.length,missingCount:missing.length,missing:missing.slice(0,12),duplicates:duplicates.slice(0,12),lastArrival:calls.at(-1),
    failures:failures.slice(0,12).map(row=>({at:row.timeStamp,elapsed:row.elapsed,worker:row.threadName,url:row.URL,
      code:row.responseCode,message:row.responseMessage})),terminalEvents});
}

test('native JMeter runs the two-minute loopback URL profile and drains measured live HTTP requests', {
  timeout:195000, skip:!native,
},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'jmeter-url-profile-')),out=join(dir,'out');
  t.after(()=>rm(dir,{recursive:true,force:true}));
  // Per-response IDs correlate server completion with the native thread and JTL row.
  const calls=[];let active=0,peak=0,start,holding=false;
  const server=createServer((req,res)=>{
    const at=performance.now();start??=at;
    const seconds=(at-start)/1000,id=calls.length+1;
    const call={id,at:seconds,path:req.url,receivedMs:Date.now(),finished:false,aborted:false};
    calls.push(call);peak=Math.max(peak,++active);
    res.on('finish',()=>{call.finished=true;call.finishedMs=Date.now();call.status=res.statusCode;if(call.held)holding=false;});
    res.on('close',()=>{active--;call.closedMs=Date.now();call.aborted=!call.finished;});
    // Change the server capacity, independently of the client's target and scheduler.
    if (!holding && seconds>=4 && seconds<16 && req.url==='/a') {holding=true;call.held=true;}
    const ms=call.held ? 3500 : seconds<6 ? 800 : seconds<16 ? 2 : 400;
    setTimeout(()=>res.writeHead(200,'arrival-'+id).end('ok'),ms);
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const logger=join(dir,'logger.xml');
  await writeFile(logger,'<Configuration><Appenders><File name="log" fileName="${sys:jmeter.logfile:-jmeter.log}"><PatternLayout pattern="%d{UNIX_MILLIS} %level %c %msg%n"/></File></Appenders><Loggers><Root level="info"><AppenderRef ref="log"/></Root><Logger name="kg.apc.jmeter.timers" level="debug"/></Loggers></Configuration>');
  const cap=8;
  const cli=resolve('dist/cli.js');
  const args=[cli,base+'/a',base+'/b','-o','settings.artifacts-dir='+out,'-o','services.0.local.0.metrics=["cpu"]','-o','settings.captureErrorBodies=false',
    '-o','modules.jmeter.downloads-disabled=true','-o','modules.jmeter.cache-dir='+process.env.MINIPERF_URL_PLUGIN_CACHE,
    '-o','modules.jmeter.properties.concurrencyCap='+cap];
  await exec(process.execPath,args,{cwd:dir,timeout:180000,env:{...process.env,HOME:dir,
    JMETER_OPTS:(process.env.JMETER_OPTS??'')+' -Dlog4j.configurationFile='+logger}});
  const subdir=(await readdir(out)).find(name=>name.startsWith('jmeter-'));
  const nativeDir=join(out,subdir);
  const samples=await nativeRows(nativeDir);
  const log=await readFile(join(nativeDir,'jmeter.log'),'utf8');
  const rates=[...log.matchAll(/Second changed ([\d.]+) .*current rps: ([\d.]+) rps/g)].map(m=>({second:+m[1],rate:+m[2]}));
  const reductions=[...log.matchAll(/^(\d+) .*Need to change Throughput_Limiter_concurrency: (\d+)=>(\d+)/gm)]
    .map(m=>({time:+m[1],from:+m[2],to:+m[3]})).filter(change=>change.to<change.from);
  const exits=[...log.matchAll(/^(\d+) .*Thread finished: (Load-ThreadStarter \d+-\d+)/gm)].map(m=>({time:+m[1],worker:m[2]}));
  const last=calls.at(-1),workerCounts=[...new Set(samples.map(row=>Number(row.allThreads)))];
  const held=[];
  for(const change of reductions) {
    for(const call of calls.filter(c=>c.held && c.receivedMs<change.time && change.time<c.finishedMs)) {
      const row=samples.find(row=>row.responseMessage==='arrival-'+call.id);
      const worker=row?.threadName;
      const next=samples.slice(samples.indexOf(row)+1).find(r=>r.threadName===worker);
      held.push({change,worker,receivedMs:call.receivedMs,finishedMs:call.finishedMs,response:row?.responseMessage,
        path:call.path,nextPath:next && new URL(next.URL).pathname});
    }
  }
  const receipt={cap,duration:'2m',count:calls.length,jtl:samples.length,actualPeakHttp:peak,workerCounts,lastArrivalAfterSeconds:last.at,
    aborted:calls.filter(c=>c.aborted).length,reductions,held,workerExitsBeforeLastRequest:exits.filter(x=>x.time<last.receivedMs),
    nativeTimer:rates.filter(({second})=>[0,1,2,58,59,60,61,90,118,119,120].includes(second))};
  const diagnostics=correlation(calls,samples,log);
  assert.equal(samples.length,calls.length,diagnostics);
  assert.ok(calls.every(call=>call.finished && !call.aborted),diagnostics);
  assert.deepEqual(samples.map(row=>Number(row.responseMessage.slice(8))).sort((a,b)=>a-b),calls.map(c=>c.id),diagnostics);
  assert.ok(samples.every(row=>row.success==='true' && row.responseCode==='200'),diagnostics);
  assert.ok(peak>1 && peak<=cap);assert.ok(workerCounts.every(n=>n>=1 && n<=cap));
  assert.ok(last.at>=110 && last.at<=125,JSON.stringify(last));
  assert.ok(rates.some(({second,rate})=>second<60 && rate>=500));
  const plateau=rates.filter(({second})=>second>=62 && second<119);
  assert.ok(plateau.length>=54 && plateau.every(({rate})=>rate===plateau[0].rate && rate>=500));
  assert.ok(receipt.workerExitsBeforeLastRequest.length>0,JSON.stringify(reductions));
  assert.ok(held.some(c=>c.nextPath==='/b' && c.path==='/a'),JSON.stringify({reductions,held}));
  const inspection=JSON.parse((await exec(process.execPath,[cli,'inspect',out])).stdout);
  assert.equal(inspection.summary.count,calls.length);assert.equal(inspection.summary.outcomes.passed,calls.length);
  if(process.env.MINIPERF_URL_PROFILE_RECEIPT) {
    await writeFile(process.env.MINIPERF_URL_PROFILE_RECEIPT,JSON.stringify({...receipt,inspection:inspection.summary.outcomes},null,2)+'\n');
  }
});

test('native JMeter lets the concurrency group drain when the timer and group clocks differ', {
  timeout:60000,skip:!native,
},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'jmeter-url-cutoff-')),out=join(dir,'out'),calls=[];
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const server=createServer((req,res)=>{
    const call={id:calls.length+1,path:req.url,receivedMs:Date.now(),finished:false,aborted:false};
    calls.push(call);
    res.on('finish',()=>{call.finished=true;call.finishedMs=Date.now();call.status=res.statusCode;});
    res.on('close',()=>{call.aborted=!call.finished;call.closedMs=Date.now();});
    setTimeout(()=>res.writeHead(call.id===4?503:200,'arrival-'+call.id).end('ok'),call.id%4===0 ? 1900 : 95);
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const base='http://127.0.0.1:'+server.address().port,cli=resolve('dist/cli.js');
  const args=[cli,base+'/a',base+'/b','-o','execution.0.hold-for=8s','-o','modules.jmeter.properties.concurrencyCap=8',
    '-o','settings.artifacts-dir='+out,'-o','services.0.local.0.metrics=["cpu"]','-o','settings.captureErrorBodies=false',
    '-o','modules.jmeter.cache-dir='+process.env.MINIPERF_URL_PLUGIN_CACHE,'-o','modules.jmeter.downloads-disabled=true'];
  // The CTG plugin exposes this scheduling offset in seconds. Its pacer starts on the first timer call.
  await exec(process.execPath,args,{cwd:dir,timeout:48000,env:{...process.env,HOME:dir,
    JMETER_OPTS:(process.env.JMETER_OPTS??'')+' -Ddynamic_tg.shift_rampup_start=6'}});
  const nativeDir=join(out,(await readdir(out)).find(name=>name.startsWith('jmeter-')));
  const samples=await nativeRows(nativeDir),log=await readFile(join(nativeDir,'jmeter.log'),'utf8');
  const diagnostic=correlation(calls,samples,log);
  assert.ok(calls.length>8 && calls.every(c=>c.finished && !c.aborted),diagnostic);
  assert.equal(samples.length,calls.length,diagnostic);
  assert.deepEqual(samples.map(row=>row.responseMessage).sort(),calls.map(c=>'arrival-'+c.id).sort(),diagnostic);
  assert.deepEqual(samples.filter(row=>row.success!=='true').map(row=>[row.responseMessage,row.responseCode]),[['arrival-4','503']],diagnostic);
  assert.doesNotMatch(log,/Stopping gracefuly threads of Thread Group/);
  const inspection=JSON.parse((await exec(process.execPath,[cli,'inspect',out])).stdout);
  assert.equal(inspection.summary.count,calls.length);assert.equal(inspection.summary.outcomes.failed_error_code,1);
});
