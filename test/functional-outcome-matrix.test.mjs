// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,dirname} from 'node:path';
import {loadInspection} from '../dist/inspect.js';

// TASK-1912 AC2 for the functional executors: a known pass, a failed assertion and an HTTP 500 raised by
// the client, run by each real framework through the CLI on two workers. A pass-through wrapper keeps the
// framework's own report, which is parsed here independently of MiniPerf's readers.
// No framework says that a raised HTTP error was a response code, so that case stays failed and unclassified.
const env=process.env;
const delay={ok:20,assert:40,code:60};
const caseOf=name=>/(ok|assert|code)case/i.exec(name??'')?.[1].toLowerCase();
const attr=(tag,name)=>new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

// Report parsers: each returns [{label,ms}] for the three cases, or nothing for a foreign file.
const junitXml=text=>[...text.matchAll(/<testcase\b[^>]*>/g)].map(([tag])=>({label:caseOf(attr(tag,'name')),ms:Number(attr(tag,'time'))*1000}));
const robotXml=text=>[...text.matchAll(/<test\b[^>]*\bname="(\w+)"[^>]*>([\s\S]*?)<\/test>/g)]
  .map(([,name,body])=>({label:caseOf(name),ms:Number(attr([...body.matchAll(/<status\b[^>]*>/g)].at(-1)[0],'elapsed'))*1000}));
const trx=text=>[...text.matchAll(/<UnitTestResult\b[^>]*>/g)].map(([tag])=>{
  const [h,m,s]=attr(tag,'duration').split(':').map(Number);
  return {label:caseOf(attr(tag,'testName')),ms:(h*3600+m*60+s)*1000};});
function jsonReport(text){
  const out=[];
  let parsed;try{parsed=[JSON.parse(text)];}catch{parsed=text.split('\n').flatMap(l=>{try{return [JSON.parse(l)];}catch{return [];}});}
  const visit=node=>{
    if(!node||typeof node!=='object')return;
    const title=node.title??node.fullTitle??node.item?.name??node.name;
    const ms=node.response?.responseTime??node.results?.at?.(-1)?.duration??node.tests?.[0]?.results?.at(-1)?.duration??node.duration;
    if(typeof title==='string'&&caseOf(title)&&typeof ms==='number')return void out.push({label:caseOf(title),ms});
    Object.values(node).forEach(visit);
  };
  // Mocha lists each test again under passes and failures.
  parsed.forEach(node=>visit(node?.stats&&node.tests?node.tests:node));
  return out;
}
const parse=text=>/<UnitTestResult\b/.test(text)?trx(text):/<robot\b/.test(text)?robotXml(text):/<testcase\b/.test(text)?junitXml(text):jsonReport(text);
async function reports(dir){
  const found=[];
  for(const entry of await readdir(dir,{withFileTypes:true,recursive:true})){
    if(!entry.isFile()||!/\.(xml|trx|json|jsonl|ndjson)$/.test(entry.name))continue;
    const rows=parse(await readFile(join(entry.parentPath,entry.name),'utf8')).filter(r=>r.label);
    if(new Set(rows.map(r=>r.label)).size===3)found.push({file:entry.name,rows});
  }
  return found;
}

// Runs the real command, then copies every temporary report path it was given.
async function wrapper(cwd,real){
  await mkdir(join(cwd,'native'),{recursive:true});
  const path=join(cwd,'runner');
  await writeFile(path,`#!${process.execPath}
const {spawnSync}=require('node:child_process'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const args=process.argv.slice(2);
const r=spawnSync(${JSON.stringify(real)},args,{stdio:'inherit'});
let n=0;
// Report paths only: never the tool installs that may also live under the temporary directory.
for(const value of [...args,process.env.PLAYWRIGHT_JSON_OUTPUT_NAME,process.env.MINIPERF_REPORT_DIR]) for(const token of String(value??'').split(/[=;,]/)){
  if(!path.isAbsolute(token))continue;
  const at=path.resolve(token);
  if(!at.startsWith(path.join(os.tmpdir(),'miniperf-'))&&!at.startsWith(${JSON.stringify(join(cwd,'art')+'/')}))continue;
  try{const target=path.join(${JSON.stringify(join(cwd,'native'))},String(n++));fs.mkdirSync(target,{recursive:true});
    fs.cpSync(at,path.join(target,path.basename(at)),{recursive:true,filter:s=>!s.includes('node_modules')});}catch{}
}
process.exit(r.status??1);
`,{mode:0o755});
  return path;
}

