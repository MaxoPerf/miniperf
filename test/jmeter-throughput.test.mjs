// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {generatedTimer} from '../dist/executors/load/jmeter-throughput.js';

test('JMeter accepts decimal rates, preserves ramp and hold and rejects unsafe schedules',()=>{
  const plan=throughput=>generatedTimer({throughput,'ramp-up':'1s','hold-for':'3s'});
  assert.equal(plan(1.75),plan('1.75'));
  assert.match(plan(9),/>2.25<.*>9<.*>1<.*>9<.*>9<.*>3</);
  for (const rate of [null,false,'',0,Infinity,-1,'1.2abc',0.00001]) assert.throws(()=>plan(rate),/throughput/);
  assert.throws(()=>generatedTimer({throughput:1.75,'ramp-up':'250ms','hold-for':'1s'}),/whole seconds/);
  assert.throws(()=>generatedTimer({throughput:1}),/duration/);
});

test('native JMeter paces generated requests with a local decimal rate', {
  timeout:65000,skip:!(process.env.MINIPERF_JMETER_PATH && process.env.MINIPERF_URL_PLUGIN_CACHE) && 'requires pinned JMeter and timer cache',
}, async t=>{
  const dir=await mkdtemp(join(tmpdir(),'miniperf-rate-')),arrivals=[];
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const server=createServer((req,res)=>{arrivals.push(performance.now());res.end('ok');});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const out=join(dir,'out'),file=join(dir,'test.yaml');
  await writeFile(file,JSON.stringify({
    settings:{artifactsDir:out,captureErrorBodies:false},
    modules:{jmeter:{downloadsDisabled:true,cacheDir:process.env.MINIPERF_URL_PLUGIN_CACHE}},
    execution:[{executor:'jmeter',concurrency:1,throughput:{local:'1.75'},rampUp:'1s',holdFor:'4s',scenario:'x'}],
    scenarios:{x:{requests:['http://127.0.0.1:'+server.address().port+'/']}}
  }));
  await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'-n',file],{cwd:dir,timeout:45000,env:{...process.env,HOME:dir}});
  assert(arrivals.length>=4 && arrivals.length<=12,JSON.stringify(arrivals));
  assert(arrivals.at(-1)-arrivals[0]>=1500);
  const adapter=(await readdir(out)).find(name=>name.startsWith('jmeter-'));
  assert.match(await readFile(join(out,adapter,'generated.jmx'),'utf8'),/Throughput_Limiter.*>1.75</s);
  assert.equal((await readFile(join(out,adapter,'samples.jtl'),'utf8')).trim().split('\n').length,arrivals.length+1);
});
