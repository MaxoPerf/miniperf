// tier: unit
import assert from 'node:assert/strict';
import {mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {loadExecutors} from '../dist/executors/load.js';

const ctgName='com.blazemeter.jmeter.threads.concurrency.ConcurrencyThreadGroup';
const group=(props,name=ctgName)=>`<${name} testclass="${name}" testname="Steps">${props}</${name}><hashTree/>`;
const plan=groups=>`<?xml version="1.0" encoding="UTF-8"?>
<jmeterTestPlan version="1.2"><hashTree><TestPlan testname="P"/><hashTree>${groups}</hashTree></hashTree></jmeterTestPlan>`;
const prop=(name,value)=>`<stringProp name="${name}">${value}</stringProp>`;
const full=(unit='S')=>prop('RampUp','10')+prop('Hold','30')+prop('Iterations','4')+prop('Unit',unit)+prop('TargetLevel','5');

async function prepare(t,xml,options={}) {
  const dir=await mkdtemp(join(tmpdir(),'jmeter-ctg-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'input.jmx'),xml);
  const owner={signal:new AbortController().signal,emit(){}};
  const executor=await loadExecutors.jmeter.create({scenarioId:'s',scenario:{script:'input.jmx'},projectDir:dir,artifactsDir:dir,...options},owner);
  try {
    await executor.prepare(owner);
    const copy=(await readdir(dir)).find(n=>n.startsWith('.miniperf-'));
    return copy?await readFile(join(dir,copy),'utf8'):xml;
  } finally {await executor.postProcess(owner);}
}

// feature: executors/jmeter
test('a Concurrency Thread Group takes ramp-up, hold-for and iteration overrides',async t=>{
  const xml=await prepare(t,plan(group(full())),{'ramp-up':'5s','hold-for':'20s',iterations:7});
  assert.match(xml,/<stringProp name="RampUp">5<\/stringProp>/);
  assert.match(xml,/<stringProp name="Hold">20<\/stringProp>/);
  assert.match(xml,/<stringProp name="Iterations">7<\/stringProp>/);
  assert.match(xml,/<stringProp name="TargetLevel">5<\/stringProp>/);
});

// feature: executors/jmeter
test('missing Concurrency Thread Group properties are appended before the closing tag',async t=>{
  const xml=await prepare(t,plan(group(prop('Unit','S')+prop('TargetLevel','5'))),{'hold-for':'20s'});
  assert.match(xml,new RegExp(`<stringProp name="Hold">20</stringProp></${ctgName}>`));
});

// feature: executors/jmeter
test('a Concurrency Thread Group schedule override requires seconds',async t=>{
  await assert.rejects(prepare(t,plan(group(full('M'))),{'hold-for':'20s'}),/JMeter concurrency schedule overrides require seconds/);
  await assert.rejects(prepare(t,plan(group(full('M'))),{'ramp-up':'20s'}),/JMeter concurrency schedule overrides require seconds/);
});

// feature: executors/jmeter
test('a duplicate Concurrency Thread Group property is rejected',async t=>{
  await assert.rejects(prepare(t,plan(group(full()+prop('Hold','1'))),{'hold-for':'20s'}),/Duplicate JMeter concurrency property: Hold/);
});

// feature: executors/jmeter
test('other thread group classes are still unsupported for an override',async t=>{
  await assert.rejects(prepare(t,plan(group(full(),'x.OtherThreadGroup')),{'hold-for':'1s'}),/Unsupported thread group/);
});

// feature: executors/jmeter
test('a Concurrency Thread Group without a unit gets seconds, unless it keeps a time that is counted in minutes',async t=>{
  const xml=await prepare(t,plan(group(prop('TargetLevel','5'))),{'ramp-up':'5s','hold-for':'20s'});
  assert.match(xml,/<stringProp name="Unit">S<\/stringProp>/);
  await assert.rejects(prepare(t,plan(group(prop('Hold','3')+prop('TargetLevel','5'))),{'ramp-up':'5s'}),/JMeter concurrency schedule overrides require seconds/);
  assert.doesNotMatch(await prepare(t,plan(group(prop('Hold','3')+prop('TargetLevel','5'))),{iterations:2}),/name="Unit"/);
});