const py=(base,body)=>`from urllib.request import urlopen\n${body}`;
const pyCases=base=>py(base,`def test_okcase(): assert urlopen('${base}/ok').read()==b'ok'
def test_assertcase(): assert urlopen('${base}/assert').read()==b'ok'
def test_codecase(): urlopen('${base}/code').read()
`);
const javaBody=(base,ok)=>`static String get(String p) throws Exception { try(var s=new java.net.URL("${base}/"+p).openStream()){ return new String(s.readAllBytes()); } }
  ${ok} public void okcase() throws Exception { check(get("ok")); }
  ${ok} public void assertcase() throws Exception { check(get("assert")); }
  ${ok} public void codecase() throws Exception { get("code"); }`;
async function jar(cwd,classpath,name,source){
  await writeFile(join(cwd,`${name}.java`),source);
  const out=join(cwd,'classes');
  for(const [tool,args] of [['javac',['-cp',classpath,'-d',out,join(cwd,`${name}.java`)]],['jar',['cf',join(cwd,'cases.jar'),'-C',out,'.']]]){
    const r=spawnSync(join(dirname(env.MINIPERF_TEST_JAVA),tool),args,{encoding:'utf8'});assert.equal(r.status,0,r.stderr);
  }
}
const dotnetProject=packages=>`<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework><IsTestProject>true</IsTestProject></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.NET.Test.Sdk" Version="17.12.0"/>${packages.map(([n,v])=>`<PackageReference Include="${n}" Version="${v}"/>`).join('')}</ItemGroup></Project>`;
const csCases=(base,using,mark)=>`using ${using}; public class Tests {
  static string Get(string p) { return new System.Net.Http.HttpClient().GetStringAsync("${base}/"+p).GetAwaiter().GetResult(); }
  ${mark} public void okcase() { Assert.${using==='Xunit'?'Equal("ok",Get("ok"))':'That(Get("ok"), Is.EqualTo("ok"))'}; }
  ${mark} public void assertcase() { Assert.${using==='Xunit'?'Equal("ok",Get("assert"))':'That(Get("assert"), Is.EqualTo("ok"))'}; }
  ${mark} public void codecase() { Get("code"); } }`;
const chromeCases=base=>`import pytest
from selenium import webdriver
from selenium.webdriver.chrome.service import Service
from selenium.webdriver.common.by import By
from urllib.request import urlopen
@pytest.fixture(scope='module')
def driver():
    options=webdriver.ChromeOptions()
    options.binary_location=${JSON.stringify(env.MINIPERF_TEST_CHROME)}
    options.add_argument('--headless=new'); options.add_argument('--no-sandbox')
    d=webdriver.Chrome(service=Service(${JSON.stringify(env.MINIPERF_TEST_CHROMEDRIVER)}), options=options)
    yield d
    d.quit()
def page(d,p):
    d.get('${base}/'+p)
    return d.find_element(By.TAG_NAME,'body').text
def test_okcase(driver): assert page(driver,'ok')=='ok'
def test_assertcase(driver): assert page(driver,'assert')=='ok'
def test_codecase(driver): urlopen('${base}/code').read()
`;

