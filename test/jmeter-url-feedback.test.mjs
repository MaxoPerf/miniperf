// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {expandShorthands} from '../dist/arguments.js';
import * as shorthand from '../dist/executors/load/jmeter-url-shorthand.js';

const run=promisify(execFile);
const bounded=(url,cap=2,hold='8s')=>{
  const {config}=expandShorthands([url]).generated[0];
  return {scenario:config.scenarios['linear-growth'],execution:{...config.execution[0],'hold-for':hold},settings:{properties:{...config.modules.jmeter.properties,concurrencyCap:cap}}};
};
function prepare(cfg){return shorthand.urlWorkload(cfg.scenario,cfg.execution,cfg.settings);}
test('accepted feedback configuration confines the HTTP source and validates duration and native properties',()=>{
  const cfg=bounded('http://127.0.0.1:8080/a');
  assert.equal(prepare(cfg).feedback.cap,2);
  assert.throws(()=>prepare(bounded('http://example.test/a')),/literal loopback/);
  assert.equal(prepare(bounded('http://127.0.0.1:8080/a',500,'2m')).feedback.cap,500);
  for (const invalid of [0,2.5,501,'2']) assert.throws(()=>prepare(bounded('http://127.0.0.1:8080/a',invalid)),/concurrencyCap/);
  assert.throws(()=>prepare(bounded('http://127.0.0.1:8080/a',4,'1500ms')),/whole-second/);
  assert.throws(()=>prepare({...cfg,settings:{properties:{throughput:600,concurrencyCap:1}}}),/initial throughput/);
  assert.throws(()=>prepare({...cfg,scenario:{...cfg.scenario,'retrieve-resources':true}}),/embedded resources/);
  assert.throws(()=>prepare({...cfg,execution:{...cfg.execution,concurrency:'${unknown}'}}),/supported feedback expressions/);
});
test('ordinary CLI lint retains the unexecuted default feedback profile',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'miniperf-feedback-inspect-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  let calls=0;
  const server=createServer((_req,res)=>{calls++;res.end();});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const out=join(dir,'out'),url='http://127.0.0.1:'+server.address().port+'/inspect';
  await run(process.execPath,[resolve('dist/cli.js'),url,'-lint','-o','settings.artifacts-dir='+out],{cwd:dir,env:{...process.env,HOME:dir},timeout:15000});
  const effective=JSON.parse(await readFile(join(out,'effective.json'),'utf8'));
  assert.equal(effective.execution[0]['hold-for'],'2m');assert.equal(effective.modules.jmeter.properties.concurrencyCap,500);
  assert.match(effective.execution[0].concurrency,/__tstFeedback/);assert.equal(calls,0);
});
test('real Groovy advances the ramp across the first-minute boundaries', {skip:!process.env.MINIPERF_JMETER_HOME || !process.env.JAVA_HOME},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'miniperf-native-ramp-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const probe=join(dir,'clock.groovy');
  await writeFile(probe,`def clock = 100000L
def props = new Properties()
props.setProperty('throughput','1')
def sample = { long millis ->
  def System = [currentTimeMillis:{ -> millis }]
  ${shorthand.urlFeedbackRamp}
  return props.getProperty('throughput')
}
println([0,0,1,2,59,60,61].collect { sample(clock+it*1000L) }.join(','))
`);
  const {stdout}=await run(join(process.env.JAVA_HOME,'bin','java'),['-cp',join(process.env.MINIPERF_JMETER_HOME,'lib','*'),'groovy.ui.GroovyMain',probe],{timeout:25000});
  assert.equal(stdout.trim(),'1,10,10,20,590,590,590');
});
test('native JMeter feedback changes measured timer state inside a bounded loopback run', {
  timeout:100000,skip:!(process.env.MINIPERF_JMETER_PATH && process.env.MINIPERF_URL_PLUGIN_CACHE),
},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'miniperf-local-feedback-')),out=join(dir,'out');
  t.after(()=>rm(dir,{recursive:true,force:true}));
  let active=0,peak=0;const arrivals=[];
  const server=createServer((req,res)=>{
    arrivals.push({path:req.url,connection:req.headers.connection,ts:Date.now()});peak=Math.max(peak,++active);
    res.on('close',()=>active--);
    setTimeout(()=>{if(req.url==='/two') res.writeHead(302,{location:'/redirect-target'});res.end('<img src="/embedded">');},90);
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const args=[resolve('dist/cli.js'),base+'/one',base+'/two','-o','services.0.local.0.metrics=["cpu"]','-o','settings.captureErrorBodies=false','-o','settings.artifacts-dir='+out,
    '-o','modules.jmeter.properties.concurrencyCap=2','-o','execution.0.hold-for=8s','-o','modules.jmeter.downloads-disabled=true','-o','modules.jmeter.cache-dir='+process.env.MINIPERF_URL_PLUGIN_CACHE];
  const result=await run(process.execPath,args,{cwd:dir,timeout:45000,env:{...process.env,HOME:dir}}).catch(e=>{throw new Error(e.stdout+e.stderr,{cause:e});});
  assert.match(result.stdout+result.stderr,/Completed/);
  const adapter=join(out,(await readdir(out)).find(name=>name.startsWith('jmeter-')));
  const xml=await readFile(join(adapter,'generated.jmx'),'utf8');
  assert.match(xml,/ConcurrencyThreadGroup/);assert.match(xml,/__tstFeedback/);
  assert.match(xml,/VariableThroughputTimer/);
  assert.ok(arrivals.length>5,JSON.stringify(arrivals));
  assert.equal(peak,2);assert.ok(arrivals.every(x=>['/one','/two'].includes(x.path)&&x.connection==='close'));
  const samples=(await readFile(join(adapter,'samples.jtl'),'utf8')).trim().split('\n');
  const workers=samples[0].trim().split(',').indexOf('allThreads');
  assert(workers>=0);assert.equal(samples.length-1,arrivals.length);
  // A slow first sample can finish after the second thread has already started.
  const observed=samples.slice(1).map(row=>Number(row.split(',')[workers]));
  assert.ok(observed.every(n=>n===1 || n===2));assert.equal(Math.max(...observed),2);
  const lifecycle=await readFile(join(adapter,'jmeter.log'),'utf8');
  const starts=[...lifecycle.matchAll(/Thread started: (Load-ThreadStarter \d+-\d+)/g)].map(match=>match[1]);
  assert.deepEqual(starts,['Load-ThreadStarter 1-1','Load-ThreadStarter 1-2']);
  // The second native process observes state published by TST itself, independent of the ramp writer.
  const sink='<JSR223PostProcessor guiclass="TestBeanGUI" testclass="JSR223PostProcessor" testname="observe plugin"><stringProp name="scriptLanguage">groovy</stringProp><stringProp name="script">log.info("NATIVE_TIMER target={} rps={} sent={}", props.get("throughput"), props.get("Throughput_Limiter_rps"), props.get("Throughput_Limiter_cntSent"))</stringProp></JSR223PostProcessor><hashTree/>';
  const probe=join(dir,'observer.jmx'),log=join(dir,'observer.log');
  const observedPlan=xml.replace(/(<\/HTTPSamplerProxy><hashTree>)/,'$1'+sink);
  assert.notEqual(observedPlan,xml);await writeFile(probe,observedPlan);
  await run(process.env.MINIPERF_JMETER_PATH,['-n','-t',probe,'-j',log,'-Lkg.apc.jmeter.timers.VariableThroughputTimer=DEBUG','-JconcurrencyCap=2','-Jthroughput=1','-Jsearch_paths='+join(adapter,'protocol-plugins')],{cwd:dir,timeout:40000});
  const report=await readFile(log,'utf8');
  const rows=[...report.matchAll(/NATIVE_TIMER target=([\d.]+) rps=([\d.]+) sent=([\d.]+)/g)].map(m=>m.slice(1).map(Number));
  assert.ok(rows.some(([target,,sent])=>target>=10 && sent>0),JSON.stringify(rows));
  assert.ok(rows.some(([target])=>target>rows[0][0]),JSON.stringify(rows));
  // TSTFeedback consumes and clears _rps. The timer logs the interval at publication,
  // so a postprocessor that runs later can legitimately see zero for that property.
  const nativeRates=[...report.matchAll(/current rps: ([\d.]+) rps/g)].map(m=>Number(m[1]));
  const positive=nativeRates.filter(rate=>rate>0);
  assert.ok(positive.some(rate=>rate>positive[0]),JSON.stringify(nativeRates));
  t.diagnostic(JSON.stringify({cliRequests:samples.length-1,peak,nativeRates,postprocessorRates:[...new Set(rows.map(r=>r[1]))],maxSent:Math.max(...rows.map(r=>r[2]))}));
});
