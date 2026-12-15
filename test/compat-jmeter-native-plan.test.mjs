import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {constants} from 'node:fs';
import {cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, delimiter, dirname, join, resolve} from 'node:path';
import {test} from 'node:test';
import {promisify} from 'node:util';
import {JmeterXmlReader} from '../dist/executors/load/jmeter-xml.js';
import {loadExecutors} from '../dist/executors/load.js';

const exec=promisify(execFile);
const plan=groups=>`<?xml version="1.0" encoding="UTF-8"?>
<jmeterTestPlan version="1.2" properties="5.0" jmeter="5.6.3"><hashTree>
  <TestPlan guiclass="TestPlanGui" testclass="TestPlan" testname="Shop">
    <elementProp name="TestPlan.user_defined_variables" elementType="Arguments"><collectionProp name="Arguments.arguments"/></elementProp>
  </TestPlan>
  <hashTree>${groups}</hashTree>
</hashTree></jmeterTestPlan>`;
const group=(label,count,prop='stringProp')=>`
  <ThreadGroup testclass="ThreadGroup" guiclass="ThreadGroupGui" testname="${label}">
    <stringProp name="ThreadGroup.on_sample_error">continue</stringProp>
    <elementProp name="ThreadGroup.main_controller" elementType="LoopController">
      <boolProp name="LoopController.continue_forever">false</boolProp>
      <stringProp name="LoopController.loops">1</stringProp>
    </elementProp>
    <${prop} name="ThreadGroup.num_threads">${count}</${prop}>
    <stringProp name="ThreadGroup.ramp_time">0</stringProp>
  </ThreadGroup>
  <hashTree>
    <fixture.StoreSampler guiclass="TestBeanGUI" testclass="fixture.StoreSampler" testname="${label}">
      <stringProp name="fixture.sku">item-\${sku}</stringProp>
    </fixture.StoreSampler><hashTree/>
  </hashTree>`;

