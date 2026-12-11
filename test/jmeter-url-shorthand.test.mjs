import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, readdir, rm} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {expandShorthands} from '../dist/arguments.js';

test('URL expansion preserves the reference feedback expression, ramp window and defaults',()=>{
  const {config}=expandShorthands(['http://127.0.0.1/a','http://127.0.0.1/b']).generated[0];
  const exec=config.execution[0], scenario=config.scenarios[exec.scenario];
  assert.equal(exec.concurrency,'${__tstFeedback(Throughput_Limiter,1,${__P(concurrencyCap,1)},2)}');
  assert.equal(exec.throughput,'${__P(throughput,600)}');assert.equal(exec['hold-for'],'2m');
  assert.deepEqual(config.modules.jmeter.properties,{throughput:1,concurrencyCap:500});
  assert.equal(scenario.keepalive,false);assert.equal(scenario['retrieve-resources'],false);assert.equal(scenario.timeout,'5s');
  assert.match(scenario.requests[0].jsr223[0]['script-text'],/now - started < 60/);
});
test('native JMeter executes positional URLs in order with fixed rate, fixed workers and short duration', {
  timeout:65000,skip:!(process.env.MINIPERF_JMETER_PATH && process.env.MINIPERF_URL_PLUGIN_CACHE) && 'requires pinned JMeter and offline throughput timer cache',
}, async t=>{
  const dir=await mkdtemp(join(tmpdir(),'miniperf-url-')),arrivals=[];
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const server=createServer((req,res)=>{
    arrivals.push({path:req.url,connection:req.headers.connection,ts:performance.now()});
    res.setHeader('content-type','text/html');res.end('<img src="/embedded">');
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const base='http://127.0.0.1:'+server.address().port,out=join(dir,'out');
  const args=[resolve('dist/cli.js'),'-n',base+'/one',base+'/two','-o','settings.default-executor=jmeter','-o','settings.captureErrorBodies=false','-o','settings.artifacts-dir='+out,
    '-o','execution.0.concurrency=1','--option','execution.0.throughput=2','-o','execution.0.hold-for=5s',
    '-o','modules.jmeter.downloads-disabled=true','-o','modules.jmeter.cache-dir='+process.env.MINIPERF_URL_PLUGIN_CACHE];
  const {stdout,stderr}=await promisify(execFile)(process.execPath,args,{cwd:dir,timeout:45000,env:{...process.env,HOME:dir}}).catch(error=>{throw new Error(error.stdout+error.stderr,{cause:error});});
  assert.match(stdout+stderr,/Completed/);
  assert(arrivals.length>=4 && arrivals.length<=12,JSON.stringify(arrivals));
  assert(arrivals.at(-1).ts-arrivals[0].ts>=1500);
  assert(arrivals.every((r,i)=>r.path===(i%2?'/two':'/one') && r.connection==='close'),JSON.stringify(arrivals));
  const adapter=(await readdir(out)).find(name=>name.startsWith('jmeter-'));
  const samples=(await readFile(join(out,adapter,'samples.jtl'),'utf8')).trim().split('\n');
  assert.equal(samples.length-1,arrivals.length);
  const jmx=await readFile(join(out,adapter,'generated.jmx'),'utf8');
  assert.match(jmx,/kg.apc.jmeter.timers.VariableThroughputTimer/);
  assert.match(jmx,/name="HTTPSampler.response_timeout">5000</);
});

test('fixed profiles leave authored actions and property-dependent requests to the regular compiler',async()=>{
  const {fixedUrlWorkload}=await import('../dist/executors/load/jmeter-url-shorthand.js');
  const {config}=expandShorthands(['http://127.0.0.1/a']).generated[0];
  const scenario=config.scenarios['linear-growth'], execution={...config.execution[0],concurrency:1,throughput:2};
  assert.throws(()=>fixedUrlWorkload(scenario,config.execution[0],config.modules.jmeter),/adaptive URL profile is unavailable/);
  assert.throws(()=>fixedUrlWorkload(scenario,{...execution,iterations:2},config.modules.jmeter),/hold-for/);
  assert.equal(fixedUrlWorkload({...scenario,headers:{'X-RPS':'${__P(throughput)}'}},execution,config.modules.jmeter),undefined);
  assert.equal(fixedUrlWorkload({...scenario,requests:[{action:'pause','pause-duration':1},...scenario.requests.slice(1)]},execution,config.modules.jmeter),undefined);
});
