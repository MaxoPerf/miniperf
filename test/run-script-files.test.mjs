// tier: e2e
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const k6=process.env.MINIPERF_K6_PATH, jmeter=process.env.MINIPERF_JMETER_PATH;
const hint='https://miniperf.io/library/ref-executors.html';

async function fixture(t){
  const cwd=await mkdtemp(join(tmpdir(),'run-script-files-')), seen=[];
  const server=createServer((req,res)=>{seen.push(req.url);res.end('ok');});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();server.close();await rm(cwd,{recursive:true,force:true});});
  const address='http://127.0.0.1:'+server.address().port;
  const write=(name,text)=>writeFile(join(cwd,name),text);
  const run=(...args)=>{
    seen.length=0;
    return new Promise(done=>execFile(process.execPath,[cli,...args],{cwd,timeout:150000,
      env:{...process.env,HOME:cwd,XDG_CONFIG_HOME:cwd}},(error,stdout,stderr)=>done({code:error?.code??0,text:stdout+stderr,seen:[...seen]})));
  };
  await write('other.js',"export default function(){ return 1; }\n");
  await write('script.js',`import http from 'k6/http';\nexport const options={iterations:2};\nexport default function(){http.get('${address}/k6');}\n`);
  await write('plan.jmx','<jmeterTestPlan/>');
  await write('journey.yaml','version: 1\nscenarios:\n  main:\n    steps:\n      - Open the page\n');
  await write('settings.yaml','settings:\n  artifacts-dir: out\n');
  return {cwd,address,write,run};
}

test('a JavaScript file that is no k6 script is refused with the way out, with and without run',{timeout:120000},async t=>{
  const {run}=await fixture(t);
  for(const args of [['other.js'],['run','other.js'],['plan','other.js'],['compile','other.js']]){
    const result=await run(...args);
    assert.equal(result.code,1,args.join(' '));
    assert.match(result.text,new RegExp('other\\.js is not a k6 script\\. Name it and its executor in a YAML file: '+hint.replaceAll('.','\\.')),args.join(' '));
    assert.deepEqual(result.seen,[]);
  }
});

test('compile and plan send a workload file to run',{timeout:120000},async t=>{
  const {run}=await fixture(t);
  for(const [command,file] of [['compile','plan.jmx'],['plan','script.js']]){
    const result=await run(command,file);
    assert.equal(result.code,1,command);
    assert.match(result.text,new RegExp(file.replace('.','\\.')+' is a workload file with no steps to plan or compile\\. Run it with: miniperf run '+file.replace('.','\\.')));
    assert.deepEqual(result.seen,[]);
  }
});

test('journey options are refused for a script, whichever side of the file they stand on',{timeout:120000},async t=>{
  const {run}=await fixture(t);
  for(const args of [['run','--plain','plan.jmx'],['run','plan.jmx','--plain'],['run','-plain','plan.jmx'],['run','plan.jmx','-plain']]){
    const result=await run(...args);
    assert.notEqual(result.code,0);
    assert.match(result.text,/--plain works only with journeys\. plan\.jmx is a workload file: remove --plain\./);
  }
  const output=await run('run','plan.jmx','-output','x');
  assert.match(output.text,/--output works only with journeys\. Name plan\.jmx in a YAML file and set settings\.artifacts-dir there\./);
  const users=await run('run','plan.jmx','--users','5');
  assert.notEqual(users.code,0);
  assert.match(users.text,/--users works only with journeys\. Name plan\.jmx in a YAML file and set execution\.concurrency there\./);
});

test('a missing file, a named journey and an option value keep the output they had',{timeout:120000},async t=>{
  const {run,write,address}=await fixture(t);
  const same=async(args,text)=>{
    const result=await run(...args);
    assert.deepEqual([result.code,result.text,result.seen],[1,text,[]],args.join(' '));
  };
  await same(['run','missing.js'],'miniperf: No file missing.js. For an address add https://: miniperf run https://missing.js\n');
  await same(['run','journey.yaml','other.js'],'miniperf: Expected one project file\n');
  await write('miniperf.yaml',`execution:\n  - concurrency: 1\n    iterations: 1\n    scenario: s\nscenarios:\n  s:\n    requests:\n      - ${address}/yaml\n`);
  // The default file is a workload, but script.js is the value of --output: the journey command answers, as before.
  await same(['run','--output','script.js'],'miniperf: miniperf.yaml:7:5 Unknown key requests in s. See https://miniperf.io/library/docs-journey-syntax.html\n'+
    's: unsupported option requests. Supported here: variablesLifetime, flowSnapshot, steps, headers, headerRules, variables, browser, browsers, hooks, ai, directives, instructions, recordedResponses, thinkTime, think-time, load, runtimeAi, transport, requestHooks\n');
});

