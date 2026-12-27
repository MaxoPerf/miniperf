// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {prepareJunit} from '../dist/executors/functional/junit-source.js';

const java=process.env.MINIPERF_TEST_JAVA, consoleJar=process.env.MINIPERF_TEST_JUNIT_JAR;
const live={skip:(!java||!consoleJar)&&'Set MINIPERF_TEST_JAVA (JDK) and MINIPERF_TEST_JUNIT_JAR',timeout:120000};
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));

async function suite(t,load){
  const cwd=await mkdtemp(join(tmpdir(),'junit-drain-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  await writeFile(join(cwd,'Slow.java'),'import org.junit.jupiter.api.Test; public class Slow { @Test void one() throws Exception { Thread.sleep(600); } }');
  const dir=await mkdtemp(join(cwd,'tmp-'));
  return prepareJunit(dir,join(cwd,'Slow.java'),cwd,java,{consoleJar},{},load,new AbortController().signal);
}
// Drain every 200 ms until the process exits, remembering how many cases were known before it did.
async function drained(prepared){
  const child=spawn(java,prepared.args,{stdio:'ignore'});
  const closed=new Promise(resolve=>child.on('close',resolve));
  let exited=false;
  closed.then(()=>{exited=true;});
  const live=[];
  let sentBeforeExit=0;
  while(!exited){
    await Promise.race([closed,pause(200)]);
    const batch=await prepared.drain();
    live.push(...batch);
    if(!exited)sentBeforeExit=prepared.sent;
  }
  assert.equal(await closed,0);
  return {live,sentBeforeExit};
}

// feature: executors/junit
test('a repeated JUnit run hands over each finished iteration once, in order',live,async t=>{
  const prepared=await suite(t,{iterations:3});
  const {live:early,sentBeforeExit}=await drained(prepared);
  const all=await prepared.readCases();
  assert.equal(all.length,3);
  assert.ok(sentBeforeExit>=1,'a case was handed over before the run ended');
  const rest=all.slice(prepared.sent);
  assert.deepEqual([...early,...rest].map(item=>item.timestampMs),all.map(item=>item.timestampMs));
  assert.equal(prepared.sent,early.length);
  assert.equal(prepared.next,early.length);
  assert.deepEqual(await prepared.drain(),[]);
});

// feature: executors/junit
test('a single JUnit run has nothing to hand over early',live,async t=>{
  const prepared=await suite(t,{});
  assert.deepEqual(await prepared.drain(),[]);
  const {live:early}=await drained(prepared);
  assert.deepEqual(early,[]);
  assert.equal(prepared.sent,0);
  assert.equal((await prepared.readCases()).length,1);
});
