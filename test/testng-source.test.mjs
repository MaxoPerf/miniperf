// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp, mkdir, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {delimiter, dirname, join, resolve} from 'node:path';
import {promisify} from 'node:util';

const exec = promisify(execFile), cli = resolve('dist/cli.js');
const java = process.env.MINIPERF_TEST_JAVA, testng = process.env.MINIPERF_TEST_TESTNG_CP;
const firefox = process.env.MINIPERF_TEST_FIREFOX, driver = process.env.MINIPERF_TEST_GECKODRIVER;
const browserClient = process.env.MINIPERF_TEST_SELENIUM_JAVA_CP;

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(),'source-testng-'));
  t.after(() => rm(cwd,{recursive:true,force:true}));
  async function run(name, script, load = {}, options = {}) {
    const artifacts = join(cwd,name);
    const config = {settings:{'artifacts-dir':artifacts,'check-interval':'50ms'},modules:{testng:{command:java,...options.module}},
      execution:[{executor:'selenium',runner:'testng',scenario:{script,...options.scenario},...load}],
      reporting:options.criterion ? [{module:'passfail',criteria:[options.criterion]}] : []};
    await writeFile(join(cwd,'run.json'),JSON.stringify(config));
    let code = 0, output = '';
    try { await exec(process.execPath,[cli,'-n','run.json'],{cwd,env:{...process.env,CLASSPATH:testng,...options.env},signal:t.signal,timeout:140000}); }
    catch (error) {code=error.code;output=error.stderr+error.stdout;}
    const files = await readdir(artifacts);
    const rows = [];
    for (const file of files.filter(x => x.includes('kpis') && x.endsWith('.ldjson'))) {
      const text = (await readFile(join(artifacts,file),'utf8')).trim();
      if (text) rows.push(...text.split('\n').map(JSON.parse).filter(x=>x.outcome==='all' && x.label!=='COMBINED'));
    }
    return {code,output,count:rows.reduce((n,r)=>n+r.count,0),failed:rows.reduce((n,r)=>n+r.fail,0),labels:[...new Set(rows.map(r=>r.label))]};
  }
  return {cwd,run};
}

test('native TestNG source CLI repeats complete suites in one JVM, honors XML and rejects incomplete compilation or runs',
  {skip:(!java || !testng) && 'Set MINIPERF_TEST_JAVA and MINIPERF_TEST_TESTNG_CP', timeout:180000}, async t=>{
  const {cwd,run} = await fixture(t);
  const src = join(cwd,'src'); await mkdir(src);
  await writeFile(join(src,'LocalCase.java'),`package example;
import java.nio.file.*; import java.util.Collections; import org.testng.annotations.Test;
public class LocalCase {
  static int count;
  @Test public void visits() throws Exception {
    Files.write(Paths.get("visits"),Collections.singletonList(String.valueOf(++count)),StandardOpenOption.CREATE,StandardOpenOption.APPEND);
    Thread.sleep(100);
  }
  @Test public void excluded() { throw new AssertionError("excluded by XML"); }
}`);
  const xml = '<suite name="local"><test name="selected"><classes><class name="example.LocalCase"><methods><include name="visits"/></methods></class></classes></test></suite>';
  await writeFile(join(cwd,'testng.xml'),xml);
  const normal = await run('auto', 'src',{iterations:3});
  assert.equal(normal.code,0,normal.output); assert.deepEqual(normal.labels,['visits']); assert.equal(normal.count,3);
  assert.deepEqual((await readFile(join(cwd,'visits'),'utf8')).trim().split(/\s+/),['1','2','3']);
  const held = await run('held','src',{'hold-for':'10ms','testng-xml':'testng.xml'});
  assert.equal(held.code,0,held.output); assert.equal(held.count,1);
  assert.deepEqual(await readdir(src),['LocalCase.java']);
  await writeFile(join(src,'LocalCase.java'),'class Broken { missing }');
  const broken = await run('compile-error','src');
  assert.equal(broken.code,1); assert.match(broken.output,/TestNG compilation failed/); assert.equal(broken.count,0);
  await writeFile(join(src,'LocalCase.java'),'package example; import org.testng.annotations.Test; public class LocalCase { @Test public void visits() { System.exit(0); } }');
  const partial = await run('partial','src',{iterations:2});
  assert.equal(partial.code,1); assert.match(partial.output,/Incomplete native TestNG suite/); assert.equal(partial.count,0);
});

