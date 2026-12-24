// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {parse} from 'yaml';

// This suite is explicitly selected only by the live installed qualification.
const cli=process.env.MINIPERF_CONTROL_CLI;
assert.ok(cli && process.env.LIVE_MODEL && process.env.MINIPERF_LIVE_CONTROLS==='codex');
const installed=pathToFileURL(cli);
const {startShop}=await import(new URL('../examples/ai/flow-control/shop.mjs',installed));
const {inspectControlReceipts}=await import(new URL('./index.js',installed));
const browsers=['playwright','selenium','k6-browser'];
const supported=['k6','jmeter','locust','gatling',...browsers];
const drivers=(process.env.MINIPERF_CONTROL_DRIVERS??supported.join(',')).split(',');
assert.ok(drivers.length && drivers.every(d=>supported.includes(d)) && new Set(drivers).size===drivers.length);

for(const driver of drivers) test(driver+' compiles an installed rule with Codex and replays both shop states offline',
  {timeout:300000},async t=>{
  const cwd=await mkdtemp(join(tmpdir(),'c-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const shop=await startShop();
  t.after(shop.close);
  const browser=browsers.includes(driver);
  const observe=(state,name)=>browser?{go:shop.page(state,{name})}:{request:{url:shop.http(state,{name}),status:202}};
  const effect=name=>browser?{go:shop.effect(name)}:{request:{url:shop.effect(name),status:200}};
  const question=browser?'Does the visible page text contain the exact string "Order status: confirmed"?':'Is the JSON response status field equal to the string confirmed?';
  // The model must compile the question, not observe or call the shop.
  const steps=['pending','confirmed'].flatMap(state=>[observe(state,state),
    {if:{ai:question,mode:'compiled'},then:[effect('ship')],else:[effect('hold')]}]);
  const file='shop.yaml';
  await writeFile(join(cwd,file),JSON.stringify({version:1,execution:[{scenario:'shop',executor:browser?'browser':'http',driver}],scenarios:{shop:{steps}}}));
  const run=(args,env)=>promisify(execFile)(process.execPath,[cli,...args],{cwd,env,timeout:180000,signal:t.signal});
  await run(['compile',file,'--compile-provider','codex','--compile-model',process.env.LIVE_MODEL],process.env);
  assert.deepEqual(shop.events,[],'compilation must not visit the target');
  const lock=join(cwd,'shop.lock.yaml');
  const compiled=await readFile(lock,'utf8');
  const controls=parse(compiled).scenarios.shop.controls;
  assert.equal(controls.length,2,'each decision must have a compiled rule');
  for(const control of controls){
    assert.equal(control.mode,'compiled');
    assert.equal(control.provider,'codex/'+process.env.LIVE_MODEL);
    assert.deepEqual(control.predicate,{version:1,domain:browser?'browser':'http',cases:[{
      test:browser?{kind:'text',contains:'Order status: confirmed'}:{kind:'json',path:'$.status',equals:'confirmed'},value:true
    }]});
  }
  // Retain only native tool configuration, never provider credentials.
  const names=['PATH','JAVA_HOME','JAVA_TOOL_OPTIONS','DISPLAY','XAUTHORITY','NODE_PATH',
    'MINIPERF_K6_PATH','MINIPERF_JMETER_PATH','MINIPERF_LOCUST_PATH',
    'MINIPERF_GATLING_PROJECT','MINIPERF_GATLING_PATH','MINIPERF_GATLING_MAVEN_REPOSITORY',
    'MINIPERF_GATLING_JAVA_HOME','MINIPERF_TEST_CHROME','MINIPERF_CHROMEDRIVER',
    'MINIPERF_ALLOW_K6_BROWSER','K6_BROWSER_ARGS','PLAYWRIGHT_BROWSERS_PATH'];
  const offline=Object.fromEntries(names.filter(name=>process.env[name]!==undefined).map(name=>[name,process.env[name]]));
  Object.assign(offline,{HOME:cwd,TMPDIR:tmpdir(),TEMP:tmpdir(),TMP:tmpdir()});
  for(let n=0;n<2;n++){
    const output='out'+n;
    await run(['run',file,'--executor',driver,'--allow-generated','--frozen','--strict-replay','--output',output,'--json'],offline);
    assert.equal(await readFile(lock,'utf8'),compiled,'replay must preserve the reviewed lock');
    assert.deepEqual(shop.events,Array(n+1).fill(['pending','hold','confirmed','ship']).flat());
    const traces=(await readdir(join(cwd,output))).filter(name=>name.endsWith('.ai.ldjson'));
    assert.equal(traces.length,1);
    const {receipts}=inspectControlReceipts(await readFile(join(cwd,output,traces[0]),'utf8'));
    const decisions=receipts.filter(row=>row.event==='decision');
    assert.deepEqual(decisions.map(row=>row.value),[false,true]);
    assert.ok(decisions.every(row=>row.decisions===0 && row.chargeStatus==='unbilled'));
  }
});
