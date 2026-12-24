// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { functionalExecutors } from '../dist/executors/functional.js';
async function execute(id, dir, file, command) {
  const events = [], context = {signal:new AbortController().signal, emit:async e=>events.push(e), reportFailure:()=>{}};
  const instance = await functionalExecutors[id].create({scenario:{script:file},scenarioName:'suite',projectDir:dir,moduleSettings:{command}},context);
  let error; try { await instance.prepare(context); await instance.startup(context); while (!await instance.check(context)) await new Promise(r=>setTimeout(r,20)); } catch (e) { error=e; } finally { await instance.shutdown(context); await instance.postProcess(context); }
  return {events,error};
}
// feature: executors/mocha
test('native Mocha distinguishes assertion failures, runtime errors and pending cases', {skip:!process.env.MINIPERF_TEST_MOCHA && 'Set MINIPERF_TEST_MOCHA to run the native Mocha suite'}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'functional-mocha-'));
  try {
    await writeFile(join(dir, 'cases.cjs'), `
      const assert = require('node:assert');
      describe('suite', () => {
        it('passes', () => assert.ok(true));
        it('fails', () => assert.ok(false));
        it('runtime', () => { throw new TypeError('fixture exception'); });
        it.skip('skipped', () => {});
      });
    `);
    const {events, error} = await execute('mocha', dir, 'cases.cjs', process.env.MINIPERF_TEST_MOCHA);
    assert.ok(error);
    assert.deepEqual(events.filter(e => e.kind === 'functional-case').map(e => e.status).sort(), ['failed', 'failed', 'passed', 'skipped']);
    assert.equal(events.find(e => e.kind === 'observation' && e.label === 'suite fails')?.outcome, 'failed_assertion');
    assert.equal(events.find(e => e.kind === 'replay-unclassified' && e.label === 'suite runtime')?.failureObserved, true);
  } finally { await rm(dir, {recursive: true, force: true}); }
});

