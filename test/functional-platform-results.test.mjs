// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {resultSources} from '../dist/session.js';

async function withProfile(value,body){
  const saved=process.env.MINIPERF_RESULT_PROFILE;
  if(value===undefined)delete process.env.MINIPERF_RESULT_PROFILE;else process.env.MINIPERF_RESULT_PROFILE=value;
  try{return body();}
  finally{if(saved===undefined)delete process.env.MINIPERF_RESULT_PROFILE;else process.env.MINIPERF_RESULT_PROFILE=saved;}
}
const entry=(executor,settings={},scenario={})=>({executor,scenario,settings:{scenario:'s',...settings},delayMs:0});
const policies=entries=>resultSources({executions:entries}).map(source=>source.policy);

const table=[
  ['apiritif',entry('apiritif'),'reader','final'],
  ['gatling',entry('gatling'),'event-time','final'],
  ['junit',entry('junit'),'event-time','final'],
  ['playwright',entry('playwright'),'event-time','final'],
  ['selenium generated and timed',entry('selenium',{'hold-for':'30s'}),'reader','final'],
  ['selenium .py and timed',entry('selenium',{'hold-for':10},{script:'a.py'}),'reader','final'],
  ['selenium .PY and timed',entry('selenium',{'hold-for':'1m'},{script:'A.PY'}),'reader','final'],
  ['selenium apiritif runner and timed',entry('selenium',{'hold-for':'5s',runner:'apiritif'},{script:'A.java'}),'reader','final'],
  ['selenium java and timed',entry('selenium',{'hold-for':'5s'},{script:'A.java'}),'final','final'],
  ['selenium generated without hold',entry('selenium'),'final','final'],
  ['selenium .py with zero hold',entry('selenium',{'hold-for':0},{script:'a.py'}),'final','final'],
  ['pytest',entry('pytest'),'stream','stream'],
  ['newman',entry('newman'),'stream','stream'],
  ['mocha',entry('mocha'),'final','final'],
];

// feature: executors/apiritif
test('the platform profile reads Apiritif and timed Selenium through their reader and the Java and browser suites by event time',async()=>{
  for(const [name,item,on,off] of table){
    assert.deepEqual(await withProfile('platform',()=>policies([item])),[on],name+' with the profile');
    assert.deepEqual(await withProfile(undefined,()=>policies([item])),[off],name+' without the profile');
  }
});

// feature: executors/apiritif
test('a plan keeps one policy per execution and an unknown profile fails before a run',async()=>{
  assert.deepEqual(await withProfile('platform',()=>policies([entry('apiritif'),entry('pytest'),entry('junit')])),['reader','stream','event-time']);
  await withProfile('bogus',()=>assert.throws(()=>policies([entry('junit')]),/MINIPERF_RESULT_PROFILE/));
  await withProfile('bogus',()=>assert.throws(()=>policies([entry('pytest')]),/MINIPERF_RESULT_PROFILE/));
});