const need=(...names)=>names.find(n=>!env[n]);
const engines={
  pytest:{need:need('MINIPERF_TEST_PYTEST'),real:'MINIPERF_TEST_PYTEST',
    async setup(base,cwd){await writeFile(join(cwd,'test_cases.py'),pyCases(base));return {script:'test_cases.py'};}},
  apiritif:{need:need('MINIPERF_TEST_APIRITIF_PYTEST'),real:'MINIPERF_TEST_APIRITIF_PYTEST',
    async setup(base,cwd){await writeFile(join(cwd,'test_cases.py'),`import apiritif
def get(p): return apiritif.http.get('${base}/'+p)
def test_okcase(): assert get('ok').text=='ok'
def test_assertcase(): assert get('assert').text=='ok'
def test_codecase():
    from urllib.request import urlopen
    urlopen('${base}/code').read()
`);return {script:'test_cases.py'};}},
  selenium:{need:need('MINIPERF_TEST_SELENIUM_PYTEST','MINIPERF_TEST_CHROME','MINIPERF_TEST_CHROMEDRIVER'),real:'MINIPERF_TEST_SELENIUM_PYTEST',
    async setup(base,cwd){await writeFile(join(cwd,'test_cases.py'),chromeCases(base));return {script:'test_cases.py'};}},
  playwright:{need:need('MINIPERF_TEST_PLAYWRIGHT'),real:'MINIPERF_TEST_PLAYWRIGHT',
    async setup(base,cwd){
      await symlink(resolve(dirname(env.MINIPERF_TEST_PLAYWRIGHT),'..'),join(cwd,'node_modules'));
      await writeFile(join(cwd,'cases.spec.js'),`const {test,expect}=require('@playwright/test');
for(const p of ['ok','assert','code']) test(p+'case',async({request})=>{ const r=await request.get('${base}/'+p,{failOnStatusCode:p==='code'}); expect(await r.text()).toBe('ok'); });`);
      return {script:'cases.spec.js'};}},
  mocha:{need:need('MINIPERF_TEST_MOCHA'),real:'MINIPERF_TEST_MOCHA',
    async setup(base,cwd){await writeFile(join(cwd,'cases.cjs'),`const assert=require('node:assert');
const get=async p=>{const r=await fetch('${base}/'+p); if(!r.ok)throw new Error('HTTP '+r.status); return r.text();};
for(const p of ['ok','assert','code']) it(p+'case',async()=>assert.strictEqual(await get(p),'ok'));`);return {script:'cases.cjs'};}},
  // Newman observes the response, so a status check is a classified assertion with its response code.
  newman:{need:need('MINIPERF_TEST_NEWMAN'),real:'MINIPERF_TEST_NEWMAN',codeOutcome:'failed_assertion',
    async setup(base,cwd){
      const item=p=>({name:`${p}case`,request:{method:'GET',url:`${base}/${p}`},event:[{listen:'test',script:{type:'text/javascript',
        exec:["pm.test('status and body', () => { pm.response.to.have.status(200); pm.expect(pm.response.text()).to.eql('ok'); });"]}}]});
      await writeFile(join(cwd,'c.json'),JSON.stringify({info:{name:'m',schema:'https://schema.getpostman.com/json/collection/v2.1.0/collection.json'},item:['ok','assert','code'].map(item)}));
      return {script:'c.json'};}},
  robot:{need:need('MINIPERF_TEST_ROBOT'),real:'MINIPERF_TEST_ROBOT',
    async setup(base,cwd){
      await writeFile(join(cwd,'lib.py'),`from urllib.request import urlopen\ndef fetch(p): return urlopen('${base}/'+p).read().decode()\n`);
      await writeFile(join(cwd,'cases.robot'),`*** Settings ***\nLibrary    lib.py\n*** Test Cases ***\n${['ok','assert','code'].map(p=>`${p}case\n    \${body}=    Fetch    ${p}\n    Should Be Equal    \${body}    ok\n`).join('')}`);
      return {script:'cases.robot'};}},
  junit:{need:need('MINIPERF_TEST_JAVA','MINIPERF_TEST_JUNIT_JAR'),real:'MINIPERF_TEST_JAVA',
    async setup(base,cwd){
      await jar(cwd,env.MINIPERF_TEST_JUNIT_JAR,'CasesTest',`import org.junit.jupiter.api.*; public class CasesTest {
  static void check(String s){ Assertions.assertEquals("ok",s); }
  ${javaBody(base,'@Test')} }`);
      return {script:'cases.jar',module:{consoleJar:env.MINIPERF_TEST_JUNIT_JAR}};}},
  testng:{need:need('MINIPERF_TEST_JAVA','MINIPERF_TEST_TESTNG_CP'),real:'MINIPERF_TEST_JAVA',
    async setup(base,cwd){
      await jar(cwd,env.MINIPERF_TEST_TESTNG_CP,'CasesTest',`import org.testng.annotations.Test; public class CasesTest {
  static void check(String s){ org.testng.Assert.assertEquals(s,"ok"); }
  ${javaBody(base,'@Test')} }`);
      return {script:'cases.jar',module:{testngClasspath:env.MINIPERF_TEST_TESTNG_CP,testClass:'CasesTest'}};}},
  nunit:{need:need('MINIPERF_TEST_DOTNET','MINIPERF_TEST_NUGET_PACKAGES'),real:'MINIPERF_TEST_DOTNET',
    async setup(base,cwd){
      await writeFile(join(cwd,'cases.csproj'),dotnetProject([['NUnit','4.3.2'],['NUnit3TestAdapter','5.0.0']]));
      await writeFile(join(cwd,'Tests.cs'),csCases(base,'NUnit.Framework','[Test]'));return {script:'cases.csproj'};}},
  xunit:{need:need('MINIPERF_TEST_DOTNET','MINIPERF_TEST_NUGET_PACKAGES'),real:'MINIPERF_TEST_DOTNET',
    async setup(base,cwd){
      await writeFile(join(cwd,'cases.csproj'),dotnetProject([['xunit','2.9.3'],['xunit.runner.visualstudio','3.0.2']]));
      await writeFile(join(cwd,'Tests.cs'),csCases(base,'Xunit','[Fact]'));return {script:'cases.csproj'};}},
  wdio:{need:need('MINIPERF_TEST_WDIO','MINIPERF_TEST_WDIO_NODE_MODULES','MINIPERF_TEST_CHROME','MINIPERF_TEST_CHROMEDRIVER'),real:'MINIPERF_TEST_WDIO',
    async setup(base,cwd,t){
      const port=await new Promise(done=>{const s=createServer();s.listen(0,'127.0.0.1',()=>{const {port}=s.address();s.close(()=>done(port));});});
      const driver=spawn(env.MINIPERF_TEST_CHROMEDRIVER,[`--port=${port}`],{stdio:'ignore'});
      t.after(()=>driver.kill('SIGKILL'));
      for(let i=0;i<200&&!await fetch(`http://127.0.0.1:${port}/status`).then(r=>r.ok,()=>false);i++)await new Promise(r=>setTimeout(r,50));
      await symlink(env.MINIPERF_TEST_WDIO_NODE_MODULES,join(cwd,'node_modules'));
      await writeFile(join(cwd,'case.cjs'),`const assert=require('node:assert'); describe('b',()=>{for(const p of ['ok','assert','code']) it(p+'case',async()=>{
  if(p==='code'){const r=await fetch('${base}/code'); if(!r.ok)throw new Error('HTTP '+r.status);}
  await browser.url('${base}/'+p); assert.strictEqual(await $('body').getText(),'ok');});});`);
      await writeFile(join(cwd,'wdio.conf.mjs'),`export const config={runner:'local',hostname:'127.0.0.1',port:${port},path:'/',specs:[${JSON.stringify(join(cwd,'case.cjs'))}],maxInstances:1,capabilities:[{browserName:'chrome','goog:chromeOptions':{binary:${JSON.stringify(env.MINIPERF_TEST_CHROME)},args:['--headless=new','--no-sandbox']}}],framework:'mocha',reporters:[['junit',{outputDir:process.env.MINIPERF_REPORT_DIR,outputFileFormat:()=>'report.xml'}]],logLevel:'error'};`);
      return {script:'wdio.conf.mjs'};}},
};

