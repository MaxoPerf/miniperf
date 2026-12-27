// tier: e2e
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {installPackedCli,startLoggingServer} from './support/packed-cli.mjs';

const {MINIPERF_K6_PATH:k6,MINIPERF_LOCUST_PATH:locust,MINIPERF_JMETER_PATH:jmeter,JAVA_HOME:java,MINIPERF_URL_PLUGIN_CACHE:plugins}=process.env;
const body='x'.repeat(2000);

async function setup(t,respond) {
  const cli=await installPackedCli();
  const server=await startLoggingServer(respond);
  const cwd=await mkdtemp(join(tmpdir(),'packed-load-'));
  t.after(()=>{server.close();cli.remove();return rm(cwd,{recursive:true,force:true});});
  return {cli,server,cwd};
}
async function execute({cli,cwd},plan,env) {
  await writeFile(join(cwd,'run.json'),JSON.stringify({settings:{'artifacts-dir':'out'},...plan}));
  const run=await cli.run(['-n','run.json'],{cwd,env:{MINIPERF_RESULT_PROFILE:'platform',...env}}).then(()=>({code:0}),error=>({code:error.code,output:error.stdout+error.stderr}));
  const rows=(await readFile(join(cwd,'out','maxoperf-kpis.ldjson'),'utf8').catch(()=>'')).trim().split('\n').filter(Boolean).map(JSON.parse);
  return {...run,rows};
}

// feature: executors/k6
test('packed k6 reports latency, connect time and bytes per request',{skip:!k6 && 'requires native k6',timeout:120000},async t=>{
  const ctx=await setup(t,()=>({body}));
  await writeFile(join(ctx.cwd,'a.js'),"import http from 'k6/http'; export default function(){http.get(__ENV.TARGET+'/a');}");
  const result=await execute(ctx,{execution:[{executor:'k6',scenario:'s',iterations:3,env:{TARGET:ctx.server.url}}],
    scenarios:{s:{script:'a.js'}},modules:{k6:{path:k6}}},{MINIPERF_K6_PATH:k6});
  assert.equal(result.code,0,result.output);
  assert.equal(ctx.server.log().length,3);
  const [row]=result.rows.filter(r=>r.label==='COMBINED'&&r.outcome==='all');
  assert.equal(row.count,3);
  // The response bodies alone are 3 x 2000 bytes; headers come on top.
  assert.ok(row.bytes>=6000 && row.bytes<9000,String(row.bytes));
  assert.ok(row.Latency>0 && Number.isFinite(row.Connect),JSON.stringify(row));
});

// feature: executors/locust
test('packed Locust completes with failed requests under the platform profile',{skip:!locust && 'requires native Locust',timeout:120000},async t=>{
  const ctx=await setup(t,()=>({status:503}));
  const result=await execute(ctx,{execution:[{executor:'locust',scenario:'s',iterations:3}],
    scenarios:{s:{'default-address':ctx.server.url,requests:['/x']}}},{MINIPERF_LOCUST_PATH:locust});
  assert.equal(result.code,0,result.output);
  assert.equal(ctx.server.log().length,3);
  const [row]=result.rows.filter(r=>r.label==='COMBINED'&&r.outcome==='all');
  assert.deepEqual([row.count,row.fail],[3,3]);
});

const group=(props)=>`<?xml version="1.0" encoding="UTF-8"?>
<jmeterTestPlan version="1.2" properties="5.0"><hashTree><TestPlan guiclass="TestPlanGui" testclass="TestPlan" testname="P" enabled="true"/><hashTree>
<com.blazemeter.jmeter.threads.concurrency.ConcurrencyThreadGroup guiclass="com.blazemeter.jmeter.threads.concurrency.ConcurrencyThreadGroupGui" testclass="com.blazemeter.jmeter.threads.concurrency.ConcurrencyThreadGroup" testname="Users" enabled="true">
<stringProp name="TargetLevel">1</stringProp>${props}<stringProp name="Steps">0</stringProp><stringProp name="Unit">S</stringProp></com.blazemeter.jmeter.threads.concurrency.ConcurrencyThreadGroup><hashTree>
<HTTPSamplerProxy guiclass="HttpTestSampleGui" testclass="HTTPSamplerProxy" testname="ping" enabled="true">
<stringProp name="HTTPSampler.domain">127.0.0.1</stringProp><stringProp name="HTTPSampler.port">PORT</stringProp><stringProp name="HTTPSampler.protocol">http</stringProp>
<stringProp name="HTTPSampler.path">/ping</stringProp><stringProp name="HTTPSampler.method">GET</stringProp></HTTPSamplerProxy><hashTree/>
<ConstantTimer guiclass="ConstantTimerGui" testclass="ConstantTimer" testname="pace" enabled="true"><stringProp name="ConstantTimer.delay">200</stringProp></ConstantTimer><hashTree/>
</hashTree></hashTree></hashTree></jmeterTestPlan>`;

// feature: executors/jmeter
test('packed JMeter applies ramp-up and hold-for to a Concurrency Thread Group',{skip:(!jmeter||!java) && 'requires native JMeter and Java',timeout:180000},async t=>{
  const ctx=await setup(t,()=>({body:'pong'}));
  // The plan alone would run for 60 seconds.
  await writeFile(join(ctx.cwd,'plan.jmx'),group('<stringProp name="RampUp">30</stringProp><stringProp name="Hold">30</stringProp>').replace('PORT',new URL(ctx.server.url).port));
  const result=await execute(ctx,{execution:[{executor:'jmeter',scenario:'s','ramp-up':'1s','hold-for':'2s'}],
    // A plain JMeter does not have this thread group.
    modules:{jmeter:{plugins:['jpgc-casutg'],...(plugins && {'cache-dir':plugins})}},
    scenarios:{s:{script:'plan.jmx'}}},{MINIPERF_JMETER_PATH:jmeter,JAVA_HOME:java});
  assert.equal(result.code,0,result.output);
  const seconds=result.rows.filter(r=>r.label==='COMBINED'&&r.outcome==='all').map(r=>r.timestamp);
  assert.ok(seconds.length>=2,String(seconds));
  assert.ok(Math.max(...seconds)-Math.min(...seconds)<=8,String(seconds));
});