test('native Selenium TestNG source CLI measures real Firefox page titles per iteration and applies failure criteria',
  {skip:(!java || !testng || !browserClient || !firefox || !driver) && 'Set the Java, TestNG, Selenium Java classpath, Firefox and geckodriver test paths', timeout:240000},async t=>{
  const {cwd,run} = await fixture(t);
  let title = 'Local fixture', hits = 0;
  const server = createServer((req,res)=>{
    if (req.url === '/fixture') hits++;
    res.writeHead(200,{'content-type':'text/html'}).end('<title>'+title+'</title>');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  await writeFile(join(cwd,'BrowserCase.java'),`package example;
import org.openqa.selenium.firefox.FirefoxDriver;
import org.testng.annotations.*;
import org.testng.Assert;
public class BrowserCase {
  private FirefoxDriver driver;
  @BeforeMethod public void open() { driver = new FirefoxDriver(); }
  @AfterMethod public void close() { driver.quit(); }
  @Test public void pageTitle() {
    driver.get("http://127.0.0.1:${server.address().port}/fixture");
    Assert.assertEquals(driver.getTitle(), "Local fixture");
  }
}`);
  const options = {scenario:{'additional-classpath':browserClient.split(delimiter)},env:{MOZ_HEADLESS:'1',HOME:cwd,
    PATH:[dirname(driver),dirname(firefox),process.env.PATH].join(delimiter),
    JAVA_TOOL_OPTIONS:`-Dwebdriver.gecko.driver=${driver} -Dwebdriver.firefox.bin=${firefox}`,
    NO_PROXY:'localhost,127.0.0.1',HTTP_PROXY:'http://127.0.0.1:9',HTTPS_PROXY:'http://127.0.0.1:9'}};
  for (const [name,iterations,expected] of [['passing',2,0],['wrong-title',2,0],['criterion',1,3]]) {
    if (name!=='passing') title='Other title';
    hits=0;
    const r=await run(name,'BrowserCase.java',{iterations},{...options,...(name==='criterion' && {criterion:'fail>0'})});
    assert.equal(r.code,expected,r.output); assert.equal(hits,iterations);
    assert.deepEqual(r.labels,['pageTitle']); assert.equal(r.count,iterations); assert.equal(r.failed,name==='passing' ? 0 : iterations);
  }
});

test('completed TestNG suites keep a replayable private artifact without exception details',
  {skip:(!java || !testng) && 'Set MINIPERF_TEST_JAVA and MINIPERF_TEST_TESTNG_CP', timeout:60000},async t=>{
  const {cwd,run}=await fixture(t);
  await writeFile(join(cwd,'Shop.java'),`import org.testng.annotations.Test;
public class Shop {
  @Test public void visits() {}
  @Test public void purchase() { throw new AssertionError("private diagnostic"); }
}`);
  const result=await run('retain','Shop.java',{iterations:2});
  assert.equal(result.count,4,result.output);
  const dirs=(await readdir(join(cwd,'retain'))).filter(x=>x.startsWith('testng-'));
  assert.equal(dirs.length,1);
  const file=join(cwd,'retain',dirs[0],'testng-results.tsv');
  const bytes=await readFile(file);
  const {readTestngCases}=await import('../dist/executors/functional/testng-source.js');
  const cases=readTestngCases(bytes);
  assert.equal(cases.length,4);
  assert.ok(cases.every(c=>!c.message&&!c.stacktrace));
  const {readNativeReport}=await import('@maxoperf/miniperf');
  const transactions=[...readNativeReport('testng-tsv',bytes,'checkout')].filter(e=>e.kind==='observation');
  assert.equal(transactions.length,4);
  assert.equal(transactions.filter(e=>e.outcome==='failed_assertion').length,2);
});

// feature: workloadKeys/additional-classpath
test('TestNG runs precompiled JAR cases with a separate dependency and XML method and group selection',
  {skip:(!java || !testng) && 'Set MINIPERF_TEST_JAVA and MINIPERF_TEST_TESTNG_CP', timeout:90000}, async t=>{
  const {cwd,run}=await fixture(t);
  const tool=name=>join(dirname(java),process.platform==='win32'?name+'.exe':name);
  const classes=join(cwd,'classes');
  await mkdir(classes);
  await writeFile(join(cwd,'Stock.java'),'package deps; public class Stock { public static int quantity() { return 7; } }');
  await writeFile(join(cwd,'Cart.java'),`package shop;
import org.testng.annotations.Test;
public class Cart {
  @Test(groups="smoke") public void reserve() { if (deps.Stock.quantity()!=7) throw new AssertionError(); }
  @Test(groups="smoke") public void release() {}
  @Test(groups="other") public void cancel() {}
}`);
  const opts={cwd,signal:t.signal};
  await exec(tool('javac'),['-proc:none','-cp',testng,'-d',classes,'Stock.java','Cart.java'],opts);
  await exec(tool('jar'),['cf','dependency.jar','-C',classes,'deps'],opts);
  await exec(tool('jar'),['cf','orders.jar','-C',classes,'shop'],opts);
  await writeFile(join(cwd,'selected.xml'),`<suite name="local"><test name="selected">
    <classes><class name="shop.Cart"><methods><include name="reserve"/></methods></class></classes>
  </test></suite>`);
  const selected=await run('selected','classes',{iterations:3,'testng-xml':'selected.xml'});
  assert.equal(selected.code,0,selected.output);
  assert.deepEqual(selected.labels,['reserve']);
  assert.equal(selected.count,3);
  assert.equal(selected.failed,0);
  await rm(classes,{recursive:true});
  await writeFile(join(cwd,'smoke.xml'),`<suite name="local"><test name="group">
    <groups><run><include name="smoke"/></run></groups>
    <classes><class name="shop.Cart"/></classes>
  </test></suite>`);
  const options={scenario:{'additional-classpath':['dependency.jar']}};
  const group=await run('group','orders.jar',{iterations:2,'testng-xml':'smoke.xml'},options);
  assert.equal(group.code,0,group.output);
  assert.deepEqual(group.labels.sort(),['release','reserve']);
  assert.equal(group.count,4);
  assert.equal(group.failed,0);
  const all=await run('all','orders.jar',{iterations:2},options);
  assert.equal(all.code,0,all.output);
  assert.deepEqual(all.labels.sort(),['cancel','release','reserve']);
  assert.equal(all.count,6);
  assert.equal(all.failed,0);
});

test('explicit TestNG runner compiles only Java in a mixed-language directory and rejects Ruby alone',
  {skip:(!java || !testng) && 'Set MINIPERF_TEST_JAVA and MINIPERF_TEST_TESTNG_CP', timeout:60000}, async t=>{
  const {cwd,run}=await fixture(t);
  const src=join(cwd,'mixed');
  await mkdir(src);
  await writeFile(join(src,'spec.rb'),'raise "unexpected Ruby execution"');
  const ruby=await run('unsupported','mixed');
  assert.equal(ruby.code,1,ruby.output);
  assert.match(ruby.output,/TestNG requires Java/);
  assert.equal(ruby.count,0);
  await writeFile(join(src,'test_wrong.py'),'raise AssertionError("unexpected Python execution")');
  await mkdir(join(src,'nested'));
  await writeFile(join(src,'nested','Inventory.java'),
    'package shop; public class Inventory { @org.testng.annotations.Test public void count() {} }');
  const mixed=await run('override','mixed',{iterations:2});
  assert.equal(mixed.code,0,mixed.output);
  assert.deepEqual(mixed.labels,['count']);
  assert.equal(mixed.count,2);
  assert.equal(mixed.failed,0);
  assert.deepEqual(await readdir(join(src,'nested')),['Inventory.java']);
});