// feature: executors/newman
test('native Newman distinguishes assertion failures and runtime errors on a real HTTP target', {skip:!process.env.MINIPERF_TEST_NEWMAN && 'Set MINIPERF_TEST_NEWMAN to run the native Newman suite'}, async () => {
  let count = 0;
  const server = createServer((_req, res) => {
    count++;
    res.writeHead(200, {'content-type': 'application/json'}).end('{"ok":true}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const dir = await mkdtemp(join(tmpdir(), 'functional-newman-'));
  try {
    const request = {method: 'GET', url: `http://127.0.0.1:${server.address().port}/`};
    const item = (name, code) => ({name, request, event: [{listen: 'test', script: {type: 'text/javascript', exec: [code]}}]});
    const collection = {info: {name: 'example', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json'}, item: [
      item('status', "pm.test('status', () => pm.response.to.have.status(201));"),
      item('runtime', "pm.test('runtime', () => { throw new TypeError('fixture exception'); });")
    ]};
    await writeFile(join(dir, 'collection.json'), JSON.stringify(collection));
    const {events, error} = await execute('newman', dir, 'collection.json', process.env.MINIPERF_TEST_NEWMAN);
    assert.equal(error, undefined);
    assert.equal(count, 2);
    assert.deepEqual(events.filter(e => e.kind === 'functional-case').map(e => e.status), ['failed', 'failed']);
    const assertion = events.find(e => e.kind === 'observation' && e.label === 'status');
    assert.equal(assertion?.outcome, 'failed_assertion');
    assert.equal(assertion.responseCode, '200');
    assert.equal(events.find(e => e.kind === 'replay-unclassified' && e.label === 'runtime')?.failureObserved, true);
  } finally {
    await rm(dir, {recursive: true, force: true});
    await new Promise(resolve => server.close(resolve));
  }
});

// feature: executors/robot
test('native Robot suite preserves passing, failed and skipped cases', {skip:!process.env.MINIPERF_TEST_ROBOT && 'Set MINIPERF_TEST_ROBOT to run the native Robot suite'}, async () => {
  const dir=await mkdtemp(join(tmpdir(),'functional-robot-'));
  try { await writeFile(join(dir,'cases.robot'), '*** Test Cases ***\nPass case\n    Should Be Equal    a    a\nFail case\n    Should Be Equal    a    b\nSkip case\n    Skip    disabled\n');
    const {events,error}=await execute('robot',dir,'cases.robot',process.env.MINIPERF_TEST_ROBOT);
    assert.equal(error, undefined);
    assert.deepEqual(events.filter(e=>e.kind==='functional-case').map(e=>e.status).sort(),['failed','passed','skipped']);
    for (const tier of ['transaction','step']) {
      const measured=events.filter(e=>e.kind==='observation' && e.sampleKind===tier);
      assert.deepEqual(measured.map(e=>e.outcome).sort(),['failed_assertion','passed']);
      assert.ok(measured.every(e=>Number.isFinite(e.elapsedMs) && e.elapsedMs>=0));
    }
  } finally {await rm(dir,{recursive:true,force:true});}
});

// feature: executors/junit
test('native JUnit console executes compiled suite and preserves results', {skip:(!process.env.MINIPERF_TEST_JAVA || !process.env.MINIPERF_TEST_JUNIT_JAR || !process.env.MINIPERF_TEST_ECJ_JAR) && 'Set MINIPERF_TEST_JAVA, MINIPERF_TEST_JUNIT_JAR and MINIPERF_TEST_ECJ_JAR'}, async () => {
  const {spawnSync} = await import('node:child_process'); const dir=await mkdtemp(join(tmpdir(),'functional-junit-'));
  try { const file=join(dir,'ExampleTest.java'); await writeFile(file, `import org.junit.jupiter.api.*; public class ExampleTest { @Test void passes() {} @Test void fails() { Assertions.fail("oops"); } @Test @Disabled void skipped() {} }`);
    const compile=spawnSync(process.env.MINIPERF_TEST_JAVA,['-jar',process.env.MINIPERF_TEST_ECJ_JAR,'-17','-cp',process.env.MINIPERF_TEST_JUNIT_JAR,'-d',dir,file],{encoding:'utf8'}); assert.equal(compile.status,0,compile.stderr);
    const events=[], context={signal:new AbortController().signal,emit:async e=>events.push(e),reportFailure:()=>{}};
    const instance=await functionalExecutors.junit.create({scenario:{script:dir},scenarioName:'java',projectDir:dir,moduleSettings:{command:process.env.MINIPERF_TEST_JAVA,consoleJar:process.env.MINIPERF_TEST_JUNIT_JAR}},context);
    let error; try {await instance.prepare(context);await instance.startup(context);while(!await instance.check(context))await new Promise(r=>setTimeout(r,20));}catch(e){error=e;}finally{await instance.shutdown(context);await instance.postProcess(context);}
    assert.ok(error);assert.deepEqual(events.filter(e=>e.kind==='functional-case').map(e=>e.status).sort(),['failed','passed','skipped']);
  } finally {await rm(dir,{recursive:true,force:true});}
});

// feature: executors/testng
test('native TestNG runs compiled classes and preserves case verdicts', {skip:(!process.env.MINIPERF_TEST_JAVA || !process.env.MINIPERF_TEST_TESTNG_CP || !process.env.MINIPERF_TEST_ECJ_JAR) && 'Set MINIPERF_TEST_JAVA, MINIPERF_TEST_TESTNG_CP and MINIPERF_TEST_ECJ_JAR'}, async () => {
  const {spawnSync} = await import('node:child_process'); const dir=await mkdtemp(join(tmpdir(),'functional-testng-'));
  try {const file=join(dir,'ExampleTest.java');await writeFile(file, `import org.testng.annotations.Test; import org.testng.Assert; public class ExampleTest { @Test public void pass() {} @Test public void fail() { Assert.fail("oops"); } }`);
    const compile=spawnSync(process.env.MINIPERF_TEST_JAVA,['-jar',process.env.MINIPERF_TEST_ECJ_JAR,'-17','-cp',process.env.MINIPERF_TEST_TESTNG_CP,'-d',dir,file],{encoding:'utf8'});assert.equal(compile.status,0,compile.stderr);
    const events=[], context={signal:new AbortController().signal,emit:async e=>events.push(e),reportFailure:()=>{}};
    const instance=await functionalExecutors.testng.create({scenario:{script:dir},scenarioName:'java',projectDir:dir,moduleSettings:{command:process.env.MINIPERF_TEST_JAVA,testngClasspath:process.env.MINIPERF_TEST_TESTNG_CP,testClass:'ExampleTest'}},context);
    let error;try{await instance.prepare(context);await instance.startup(context);while(!await instance.check(context))await new Promise(r=>setTimeout(r,20));}catch(e){error=e;}finally{await instance.shutdown(context);await instance.postProcess(context);}
    assert.ok(error);assert.deepEqual(events.filter(e=>e.kind==='functional-case').map(e=>e.status).sort(),['failed','passed']);
  } finally {await rm(dir,{recursive:true,force:true});}
});

// feature: executors/nunit
test('native NUnit project reports pass and failure through dotnet', {skip:(!process.env.MINIPERF_TEST_DOTNET || !process.env.MINIPERF_TEST_NUGET_PACKAGES) && 'Set MINIPERF_TEST_DOTNET and MINIPERF_TEST_NUGET_PACKAGES'}, async () => {
  const dir=await mkdtemp(join(tmpdir(),'functional-nunit-'));
  try { await writeFile(join(dir,'cases.csproj'), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework><IsTestProject>true</IsTestProject></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.NET.Test.Sdk" Version="17.12.0"/><PackageReference Include="NUnit" Version="4.3.2"/><PackageReference Include="NUnit3TestAdapter" Version="5.0.0"/></ItemGroup></Project>`);
    await writeFile(join(dir,'Tests.cs'),`using NUnit.Framework; public class Tests { [Test] public void Pass() { Assert.That(System.Environment.GetEnvironmentVariable("CopyRetryCount"), Is.EqualTo("100")); } [Test] public void Fail() { Assert.That(1, Is.EqualTo(2)); } }`);
    const {events,error}=await execute('nunit',dir,'cases.csproj',process.env.MINIPERF_TEST_DOTNET);
    assert.ok(error);assert.deepEqual(events.filter(e=>e.kind==='functional-case').map(e=>e.status).sort(),['failed','passed']);
    const dll=join(dir,'bin/Debug/net8.0/cases.dll'); const assembly=await execute('nunit',dir,dll,process.env.MINIPERF_TEST_DOTNET);assert.ok(assembly.error);assert.deepEqual(assembly.events.filter(e=>e.kind==='functional-case').map(e=>e.status).sort(),['failed','passed']);
    const selected=[],ctx={signal:new AbortController().signal,emit:async e=>selected.push(e),reportFailure:()=>{},registerControl:()=>assert.fail('VSTest filter has no resizable native worker handle')};const instance=await functionalExecutors.nunit.create({scenario:{script:dll},projectDir:dir,moduleSettings:{command:process.env.MINIPERF_TEST_DOTNET,testFilter:'FullyQualifiedName~Pass'}},ctx);try{await instance.prepare(ctx);await instance.startup(ctx);while(!await instance.check(ctx))await new Promise(r=>setTimeout(r,20));}finally{await instance.shutdown(ctx);await instance.postProcess(ctx);}assert.equal(selected.filter(e=>e.kind==='functional-case').length,1);assert.equal(selected.find(e=>e.kind==='functional-case').status,'passed');
  } finally {await rm(dir,{recursive:true,force:true});}
});

// feature: executors/xunit
test('native xUnit project reports pass and failure through dotnet', {skip:(!process.env.MINIPERF_TEST_DOTNET || !process.env.MINIPERF_TEST_NUGET_PACKAGES) && 'Set MINIPERF_TEST_DOTNET and MINIPERF_TEST_NUGET_PACKAGES'}, async () => {
  const dir=await mkdtemp(join(tmpdir(),'functional-xunit-'));
  try { await writeFile(join(dir,'cases.csproj'), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework><IsTestProject>true</IsTestProject></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.NET.Test.Sdk" Version="17.12.0"/><PackageReference Include="xunit" Version="2.9.3"/><PackageReference Include="xunit.runner.visualstudio" Version="3.0.2"/></ItemGroup></Project>`);
    await writeFile(join(dir,'Tests.cs'),`using Xunit; public class Tests { [Fact] public void Pass() { Assert.Equal("100",System.Environment.GetEnvironmentVariable("CopyRetryCount")); } [Fact] public void Fail() { Assert.Equal(1,2); } [Fact(Skip="disabled")] public void Skip() {} }`);
    const {events,error}=await execute('xunit',dir,'cases.csproj',process.env.MINIPERF_TEST_DOTNET);
    assert.ok(error);assert.deepEqual(events.filter(e=>e.kind==='functional-case').map(e=>e.status).sort(),['failed','passed','skipped']);
    const selected=[],ctx={signal:new AbortController().signal,emit:async e=>selected.push(e),reportFailure:()=>{},registerControl:()=>assert.fail('VSTest filter has no resizable native worker handle')};const instance=await functionalExecutors.xunit.create({scenario:{script:join(dir,'bin/Debug/net8.0/cases.dll')},projectDir:dir,moduleSettings:{command:process.env.MINIPERF_TEST_DOTNET,testFilter:'FullyQualifiedName~Pass'}},ctx);try{await instance.prepare(ctx);await instance.startup(ctx);while(!await instance.check(ctx))await new Promise(r=>setTimeout(r,20));}finally{await instance.shutdown(ctx);await instance.postProcess(ctx);}assert.equal(selected.filter(e=>e.kind==='functional-case').length,1);assert.equal(selected.find(e=>e.kind==='functional-case').status,'passed');
  } finally {await rm(dir,{recursive:true,force:true});}
});

// feature: executors/selenium
test('native Selenium Python case drives real Chrome against loopback', {skip:(!process.env.MINIPERF_TEST_SELENIUM_PYTEST || !process.env.MINIPERF_TEST_CHROMEDRIVER || !process.env.MINIPERF_TEST_CHROME) && 'Set MINIPERF_TEST_SELENIUM_PYTEST, MINIPERF_TEST_CHROMEDRIVER and MINIPERF_TEST_CHROME'}, async () => {
  let count=0; const server=createServer((req,res)=>{count++;res.writeHead(200,{'content-type':'text/html'});res.end('<title>Local fixture</title>');}); await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const dir=await mkdtemp(join(tmpdir(),'functional-selenium-'));
  try {await writeFile(join(dir,'test_browser.py'),`from selenium import webdriver\nfrom selenium.webdriver.chrome.service import Service\ndef test_browser():\n    options=webdriver.ChromeOptions()\n    options.binary_location=${JSON.stringify(process.env.MINIPERF_TEST_CHROME)}\n    options.add_argument('--headless=new')\n    options.add_argument('--no-sandbox')\n    driver=webdriver.Chrome(service=Service(${JSON.stringify(process.env.MINIPERF_TEST_CHROMEDRIVER)}), options=options)\n    try:\n        driver.get('http://127.0.0.1:${server.address().port}/')\n        assert driver.title == 'Local fixture'\n    finally:\n        driver.quit()\n`);
    const {events,error}=await execute('selenium',dir,'test_browser.py',process.env.MINIPERF_TEST_SELENIUM_PYTEST);assert.equal(error,undefined);assert.ok(count>=1);const row=events.find(e=>e.kind==='observation');assert.equal(row.executor,'selenium');assert.equal(row.outcome,'passed');
  } finally {await rm(dir,{recursive:true,force:true});await new Promise(r=>server.close(r));}
});

test('native Apiritif Python script executes real HTTP request', {skip:!process.env.MINIPERF_TEST_APIRITIF_PYTEST && 'Set MINIPERF_TEST_APIRITIF_PYTEST to run the native Apiritif suite'}, async () => {
  let count=0; const server=createServer((req,res)=>{count++;res.writeHead(200,{'content-type':'text/plain'});res.end('ready');});await new Promise(r=>server.listen(0,'127.0.0.1',r));const dir=await mkdtemp(join(tmpdir(),'functional-apiritif-'));
  try {await writeFile(join(dir,'test_http.py'), `import apiritif\ndef test_http():\n    response = apiritif.http.get('http://127.0.0.1:${server.address().port}/')\n    assert response.status_code == 200\n`);
    const {events,error}=await execute('apiritif',dir,'test_http.py',process.env.MINIPERF_TEST_APIRITIF_PYTEST);assert.equal(error,undefined);assert.equal(count,1);const row=events.find(e=>e.kind==='observation');assert.equal(row.executor,'apiritif');assert.equal(row.outcome,'passed');
  } finally {await rm(dir,{recursive:true,force:true});await new Promise(r=>server.close(r));}
});

// feature: executors/wdio
test('native WDIO drives Chrome and exports JUnit results', {skip:(!process.env.MINIPERF_TEST_WDIO || !process.env.MINIPERF_TEST_WDIO_NODE_MODULES || !process.env.MINIPERF_TEST_CHROMEDRIVER || !process.env.MINIPERF_TEST_CHROME) && 'Set MINIPERF_TEST_WDIO, MINIPERF_TEST_WDIO_NODE_MODULES, MINIPERF_TEST_CHROMEDRIVER and MINIPERF_TEST_CHROME'}, async () => {
  const {spawn}=await import('node:child_process'); const {symlink}=await import('node:fs/promises');
  const server=createServer((req,res)=>{res.writeHead(200,{'content-type':'text/html'});res.end('<title>WDIO target</title>');});await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const socket=createServer();await new Promise(r=>socket.listen(0,'127.0.0.1',r));const port=socket.address().port;await new Promise(r=>socket.close(r));
  const driver=spawn(process.env.MINIPERF_TEST_CHROMEDRIVER,[`--port=${port}`],{stdio:'ignore'}); let driverError;const driverClosed=new Promise(resolve=>{driver.once('error',e=>{driverError=e;resolve()});driver.once('close',resolve)}); const dir=await mkdtemp(join(tmpdir(),'functional-wdio-'));
  try {const deadline=Date.now()+10000;for(;;){if(driverError)throw driverError;if(driver.exitCode!==null)throw new Error('ChromeDriver exited before readiness');try{const response=await fetch(`http://127.0.0.1:${port}/status`,{signal:AbortSignal.timeout(500)});const body=await response.json();if(response.ok && body.value?.ready)break;}catch{}if(Date.now()>deadline)throw new Error('ChromeDriver readiness timed out');await new Promise(r=>setTimeout(r,50));}await symlink(process.env.MINIPERF_TEST_WDIO_NODE_MODULES,join(dir,'node_modules')); await writeFile(join(dir,'case.cjs'),`const assert=require('node:assert'); describe('browser',()=>{it('loads target',async()=>{await browser.url('http://127.0.0.1:${server.address().port}/'); assert.equal(await browser.getTitle(),'WDIO target')});});`);
    await writeFile(join(dir,'wdio.conf.mjs'),`export const config={runner:'local', hostname:'127.0.0.1',port:${port},path:'/',specs:[${JSON.stringify(join(dir,'case.cjs'))}],maxInstances:1,capabilities:[{browserName:'chrome','goog:chromeOptions':{binary:${JSON.stringify(process.env.MINIPERF_TEST_CHROME)},args:['--headless=new','--no-sandbox']}}],framework:'mocha',reporters:[['junit',{outputDir:process.env.MINIPERF_REPORT_DIR,outputFileFormat:()=> 'report.xml'}]],logLevel:'error'};`);
    const {events,error}=await execute('wdio',dir,'wdio.conf.mjs',process.env.MINIPERF_TEST_WDIO);assert.equal(error,undefined);assert.equal(events.filter(e=>e.kind==='observation').length,1);assert.equal(events.find(e=>e.kind==='observation').outcome,'passed');
  } finally {if(driver.exitCode===null && driver.signalCode===null)driver.kill('SIGTERM');const timer=setTimeout(()=>driver.kill('SIGKILL'),3000);try{await driverClosed}finally{clearTimeout(timer)}await rm(dir,{recursive:true,force:true});await new Promise(r=>server.close(r));}
});

test('generated Apiritif requests issue configured method, headers and body', {skip:!process.env.MINIPERF_TEST_APIRITIF_PYTEST && 'Set MINIPERF_TEST_APIRITIF_PYTEST'}, async()=>{
 let observed;const server=createServer((req,res)=>{const chunks=[];req.on('data',x=>chunks.push(x));req.on('end',()=>{observed={method:req.method,header:req.headers['x-fixture'],body:Buffer.concat(chunks).toString()};res.writeHead(200);res.end('ok')})});await new Promise(r=>server.listen(0,'127.0.0.1',r));const dir=await mkdtemp(join(tmpdir(),'generated-apiritif-'));
 try { const events=[],ctx={signal:new AbortController().signal,emit:async e=>events.push(e),reportFailure:()=>{}};const instance=await functionalExecutors.apiritif.create({scenario:{requests:[{url:`http://127.0.0.1:${server.address().port}/`,method:'POST',headers:{'X-Fixture':'yes'},body:'fixture body'}]},projectDir:dir,moduleSettings:{command:process.env.MINIPERF_TEST_APIRITIF_PYTEST}},ctx);try{await instance.prepare(ctx);await instance.startup(ctx);while(!await instance.check(ctx))await new Promise(r=>setTimeout(r,20));}finally{await instance.shutdown(ctx);await instance.postProcess(ctx);}assert.deepEqual(observed,{method:'POST',header:'yes',body:'fixture body'});assert.equal(events.filter(x=>x.kind==='observation').length,1);
 }finally{await rm(dir,{recursive:true,force:true});await new Promise(r=>server.close(r));}
});

test('generated Apiritif HTTP errors fail the test', {skip:!process.env.MINIPERF_TEST_APIRITIF_PYTEST && 'Set MINIPERF_TEST_APIRITIF_PYTEST'}, async()=>{
 const server=createServer((req,res)=>{res.writeHead(503);res.end('down')});await new Promise(r=>server.listen(0,'127.0.0.1',r));const dir=await mkdtemp(join(tmpdir(),'generated-apiritif-error-'));
 try { const events=[],ctx={signal:new AbortController().signal,emit:async e=>events.push(e),reportFailure:()=>{}};const instance=await functionalExecutors.apiritif.create({scenario:{requests:[`http://127.0.0.1:${server.address().port}/`]},projectDir:dir,moduleSettings:{command:process.env.MINIPERF_TEST_APIRITIF_PYTEST}},ctx);let error;try{await instance.prepare(ctx);await instance.startup(ctx);while(!await instance.check(ctx))await new Promise(r=>setTimeout(r,20));}catch(e){error=e}finally{await instance.shutdown(ctx);await instance.postProcess(ctx);}assert.ok(error);assert.equal(events.find(x=>x.kind==='observation').outcome,'failed_assertion');
 }finally{await rm(dir,{recursive:true,force:true});await new Promise(r=>server.close(r));}
});

test('generated Selenium scenario navigates a real Chrome browser', {skip:(!process.env.MINIPERF_TEST_SELENIUM_PYTEST || !process.env.MINIPERF_TEST_CHROMEDRIVER || !process.env.MINIPERF_TEST_CHROME) && 'Set Selenium native test variables'}, async()=>{
 let count=0;const server=createServer((req,res)=>{count++;res.writeHead(200,{'content-type':'text/html'});res.end('<title>Generated</title>')});await new Promise(r=>server.listen(0,'127.0.0.1',r));const dir=await mkdtemp(join(tmpdir(),'generated-selenium-'));
 try{const events=[],ctx={signal:new AbortController().signal,emit:async e=>events.push(e),reportFailure:()=>{}};const instance=await functionalExecutors.selenium.create({scenario:{requests:[`http://127.0.0.1:${server.address().port}/`]},projectDir:dir,moduleSettings:{command:process.env.MINIPERF_TEST_SELENIUM_PYTEST,chromeBinary:process.env.MINIPERF_TEST_CHROME,driverPath:process.env.MINIPERF_TEST_CHROMEDRIVER,headless:true,noSandbox:true}},ctx);try{await instance.prepare(ctx);await instance.startup(ctx);while(!await instance.check(ctx))await new Promise(r=>setTimeout(r,20));}finally{await instance.shutdown(ctx);await instance.postProcess(ctx);}assert.ok(count>=1);assert.equal(events.filter(x=>x.kind==='observation').length,1);
 }finally{await rm(dir,{recursive:true,force:true});await new Promise(r=>server.close(r));}
});

test('native Robot directory honors variable file and tag selection', {skip:!process.env.MINIPERF_TEST_ROBOT && 'Set MINIPERF_TEST_ROBOT'}, async()=>{
 const dir=await mkdtemp(join(tmpdir(),'functional-robot-options-'));try{await writeFile(join(dir,'variables.py'),"VALUE='chosen'\n");await writeFile(join(dir,'cases.robot'),'*** Test Cases ***\nSelected\n    [Tags]    wanted\n    Should Be Equal    ${VALUE}    chosen\nExcluded\n    [Tags]    other\n    Fail    excluded case ran\n');
 const events=[],ctx={signal:new AbortController().signal,emit:async e=>events.push(e),reportFailure:()=>{}};const instance=await functionalExecutors.robot.create({scenario:{script:dir,variables:'variables.py',tags:'wanted'},projectDir:dir,moduleSettings:{command:process.env.MINIPERF_TEST_ROBOT}},ctx);try{await instance.prepare(ctx);await instance.startup(ctx);while(!await instance.check(ctx))await new Promise(r=>setTimeout(r,20));}finally{await instance.shutdown(ctx);await instance.postProcess(ctx);}assert.equal(events.filter(x=>x.kind==='functional-case').length,1);assert.equal(events.find(x=>x.kind==='functional-case').status,'passed');
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('generated Selenium executes authored type, click and assertion actions', {skip:(!process.env.MINIPERF_TEST_SELENIUM_PYTEST || !process.env.MINIPERF_TEST_CHROMEDRIVER || !process.env.MINIPERF_TEST_CHROME) && 'Set Selenium native test variables'}, async()=>{
  const submissions = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    res.setHeader('content-type', 'text/html');
    if (url.pathname === '/done') {
      submissions.push(url.searchParams.getAll('name'));
      res.end('<title>Done</title><p id="received">Saved</p>');
    } else if (url.pathname === '/') {
      res.end('<title>Form</title><form action="/done"><input id="name" name="name"><button id="submit">Submit</button></form>');
    } else {
      res.writeHead(204).end();
    }
  });
  const dir = await mkdtemp(join(tmpdir(), 'generated-selenium-actions-'));
  try {
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    const events = [];
    const ctx = {signal: new AbortController().signal, emit: async e => events.push(e), reportFailure: () => {}};
    const instance = await functionalExecutors.selenium.create({
      scenario: {requests: [{
        url: `http://127.0.0.1:${server.address().port}/`,
        // A title that is wrong on both pages can fail before the form is submitted.
        actions: [{'typeByID(name)': 'Alice'}, 'clickByID(submit)', 'waitForByID(received, visible)', 'assertTitle(Form)'],
      }]},
      projectDir: dir,
      moduleSettings: {command: process.env.MINIPERF_TEST_SELENIUM_PYTEST,
        chromeBinary: process.env.MINIPERF_TEST_CHROME, driverPath: process.env.MINIPERF_TEST_CHROMEDRIVER,
        headless: true, noSandbox: true},
    }, ctx);
    try {
      await instance.prepare(ctx);
      await instance.startup(ctx);
      await assert.rejects(async () => {
        while (!await instance.check(ctx)) await new Promise(resolve => setTimeout(resolve, 20));
      }, /selenium exited 1:/);
    } finally {
      await instance.shutdown(ctx);
      await instance.postProcess(ctx);
    }
    const observation = events.find(e => e.kind === 'observation');
    assert.equal(observation?.outcome, 'failed_assertion', observation?.error?.message);
    assert.deepEqual(submissions, [['Alice']]);
    assert.equal(events.filter(e => e.kind === 'failed-exchange').length, 0);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(dir, {recursive: true, force: true});
  }
});

test('generated Selenium captures observed failed HTTP response on Chrome', {skip:(!process.env.MINIPERF_TEST_SELENIUM_PYTEST || !process.env.MINIPERF_TEST_CHROMEDRIVER || !process.env.MINIPERF_TEST_CHROME) && 'Set Selenium native test variables'}, async()=>{
 let count=0;const server=createServer((req,res)=>{count++;res.writeHead(503,{'content-type':'text/html'});res.end('<title>Down</title>body marker token=fixture-secret')});await new Promise(r=>server.listen(0,'127.0.0.1',r));const dir=await mkdtemp(join(tmpdir(),'generated-selenium-error-'));
 try{const events=[],ctx={signal:new AbortController().signal,emit:async e=>events.push(e),reportFailure:()=>{}};const instance=await functionalExecutors.selenium.create({scenario:{requests:[{url:`http://127.0.0.1:${server.address().port}/`,actions:['assertTitle(Ready)']}]},scenarioId:'scenario',scenarioName:'browser',projectDir:dir,captureErrorBodies:true,moduleSettings:{command:process.env.MINIPERF_TEST_SELENIUM_PYTEST,chromeBinary:process.env.MINIPERF_TEST_CHROME,driverPath:process.env.MINIPERF_TEST_CHROMEDRIVER,headless:true,noSandbox:true}},ctx);let error;try{await instance.prepare(ctx);await instance.startup(ctx);while(!await instance.check(ctx))await new Promise(r=>setTimeout(r,20));}catch(e){error=e}finally{await instance.shutdown(ctx);await instance.postProcess(ctx);}assert.ok(error);assert.ok(count>=1);const evidence=events.find(e=>e.kind==='failed-exchange')?.evidence;assert.equal(evidence?.response.status,503);assert.match(Buffer.from(evidence.response.body).toString(),/body marker/);assert.equal(evidence.capture_source,'selenium-cdp');const {createEvidenceStore,readEvidence}=await import('../dist/evidence.js');const store=createEvidenceStore({path:join(dir,'saved.json'),runnerId:'n',enabled:true});store.record(evidence);store.flush();assert.ok(!JSON.stringify(readEvidence(join(dir,'saved.json'))).includes('fixture-secret'));const offEvents=[], offCtx={...ctx,emit:async e=>offEvents.push(e)};const off=await functionalExecutors.selenium.create({scenario:{requests:[{url:`http://127.0.0.1:${server.address().port}/`,actions:['assertTitle(Ready)']}]},scenarioId:'scenario',scenarioName:'browser',projectDir:dir,captureErrorBodies:false,moduleSettings:{command:process.env.MINIPERF_TEST_SELENIUM_PYTEST,chromeBinary:process.env.MINIPERF_TEST_CHROME,driverPath:process.env.MINIPERF_TEST_CHROMEDRIVER,headless:true,noSandbox:true}},offCtx);try{await off.prepare(offCtx);await off.startup(offCtx);while(!await off.check(offCtx))await new Promise(r=>setTimeout(r,20));}catch{}finally{await off.shutdown(offCtx);await off.postProcess(offCtx)}assert.equal(offEvents.filter(e=>e.kind==='failed-exchange').length,0);assert.equal(offEvents.filter(e=>e.kind==='observation').length,1);
 }finally{await rm(dir,{recursive:true,force:true});await new Promise(r=>server.close(r));}
});