async function scratch(t) {
  const dir=await mkdtemp(join(tmpdir(),'jmeter-plan-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}

async function prepare(dir,xml,options,extra={}) {
  await writeFile(join(dir,'input.jmx'),xml);
  const diagnostics=[];
  const owner={signal:new AbortController().signal,emit:event=>diagnostics.push(event)};
  const executor=await loadExecutors.jmeter.create({
    scenarioId:'shop',scenario:{script:'input.jmx',...extra},projectDir:dir,artifactsDir:dir,...options,
  },owner);
  try {
    await executor.prepare(owner);
    const copies=(await readdir(dir)).filter(n=>n.startsWith('.miniperf-') && n.endsWith('.jmx'));
    assert.equal(copies.length,1);
    const path=join(dir,copies[0]);
    if(process.platform!=='win32')assert.equal((await stat(path)).mode & 0o777,0o600);
    return {xml:await readFile(path,'utf8'),diagnostics};
  } finally {
    await executor.postProcess(owner);
    assert.deepEqual((await readdir(dir)).filter(n=>n.endsWith('.jmx')),['input.jmx']);
    assert.equal(await readFile(join(dir,'input.jmx'),'utf8'),xml);
  }
}

test('native JMX keeps opaque content intact and reports independent rounding without redistribution',async t=>{
  const dir=await scratch(t);
  const untouched='<!-- 🐟 -->'+group('paused',80).replace('<ThreadGroup ','<ThreadGroup enabled="false" ')+
    group('before',9).replaceAll('ThreadGroup testclass="ThreadGroup"','SetupThreadGroup testclass="SetupThreadGroup"').replace('</ThreadGroup>','</SetupThreadGroup>');
  const xml=count=>plan(untouched+group('a',count)+group('b',count)+group('c',count));
  for (const [target,effective] of [[2,3],[4,3],[6,6]]) {
    const result=await prepare(dir,xml(7),{concurrency:target});
    assert.equal(result.xml,xml(effective/3));
    const warnings=result.diagnostics.filter(d=>d.severity==='warning');
    assert.equal(warnings.length,target===effective?0:1);
    if(warnings.length)assert.match(warnings[0].message,new RegExp(target+'.*'+effective));
  }
});

test('native JMX rejects ambiguous groups, unsupported controls and unresolved plugin pins',async t=>{
  const dir=await scratch(t);
  const regular=group('small',2);
  const count='<stringProp name="ThreadGroup.num_threads">2</stringProp>';
  for (const bad of [regular.replace(count,''),regular.replace(count,count+count),group('variable','${threads}'),
    group('huge',2147483648),group('fractional',1.9),group('bad',1,'boolProp'),
    regular.replaceAll('ThreadGroup','custom.AdvancedThreadGroup')]) {
    await assert.rejects(prepare(dir,plan(regular+bad),{concurrency:8}),/thread group|num_threads/i);
  }
  const input=plan(regular);
  for(const concurrency of [0,null,'2',-1,1.5,2147483648])
    await assert.rejects(prepare(dir,input,{concurrency}),/positive 32-bit integer/);
  await assert.rejects(prepare(dir,input,{concurrency:3,distributed:['127.0.0.1']}),/Native script load overrides/);
  await assert.rejects(prepare(dir,plan(group('zero',0)),{concurrency:3}),/positive count/);
  await assert.rejects(prepare(dir,input.replace('UTF-8','UTF-16'),{concurrency:3}),/UTF-8/);
  await assert.rejects(prepare(dir,input,{concurrency:3,steps:2}),/Unsupported execution options: steps/);
  await assert.rejects(prepare(dir,input,{concurrency:3},{modifications:{disable:['small']}}),/Unsupported native scenario fields: modifications/);
  await assert.rejects(prepare(dir,input,{concurrency:3,moduleSettings:{plugins:['jpgc-dummy=0.5']}}),/Unsupported JMeter plugin or version/);
});

// Install a sampler that MiniPerf has never seen in an isolated JMeter home.
async function installSampler(dir) {
  const launcher=await realpath(process.env.MINIPERF_JMETER_PATH);
  const home=join(dir,'apache-jmeter');
  for(const part of ['bin','lib']) {
    await cp(join(dirname(dirname(launcher)),part),join(home,part),{recursive:true,mode:constants.COPYFILE_FICLONE});
  }
  const tool=name=>process.env.JAVA_HOME ? join(process.env.JAVA_HOME,'bin',name) : name;
  await writeFile(join(dir,'StoreSampler.java'),`package fixture;
import org.apache.jmeter.samplers.*;
import org.apache.jmeter.services.FileServer;
public class StoreSampler extends AbstractSampler {
  public SampleResult sample(Entry entry) {
    SampleResult result = new SampleResult();
    result.sampleStart();
    result.setSampleLabel(getName());
    result.setResponseCode("209");
    result.setResponseMessage(getPropertyAsString("fixture.sku") + ":" + FileServer.getFileServer().getScriptName());
    result.setSuccessful(true);
    result.sampleEnd();
    return result;
  }
}`);
  const classpath=[join(home,'lib','*'),join(home,'lib','ext','*')].join(delimiter);
  await exec(tool('javac'),['-proc:none','-cp',classpath,'-d','.', 'StoreSampler.java'],{cwd:dir});
  await exec(tool('jar'),['cf',join(home,'lib','ext','fixture.jar'),'fixture/StoreSampler.class'],{cwd:dir});
  return {home,path:join(home,'bin',basename(launcher))};
}

test('real JMeter reads a script-relative CSV through an opaque sampler before and after a native load override',{
  skip:!process.env.MINIPERF_JMETER_PATH,timeout:120000,
},async t=>{
  const dir=await scratch(t);
  const {home,path}=await installSampler(dir);
  const plans=join(dir,'plans');
  await mkdir(plans);
  await writeFile(join(plans,'rows.csv'),'sku\nfrom-jmx\n');
  const xml=plan(`<CSVDataSet guiclass="TestBeanGUI" testclass="CSVDataSet" testname="Items">
    <stringProp name="filename">rows.csv</stringProp>
    <stringProp name="delimiter">,</stringProp>
    <stringProp name="variableNames"></stringProp>
    <boolProp name="recycle">true</boolProp>
    <stringProp name="shareMode">shareMode.all</stringProp>
  </CSVDataSet><hashTree/>`+group('small',1,'intProp')+group('large',3));
  await writeFile(join(plans,'input.jmx'),xml);
  const cli=resolve('dist/cli.js');
  for(const [run,load,counts] of [['authored',{},[1,3]],['override',{concurrency:10,iterations:2},[2,8]]]) {
    const out=join(dir,run);
    const captureErrorBodies=run==='authored';
    const config={settings:{'artifacts-dir':out,captureErrorBodies},modules:{jmeter:{path,'cache-dir':join(dir,'cache'),'downloads-disabled':true}},
      execution:[{executor:'jmeter',scenario:{script:'plans/input.jmx'},...load}]};
    await writeFile(join(dir,'run.json'),JSON.stringify(config));
    await exec(process.execPath,[cli,'run.json'],{cwd:dir,timeout:45000,
      env:{...process.env,JMETER_HOME:home,MINIPERF_JMETER_PATH:path}}).catch(err=>{err.message+="\n"+err.stdout+err.stderr;throw err;});
    const folder=(await readdir(out)).find(name=>name.startsWith('jmeter-'));
    const jtl=await readFile(join(out,folder,'samples.jtl'),'utf8');
    let rows;
    if(captureErrorBodies) {
      rows=new JmeterXmlReader().write(jtl,true);
    } else {
      const [header,...lines]=jtl.trim().split(/\r?\n/);
      assert.equal(header,'timeStamp,elapsed,label,responseCode,responseMessage,threadName,dataType,success,failureMessage,bytes,sentBytes,grpThreads,allThreads,URL,Latency,IdleTime,Connect');
      rows=lines.map(line=>{
        const [,,label,code,message,threadName,,passed]=line.split(',');
        return {label,code,message,threadName,success:passed==='true'};
      });
    }
    const repeats=load.iterations??1;
    assert.equal(rows.length,(counts[0]+counts[1])*repeats);
    const threads={small:new Set(),large:new Set()};
    for(const {label,code,message,threadName,success} of rows) {
      assert.equal(code,'209');
      assert.equal(success,true);
      assert.ok(threadName);
      assert.match(message,run==='authored'?/^item-from-jmx:input\.jmx$/:/^item-from-jmx:\.miniperf-[\da-f-]+\.jmx$/);
      threads[label].add(threadName);
    }
    assert.deepEqual([threads.small.size,threads.large.size],counts);
    assert.deepEqual(await readdir(plans).then(files=>files.sort()),['input.jmx','rows.csv']);
    assert.equal(await readFile(join(plans,'input.jmx'),'utf8'),xml);
    const summary=JSON.parse((await exec(process.execPath,[cli,'inspect',out])).stdout).summary;
    assert.equal(summary.outcomes.passed,rows.length);
  }
});