// Independent of src/hdr.ts: whole milliseconds, exact below 2048 ms. Above that, three significant figures
// give power-of-two buckets reported by their highest value (a browser start can take that long).
const bin=ms=>{const v=Math.floor(Math.round(ms*1000)/1000);if(v<2048)return v;const s=Math.floor(Math.log2(v))-10;return (((v>>s)+1)<<s)-1;};
const histogram=values=>values.reduce((h,v)=>{h[bin(v)]=(h[bin(v)]??0)+1;return h;},{});
const merge=rows=>rows.reduce((h,r)=>{for(const [k,n] of Object.entries(r.rt_hist))h[k]=(h[k]??0)+n;return h;},{});
function percentile(hist,p){
  const entries=Object.entries(hist).map(([k,n])=>[Number(k),n]).sort((a,b)=>a[0]-b[0]);
  const rank=Math.ceil(entries.reduce((s,[,n])=>s+n,0)*p/100);let seen=0;
  for(const [k,n] of entries){seen+=n;if(seen>=rank)return k;}
}
const total=rows=>rows.reduce((s,r)=>s+r.count,0);

function run(cwd){
  return new Promise(done=>{
    const clean=Object.fromEntries(Object.entries(env).filter(([k])=>!k.startsWith('MAXOPERF_')));
    const c=spawn(process.execPath,[resolve('dist/cli.js'),'t.yml'],{cwd,env:clean,stdio:['ignore','pipe','pipe']});
    let out='';c.stdout.on('data',d=>out+=d);c.stderr.on('data',d=>out+=d);c.on('close',code=>done({code,out}));
  });
}

