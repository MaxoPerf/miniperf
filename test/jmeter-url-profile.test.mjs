import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import test from 'node:test';
import {promisify} from 'node:util';

const exec=promisify(execFile);
const native=process.env.MINIPERF_JMETER_PATH && process.env.MINIPERF_URL_PLUGIN_CACHE;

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
    res.on('finish',()=>{call.finished=true;call.finishedMs=Date.now();if(call.held)holding=false;});
    res.on('close',()=>{active--;call.aborted=!call.finished;});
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
  const csv=(await readFile(join(nativeDir,'samples.jtl'),'utf8')).trim().split(/\r?\n/);
  const columns=csv.shift().split(',');
  const samples=csv.map(line=>Object.fromEntries(line.split(',').map((value,i)=>[columns[i],value])));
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
  assert.equal(samples.length,calls.length);
  assert.ok(calls.every(call=>call.finished && !call.aborted));
  assert.deepEqual(samples.map(row=>Number(row.responseMessage.slice(8))).sort((a,b)=>a-b),calls.map(c=>c.id));
  assert.ok(samples.every(row=>row.success==='true' && row.responseCode==='200'));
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
