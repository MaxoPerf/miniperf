// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';

const cli=resolve('dist/cli.js');
const {MINIPERF_TEST_JAVA:java,MINIPERF_TEST_JUNIT_JAR:consoleJar,MINIPERF_TEST_TESTNG_CP:testngClasspath}=process.env;

/** Runs the Java suite in `src` and returns the measured case names. */
async function suite(t,files){
  const cwd=await mkdtemp(join(tmpdir(),'workload-java-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  await mkdir(join(cwd,'src'));
  for(const [name,text] of Object.entries(files))await writeFile(join(cwd,name),text);
  return async(name,executor,settings={},extra={},scenario={})=>{
    await writeFile(join(cwd,name+'.yml'),JSON.stringify({settings:{'artifacts-dir':name,'check-interval':'50ms'},modules:{[executor]:{command:java,...settings}},
      execution:[{executor,scenario:'suite',...extra}],scenarios:{suite:{script:'src',...scenario}}}));
    const {code,text}=await new Promise(done=>execFile(process.execPath,[cli,'-n',name+'.yml'],{cwd,env:{...process.env,HOME:cwd},timeout:60000},(error,stdout,stderr)=>done({code:error?.code??0,text:stdout+stderr})));
    const rows=(await readFile(join(cwd,name,'maxoperf-kpis.ldjson'),'utf8').catch(()=>'')).split('\n').filter(Boolean).map(line=>JSON.parse(line));
    return {code,text,cases:rows.filter(row=>row.outcome==='all'&&row.label!=='COMBINED').map(row=>row.label.split('::').at(-1).replace('()','')).sort(),
      version:await readFile(join(cwd,'version'),'utf8').catch(()=>'')};
  };
}
// The class file format of the running suite shows the compiler target: 52 is Java 8 and 55 is Java 11.
const version=name=>`try (java.io.InputStream in = ${name}.class.getResourceAsStream("${name}.class")) {
    byte[] head = new byte[8]; in.read(head); java.nio.file.Files.write(java.nio.file.Paths.get("version"), Integer.toString(head[7]).getBytes()); }`;

// feature: workloadKeys/junit workloadKeys/consoleJar workloadKeys/junit-version workloadKeys/run-items workloadKeys/include-categories workloadKeys/exclude-categories workloadKeys/compile-target-java
test('JUnit settings select the cases, the engine and the compiler target',{timeout:120000,skip:(!java||!consoleJar)&&'Set MINIPERF_TEST_JAVA and MINIPERF_TEST_JUNIT_JAR'},async t=>{
  const run=await suite(t,{'src/ShopTest.java':`import org.junit.jupiter.api.*;
public class ShopTest {
  @Test @Tag("smoke") void open() throws Exception { ${version('ShopTest')} }
  @Test @Tag("smoke") @Tag("slow") void pay() {}
  @Test void refund() {}
}`});
  const settings={consoleJar},cases=async(...args)=>{const result=await run(...args);assert.equal(result.code,0,args[0]+': '+result.text);return result;};
  const all=await cases('all','junit',settings);
  assert.deepEqual([all.cases,all.version],[['open','pay','refund'],'52']);
  const target=await cases('target','junit',{...settings,'compile-target-java':11,'junit-version':5});
  assert.deepEqual([target.cases,target.version],[['open','pay','refund'],'55']);
  assert.deepEqual((await cases('items','junit',settings,{'run-items':['ShopTest#refund']})).cases,['refund']);
  assert.deepEqual((await cases('tags','junit',settings,{},{'include-categories':['smoke'],'exclude-categories':['slow']})).cases,['open']);
  for(const [name,config,message] of [['old-engine',{...settings,'junit-version':4},/JUnit/],['engine',{...settings,'junit-version':3},/Invalid JUnit version/],
    ['release',{...settings,'compile-target-java':'latest'},/Invalid JUnit compile-target-java/],['console',{consoleJar:'missing.jar'},/missing\.jar|console JAR/]]){
    const refused=await run(name,'junit',config);
    assert.deepEqual([refused.code,refused.cases],[1,[]],name+': '+refused.text);
    assert.match(refused.text,message);
  }
});

// feature: workloadKeys/testng workloadKeys/testngClasspath workloadKeys/autodetect-xml workloadKeys/testng-xml workloadKeys/testClass
test('TestNG settings select the suite file or a class',{timeout:120000,skip:(!java||!testngClasspath)&&'Set MINIPERF_TEST_JAVA and MINIPERF_TEST_TESTNG_CP'},async t=>{
  const xml=(name,method)=>`<suite name="${name}"><test name="${name}"><classes><class name="Shop"><methods><include name="${method}"/></methods></class></classes></test></suite>`;
  const run=await suite(t,{'src/Shop.java':`import org.testng.annotations.Test;
public class Shop {
  @Test public void open() throws Exception { ${version('Shop')} }
  @Test public void pay() {}
}`,'src/Admin.java':'import org.testng.annotations.Test;\npublic class Admin { @Test public void audit() {} }','testng.xml':xml('nearby','open'),'other.xml':xml('other','pay')});
  const settings={testngClasspath};
  for(const [name,config,extra,expected] of [
    ['nearby',settings,{},['open']],['disabled',{...settings,'autodetect-xml':false},{},['audit','open','pay']],
    ['named',settings,{'testng-xml':'other.xml'},['pay']],['class',{...settings,testClass:'Admin'},{},['audit']],
  ]){
    const result=await run(name,'testng',config,extra);
    assert.equal(result.code,0,name+': '+result.text);
    assert.deepEqual(result.cases,expected,name);
  }
  for(const [name,config,extra] of [['xml',settings,{'testng-xml':'missing.xml'}],['classpath',{testngClasspath:'missing.jar'},{}]]){
    const refused=await run(name,'testng',config,extra);
    assert.deepEqual([refused.code,refused.cases],[1,[]],name+': '+refused.text);
  }
});
