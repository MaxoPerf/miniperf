// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp, mkdir, writeFile, rm, readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {prepareJunit} from '../dist/executors/functional/junit-source.js';

const java=process.env.MINIPERF_TEST_JAVA, consoleJar=process.env.MINIPERF_TEST_JUNIT_JAR;
const live={skip:(!java||!consoleJar)&&'Set MINIPERF_TEST_JAVA (JDK) and MINIPERF_TEST_JUNIT_JAR'};
async function fixture(t) {
  const cwd=await mkdtemp(join(tmpdir(),'junit project-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const signal=new AbortController().signal;
  const prepare=async (script,load={},scenario={},settings={})=>
    prepareJunit(await mkdtemp(join(cwd,'tmp-')),join(cwd,script),cwd,java??'java',
      {consoleJar,...settings},scenario,load,signal);
  function invoke(command,args,exit=0){
    const p=spawnSync(command,args,{cwd,encoding:'utf8',timeout:15000});
    assert.equal(p.status,exit,String(p.error??'')+p.stderr+p.stdout);
  }
  async function run(script,load,scenario,settings,exit) {
    const suite=await prepare(script,load,scenario,settings);
    invoke(java,suite.args,exit);
    return suite.readCases();
  }
  return {cwd,prepare,run,invoke};
}

test('JUnit refuses invalid schedules, selectors and classpath options before spawning',async t=>{
  const {cwd,prepare}=await fixture(t);
  await writeFile(join(cwd,'Example.java'),'');
  await writeFile(join(cwd,'console.jar'),'');
  for(const [load,scenario,settings] of [
    [{iterations:-1}],[{iterations:1.5}],[{'run-items':['--help']}],
    [{'include-categories':'x,!y'}],[{}, {'exclude-categories':[false]}],
    [{properties:{'bad option':'x'}}],[{}, {'additional-classpath':'-Xmx1g'}],
    [{},{},{'compile-target-java':'-J-Xdebug'}],
  ])await assert.rejects(prepare('Example.java',load,scenario,{consoleJar:'console.jar',...settings}),/JUnit/);
});

test('JUnit compiles a mixed source tree with dependencies and applies execution overrides every iteration',live,async t=>{
  const {cwd,run,invoke}=await fixture(t);
  await mkdir(join(cwd,'sources','demo'),{recursive:true});
  await writeFile(join(cwd,'sources','unrelated.py'),'raise Exception()');
  await writeFile(join(cwd,'Helper.java'),'package deps; public class Helper { public static String answer() { return "42"; } }');
  await mkdir(join(cwd,'deps'));
  invoke(join(dirname(java),'javac'),['-d','deps','Helper.java']);
  await writeFile(join(cwd,'sources/demo/Books.java'),`package demo;
import org.junit.jupiter.api.*;
public class Books {
  @Tag("smoke") @Test void order(){Assertions.assertEquals(deps.Helper.answer(), System.getProperty("answer"));}
  @Tag("smoke") @Test void slow(){Assertions.fail("excluded");}
  @Tag("other") @Test void other(){Assertions.fail("excluded");}
}`);
  const result=await run('sources',{iterations:2,properties:{answer:42},'run-items':'demo.Books#order,demo.Books#other',
    'include-categories':['smoke']},{'additional-classpath':['deps'],'run-items':'bad.Test','include-categories':'other',
    properties:{answer:'bad'}},{'junit-version':5});
  assert.deepEqual(result.map(c=>[c.caseName,c.status]),Array(2).fill(['demo.Books.order()','passed']));
  assert.deepEqual(await readdir(join(cwd,'sources/demo')),['Books.java']);
});

test('JUnit discovers Vintage tests from a JAR and keeps separate failing iterations',live,async t=>{
  const {cwd,run,invoke}=await fixture(t);
  await writeFile(join(cwd,'LegacyTest.java'),`package demo;
import org.junit.Test;
import org.junit.experimental.categories.Category;
public class LegacyTest {
  public interface Slow {}
  @Test public void broken(){org.junit.Assert.fail("expected failure");}
  @Category(Slow.class) @Test public void excluded(){}
}`);
  await mkdir(join(cwd,'classes'));
  invoke(join(dirname(java),'javac'),['-cp',consoleJar,'-d','classes','LegacyTest.java']);
  invoke(join(dirname(java),'jar'),['cf','legacy.jar','-C','classes','.']);
  const rows=await run('legacy.jar',{iterations:2,'exclude-categories':'demo.LegacyTest$Slow'}, {},{'junit-version':'4'},1);
  assert.deepEqual(rows.map(c=>[c.caseName,c.status]),Array(2).fill(['demo.LegacyTest.broken','failed']));
  // A precompiled suite can retain its original sources even when javac
  // is unavailable. Neither preparation nor discovery should recompile them.
  await writeFile(join(cwd,'classes','LegacyTest.java'),'this file is no longer compilable');
  const one=await run('classes',{'run-items':['demo.LegacyTest#excluded']});
  assert.deepEqual(one.map(c=>c.status),['passed']);
  const selected=await run('classes/demo/LegacyTest.class',{}, {},{testClass:'demo.LegacyTest'},1);
  assert.deepEqual(selected.map(c=>c.status).sort(),['failed','passed']);
});

test('JUnit hold stops after a complete source iteration and rejects missing test discovery',live,async t=>{
  const {cwd,prepare,run,invoke}=await fixture(t);
  await writeFile(join(cwd,'Suite.java'),'import org.junit.jupiter.api.Test; public class Suite { @Test void one(){} }');
  const results=await run('Suite.java',{iterations:3,'hold-for':'1ms'});
  assert.equal(results.length,1);
  const none=await prepare('Suite.java',{'include-categories':'missing'});
  invoke(java,none.args,2);
});