// feature: executors/pytest executors/apiritif executors/selenium executors/playwright executors/mocha executors/newman executors/robot executors/junit executors/testng executors/nunit executors/xunit executors/wdio
for(const [name,engine] of Object.entries(engines)){
  test(`functional ${name}: pass, assertion and HTTP 500 cases survive into LDJSON, bins, merged percentiles and the passed view`,
    {skip:engine.need&&`Set ${engine.need}`,timeout:125000},async t=>{
    const hits={ok:0,assert:0,code:0};
    const server=createServer((req,res)=>{
      const label=req.url.slice(1);if(!(label in hits))return void res.writeHead(404).end();
      hits[label]++;
      setTimeout(()=>{res.writeHead(label==='code'?500:200,{'content-type':'text/plain'});res.end(label==='assert'?'bad':'ok');},delay[label]);
    });
    server.listen(0,'127.0.0.1');await once(server,'listening');
    const dir=await mkdtemp(join(tmpdir(),`functional-matrix-${name}-`));
    t.after(async()=>{server.closeAllConnections();server.close();await rm(dir,{recursive:true,force:true});});
    const base=`http://127.0.0.1:${server.address().port}`;
    const workers=[];
    for(const worker of ['a','b']){
      const cwd=join(dir,worker);await mkdir(cwd);
      const {script,module}=await engine.setup(base,cwd,t);
      await writeFile(join(cwd,'t.yml'),JSON.stringify({execution:[{executor:name,scenario:'s'}],scenarios:{s:{script}},
        modules:{[name]:{command:await wrapper(cwd,env[engine.real]),...module}},settings:{'artifacts-dir':'./art'}}));
      const {code,out}=await run(cwd);
      const art=join(cwd,'art');
      const text=await readFile(join(art,'maxoperf-kpis.ldjson'),'utf8').catch(()=>assert.fail(out));
      const kpis=text.trim().split('\n').filter(Boolean).map(JSON.parse).filter(r=>r.sample_kind==='transaction'&&caseOf(r.label));
      assert.equal(new Set(kpis.map(r=>caseOf(r.label))).size,3,`${out}\n(exit ${code})`);
      // Robot writes its own output.xml into the artifacts directory rather than a temporary report path.
      const found=name==='robot'?await reports(art):await reports(join(cwd,'native'));
      assert.ok(found.length,`${name}: no native report was captured`);
      // Selenium also streams its own step timings as JSON; the framework's XML report is the record.
      workers.push({art,kpis,native:(found.find(f=>/\.(xml|trx)$/.test(f.file))??found[0]).rows});
    }
    for(const label of ['ok','assert','code'])assert.ok(hits[label]>=2,`${label} reached the server`);
    const table=[];
    for(const label of ['ok','assert','code']){
      const outcome=label==='ok'?'passed':label==='assert'?'failed_assertion':engine.codeOutcome;
      const mine=w=>w.kpis.filter(r=>caseOf(r.label)===label);
      for(const worker of workers){
        const rows=kind=>mine(worker).filter(r=>r.outcome===kind);
        assert.equal(total(rows('all')),1,`${label} retained`);
        for(const other of ['passed','failed_assertion','failed_error_code'])
          assert.equal(total(rows(other)),other===outcome?1:0,`${label} ${other}`);
        assert.equal(rows('all').reduce((s,r)=>s+r.fail,0),label==='ok'?0:1,`${label} failures`);
        const values=worker.native.filter(r=>r.label===label).map(r=>r.ms);
        assert.equal(values.length,1,`${label} native records`);
        assert.deepEqual(merge(rows('all')),histogram(values),`${label} bins`);
        const {aggregate}=await loadInspection(worker.art);
        const filter={label:mine(worker)[0].label,sampleKind:'transaction'};
        assert.equal(aggregate.snapshot(filter).count,1);
        assert.equal(aggregate.snapshot({...filter,outcome:'passed'}).count,label==='ok'?1:0,`${label} passed view`);
      }
      const merged=merge(workers.flatMap(w=>mine(w).filter(r=>r.outcome==='all')));
      const independent=histogram(workers.flatMap(w=>w.native.filter(r=>r.label===label).map(r=>r.ms)));
      for(const p of [95,99])assert.equal(percentile(merged,p),percentile(independent,p),`${label} merged p${p}`);
      table.push({engine:name,label,outcome:outcome??'failed, unclassified',retained:Object.values(merged).reduce((a,b)=>a+b,0),p95:percentile(merged,95),native_p95:percentile(independent,95)});
    }
    t.diagnostic(JSON.stringify(table));
  });
}