test('a .js file that is the value of an option reaches the journey',{timeout:120000},async t=>{
  const {run,write,address}=await fixture(t);
  await write('miniperf.yaml',`version: 1\nscenarios:\n  main:\n    steps:\n      - request: {url: "${address}/journey"}\n`);
  await write('plugin.js','export default {};\n');
  const result=await run('run','--plugin','./plugin.js');
  assert.equal(result.text,'miniperf: Plugin file ./plugin.js runs code from this project. Review it, then use --trust-tools.\n');
  // Options that take a value, and one that nobody knows: the file after them is not looked at.
  for(const option of ['--save-recordings','--correlate','--approve-correlation','--accept-correlation','--step','--until','--only',
    '--allow-monitor','--cores','--step-events','-plugin','--unknown']){
    const other=await run('run',option,'other.js');
    assert.doesNotMatch(other.text,/not a k6 script/,option);
  }
});

test('a script is found after an option without a value, in both spellings, and after --name=value',{timeout:120000},async t=>{
  const {run}=await fixture(t);
  for(const before of [['--verbose'],['-verbose'],['-v'],['-q'],['-n'],['--no-system-configs'],['--report'],['-report'],
    ['--log=x.log'],['--only=a'],['-o','a=b'],['--']]){
    const result=await run('plan',...before,'script.js');
    assert.match(result.text,/script\.js is a workload file with no steps/,before.join(' '));
  }
});

test('a k6 script that does not parse, or only requires k6, is not refused',{timeout:120000},async t=>{
  const {run,write}=await fixture(t);
  await write('broken.js',"import http from 'k6/http';\nexport default function( {\n");
  await write('required.js',"const http=require('k6/http');\nmodule.exports.default=function(){};\n");
  for(const file of ['broken.js','required.js']){
    const result=await run('plan',file);
    assert.match(result.text,new RegExp(file.replace('.','\\.')+' is a workload file with no steps'),file);
  }
});

test('run script.js and script.js keep the load the script sets',{timeout:150000,skip:!k6&&'Set MINIPERF_K6_PATH to k6'},async t=>{
  const {run}=await fixture(t);
  for(const args of [['run','script.js'],['script.js'],['run','--verbose','script.js']]){
    const result=await run(...args);
    assert.equal(result.code,0,result.text);
    assert.deepEqual(result.seen,['/k6','/k6'],args.join(' '));
  }
});

test('run plan.jmx runs the plan once, also next to a settings file',{timeout:150000,skip:!jmeter&&'Set MINIPERF_JMETER_PATH to JMeter'},async t=>{
  const {run,write,address}=await fixture(t);
  const url=new URL(address);
  await write('plan.jmx',`<?xml version="1.0" encoding="UTF-8"?>
<jmeterTestPlan version="1.2" properties="5.0" jmeter="5.6.3"><hashTree>
<TestPlan guiclass="TestPlanGui" testclass="TestPlan" testname="p"/><hashTree>
<ThreadGroup guiclass="ThreadGroupGui" testclass="ThreadGroup" testname="g"><stringProp name="ThreadGroup.num_threads">1</stringProp><stringProp name="ThreadGroup.ramp_time">0</stringProp>
<elementProp name="ThreadGroup.main_controller" elementType="LoopController" guiclass="LoopControlPanel" testclass="LoopController"><boolProp name="LoopController.continue_forever">false</boolProp><stringProp name="LoopController.loops">3</stringProp></elementProp></ThreadGroup><hashTree>
<HTTPSamplerProxy guiclass="HttpTestSampleGui" testclass="HTTPSamplerProxy" testname="s"><stringProp name="HTTPSampler.domain">${url.hostname}</stringProp><stringProp name="HTTPSampler.port">${url.port}</stringProp><stringProp name="HTTPSampler.path">/jmx</stringProp><stringProp name="HTTPSampler.method">GET</stringProp></HTTPSamplerProxy><hashTree/>
</hashTree></hashTree></hashTree></jmeterTestPlan>`);
  for(const args of [['run','plan.jmx'],['run','plan.jmx','settings.yaml']]){
    const result=await run(...args);
    assert.equal(result.code,0,result.text);
    assert.deepEqual(result.seen,['/jmx','/jmx','/jmx'],args.join(' '));
  }
});
