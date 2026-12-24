// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdir, mkdtemp, readFile, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {promisify} from 'node:util';
import {withSeleniumIdentity,seleniumRunner} from '../dist/executors/functional/selenium-dispatch.js';
import {functionalExecutors} from '../dist/executors/functional.js';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'selenium-dispatch-'));
  t.after(() => rm(dir, {recursive:true,force:true}));
  await mkdir(join(dir,'suite','nested'),{recursive:true});
  return dir;
}

test('Selenium inspects directory contents recursively, independent of order and extension case', async t => {
  const dir = await fixture(t);
  const detected = load => seleniumRunner('suite', load ?? {}, dir, t.signal);
  await assert.rejects(detected(),/unsupported/i);
  for (const [file,expected] of [
    ['test.ts','playwright'], ['test.exe','nunit'], ['test.dll','nunit'], ['test.js','mocha'],
    ['spec.rb',null], ['test_case.PY','apiritif'], ['suite.JAR','junit'], ['Sample.java','junit'],
  ]) {
    const script = join('suite','nested',file);
    await writeFile(join(dir,script),'');
    if (!expected) {
      await assert.rejects(detected(),/Ruby/);
      await assert.rejects(seleniumRunner(script,{},dir,t.signal),/Ruby/);
    } else {
      assert.equal(await detected(),expected);
      assert.equal(await seleniumRunner(script,{},dir,t.signal),expected);
    }
  }
  assert.equal(await detected({'testng-xml':''}),'junit');
  assert.equal(await detected({'testng-xml':'suite.xml'}),'testng');
  await writeFile(join(dir,'testng.xml'),'<suite/>');
  assert.equal(await detected(),'testng');
  assert.equal(await detected({runner:'junit'}),'junit');
  assert.equal(await detected({runner:'pytest'}),'pytest');
});

test('Selenium allows native overrides only, and keeps request-only browser generation', async t => {
  for (const runner of ['junit','testng','robot','pytest','apiritif','mocha','nunit','xunit'])
    assert.equal(await seleniumRunner('input',{runner},'.',t.signal),runner);
  const create = (runner,scenario) => functionalExecutors.selenium.create({runner,scenario},{signal:t.signal});
  for (const runner of ['rspec','wdio','playwright','made-up','',{},false,null])
    await assert.rejects(async () => create(runner,{script:'test.py'}), /unsupported Selenium runner/i);
  assert.equal(await seleniumRunner(undefined,{},'.',t.signal),'apiritif');
  await create('apiritif',{requests:['https://example.test']});
  await assert.rejects(async () => create('pytest',{requests:['https://example.test']}),/requires scenario.script/i);
});

test('Selenium ignores linked children, refuses linked roots, and honours cancellation', async t => {
  const dir = await fixture(t);
  await writeFile(join(dir,'suite','test_case.py'),'');
  await mkdir(join(dir,'linked'));
  await writeFile(join(dir,'linked','Example.java'),'');
  await symlink(join(dir,'linked'),join(dir,'suite','external'),process.platform==='win32'?'junction':'dir');
  await symlink(dir,join(dir,'suite','nested','loop'),process.platform==='win32'?'junction':'dir');
  assert.equal(await seleniumRunner('suite',{},dir,t.signal),'apiritif');
  await assert.rejects(seleniumRunner('suite/external',{},dir,t.signal), /regular file or directory/);
  await assert.rejects(seleniumRunner('suite',{},dir,AbortSignal.abort()),{name:'AbortError'});
});

async function run(dir,modules,execution,artifacts,signal) {
  const file=join(dir,artifacts+'.json');
  await writeFile(file,JSON.stringify({settings:{'artifacts-dir':artifacts,'check-interval':'50ms'},modules,
    execution:[{executor:'selenium',scenario:{script:'suite'},...execution}]}));
  await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'-n',file],{cwd:dir,signal,timeout:40000});
  const rows=(await readFile(join(dir,artifacts,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
  return rows.filter(r=>r.outcome==='all' && r.label!=='COMBINED').reduce((total,r)=>total+r.count,0);
}

const pytest=process.env.MINIPERF_TEST_PYTEST;
// feature: workloadKeys/additional-args workloadKeys/pytest
test('CLI runs a Python directory and explicitly selects pytest over Java with delegate settings', {
  timeout:90000,skip:!pytest && 'Set MINIPERF_TEST_PYTEST',
},async t=>{
  const dir=await fixture(t);
  await writeFile(join(dir,'suite','nested','test_browser.py'),'def test_first(): pass\ndef test_second(): pass\n');
  assert.equal(await run(dir,{selenium:{command:pytest}},{},'automatic',t.signal),2);
  await writeFile(join(dir,'suite','HigherPriority.java'),'not Java');
  assert.equal(await run(dir,{selenium:{command:'never-launch'},pytest:{command:pytest}},
    {runner:'pytest',scenario:{script:'suite','additional-args':'-k second'}},'explicit',t.signal),1);
});

const java=process.env.MINIPERF_TEST_JAVA, testngClasspath=process.env.MINIPERF_TEST_TESTNG_CP;
test('CLI discovers TestNG from the XML next to a mixed-language directory and repeats only the selected case', {
  timeout:50000,skip:!(java && testngClasspath) && 'Set MINIPERF_TEST_JAVA and MINIPERF_TEST_TESTNG_CP',
},async t=>{
  const dir=await fixture(t);
  await writeFile(join(dir,'suite','test_never.py'),'raise AssertionError()');
  await writeFile(join(dir,'suite','nested','Example.java'),`import org.testng.annotations.Test;
public class Example {
  @Test public void selected() {}
  @Test public void ignored() { throw new AssertionError(); }
}`);
  await writeFile(join(dir,'testng.xml'),'<suite name="local"><test name="chosen"><classes><class name="Example"><methods><include name="selected"/></methods></class></classes></test></suite>');
  assert.equal(await run(dir,{selenium:{command:'never-launch'},testng:{command:java,testngClasspath}},
    {iterations:2},'automatic',t.signal),2);
});

const consoleJar=process.env.MINIPERF_TEST_JUNIT_JAR;
test('CLI detects JUnit ahead of Python and selects one Java method per iteration', {
  timeout:50000,skip:!(java && consoleJar) && 'Set MINIPERF_TEST_JAVA and MINIPERF_TEST_JUNIT_JAR',
},async t=>{
  const dir=await fixture(t);
  await writeFile(join(dir,'suite','test_never.py'),'raise AssertionError()');
  await writeFile(join(dir,'suite','nested','BookTest.java'),`import org.junit.jupiter.api.Test;
public class BookTest {
  @Test public void selected() {}
  @Test public void ignored() { throw new AssertionError(); }
}`);
  const count=await run(dir,{selenium:{command:'never-launch'},junit:{command:java,consoleJar}},
    {iterations:2,'run-items':['BookTest#selected']},'automatic',t.signal);
  assert.equal(count,2);
});

test('explicit pytest isolation keeps Selenium identity for cases and samples', {
  timeout:30000,skip:!pytest && 'Set MINIPERF_TEST_PYTEST',
},async t=>{
  const dir=await fixture(t);
  await writeFile(join(dir,'test_browser.py'),'def test_browser(): pass\n');
  const events=[];
  const ctx={signal:t.signal,emit:async e=>events.push(e),reportFailure:err=>{throw err;}};
  const module=await functionalExecutors.selenium.create({runner:'pytest',scenario:{script:'test_browser.py'},
    runId:'run',sessionId:'session',runnerId:'local',scenarioId:'browser',projectDir:dir,
    moduleSettings:{command:pytest,caseIsolation:true}},ctx);
  try {
    await module.prepare(ctx);
    await module.startup(ctx);
    while (!await module.check(ctx)) {
      t.signal.throwIfAborted();
      await new Promise(resolve=>setTimeout(resolve,25));
    }
  } finally {
    await module.shutdown(ctx);
    await module.postProcess(ctx);
  }
  assert.deepEqual(events.filter(e=>e.kind==='functional-case'||e.kind==='observation').map(e=>[e.kind,e.executor,e.scenarioId]),
    [['functional-case','selenium','browser'],['observation','selenium','browser']]);
});

test('delegated streams and trace evidence remain in the declared Selenium partition', async t=>{
  const events=[];
  const ctx={signal:t.signal,emit:async e=>events.push(e)};
  const module=withSeleniumIdentity({
    async check(context) {
      await context.emit({kind:'observation',timestamp:42,executor:'nunit',workerId:'worker-1'});
      await context.emit({kind:'failed-exchange',timestamp:43,evidence:{executor:'playwright',capture_source:'playwright-trace'}});
      return true;
    },
  });
  assert.equal(await module.check(ctx),true);
  assert.deepEqual(events,[
    {kind:'observation',timestamp:42,executor:'selenium',workerId:'worker-1'},
    {kind:'failed-exchange',timestamp:43,evidence:{executor:'selenium',capture_source:'playwright-trace'}},
  ]);
});
