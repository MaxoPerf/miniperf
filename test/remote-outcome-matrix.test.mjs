// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync,execFile} from 'node:child_process';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm,symlink,copyFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,dirname,delimiter} from 'node:path';
import {promisify} from 'node:util';
import {loadInspection} from '../dist/inspect.js';

// TASK-1912 AC2 for the five remote-* adapters and the replay adapter: a known pass, a failed assertion and an
// HTTP 500, run by each real native tool on two workers behind a loopback bridge that executes the generated
// wrapper. The worker's own report is parsed here independently of MiniPerf, then replayed through
// external-results-loader and held to the same expectations.
const env=process.env;
const delay={ok:20,assert:40,code:60}, labels=['ok','assert','code'];
const caseOf=name=>/^(?:.*?)(ok|assert|code)(?:case)?(?:\b|$)/i.exec(name??'')?.[1].toLowerCase();
const attr=(tag,name)=>new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
const junitXml=text=>[...text.matchAll(/<testcase\b[^>]*>/g)].map(([tag])=>({label:caseOf(attr(tag,'name')),ms:Number(attr(tag,'time'))*1000}));
const playwrightJson=text=>{const out=[];const visit=s=>{for(const spec of s.specs??[])out.push({label:caseOf(spec.title),ms:spec.tests[0].results.at(-1).duration});(s.suites??[]).forEach(visit);};JSON.parse(text).suites.forEach(visit);return out;};
const jtl=text=>{const [head,...rows]=text.trim().split('\n').map(l=>l.split(','));const l=head.indexOf('label'),e=head.indexOf('elapsed');return rows.map(r=>({label:r[l],ms:Number(r[e])}));};

const sampler=(base,label,assertion)=>`<HTTPSamplerProxy guiclass="HttpTestSampleGui" testclass="HTTPSamplerProxy" testname="${label}" enabled="true">
<elementProp name="HTTPsampler.Arguments" elementType="Arguments" guiclass="HTTPArgumentsPanel" testclass="Arguments"><collectionProp name="Arguments.arguments"/></elementProp>
<stringProp name="HTTPSampler.domain">127.0.0.1</stringProp><stringProp name="HTTPSampler.port">${new URL(base).port}</stringProp>
<stringProp name="HTTPSampler.path">/${label}</stringProp><stringProp name="HTTPSampler.method">GET</stringProp></HTTPSamplerProxy>
<hashTree>${assertion?`<ResponseAssertion guiclass="AssertionGui" testclass="ResponseAssertion" testname="body" enabled="true"><collectionProp name="Asserion.test_strings"><stringProp name="1">ok</stringProp></collectionProp>
<stringProp name="Assertion.test_field">Assertion.response_data</stringProp><intProp name="Assertion.test_type">8</intProp></ResponseAssertion><hashTree/>`:''}</hashTree>`;
const jmx=base=>`<?xml version="1.0" encoding="UTF-8"?><jmeterTestPlan version="1.2"><hashTree><TestPlan guiclass="TestPlanGui" testclass="TestPlan" testname="p" enabled="true"/><hashTree>
<ThreadGroup guiclass="ThreadGroupGui" testclass="ThreadGroup" testname="t" enabled="true"><stringProp name="ThreadGroup.num_threads">1</stringProp><stringProp name="ThreadGroup.ramp_time">0</stringProp>
<elementProp name="ThreadGroup.main_controller" elementType="LoopController" guiclass="LoopControlPanel" testclass="LoopController"><boolProp name="LoopController.continue_forever">false</boolProp><stringProp name="LoopController.loops">1</stringProp></elementProp></ThreadGroup>
<hashTree>${sampler(base,'ok',true)}${sampler(base,'assert',true)}${sampler(base,'code',false)}</hashTree></hashTree></hashTree></jmeterTestPlan>`;
const pyCases=base=>`from urllib.request import urlopen
def test_okcase(): assert urlopen('${base}/ok').read()==b'ok'
def test_assertcase(): assert urlopen('${base}/assert').read()==b'ok'
def test_codecase(): urlopen('${base}/code').read()
`;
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
const python=name=>({PATH:dirname(env[name]??'/')});
const engines={
  'remote-jmeter':{need:need('MINIPERF_JMETER_PATH'),report:'kpi.jtl',parse:jtl,codeOutcome:'failed_error_code',
    path:()=>({PATH:dirname(env.MINIPERF_JMETER_PATH)}),
    async setup(base,cwd){await writeFile(join(cwd,'case.jmx'),jmx(base));return {script:'case.jmx'};}},
  'remote-pytest':{need:need('MINIPERF_TEST_PYTEST'),report:'report.xml',parse:junitXml,format:'junit-xml',path:()=>python('MINIPERF_TEST_PYTEST'),
    async setup(base,cwd){await writeFile(join(cwd,'test_cases.py'),pyCases(base));return {script:'test_cases.py'};}},
  'remote-selenium':{need:need('MINIPERF_TEST_SELENIUM_PYTEST','MINIPERF_TEST_CHROME','MINIPERF_TEST_CHROMEDRIVER'),report:'report.xml',parse:junitXml,format:'junit-xml',
    path:()=>python('MINIPERF_TEST_SELENIUM_PYTEST'),
    async setup(base,cwd){await writeFile(join(cwd,'test_cases.py'),chromeCases(base));return {script:'test_cases.py',runner:'pytest'};}},
  'remote-playwright':{need:need('MINIPERF_TEST_PLAYWRIGHT'),report:'report.json',parse:playwrightJson,format:'playwright-json',path:()=>({}),
    async worker(root){await symlink(resolve(dirname(env.MINIPERF_TEST_PLAYWRIGHT),'..'),join(root,'node_modules'));},
    async setup(base,cwd){await writeFile(join(cwd,'cases.spec.js'),`const {test,expect}=require('@playwright/test');
for(const p of ['ok','assert','code']) test(p+'case',async({request})=>{ const r=await request.get('${base}/'+p,{failOnStatusCode:p==='code'}); expect(await r.text()).toBe('ok'); });`);
      return {script:'cases.spec.js'};}},
  'remote-junit':{need:need('MINIPERF_TEST_JAVA','MINIPERF_TEST_JUNIT_JAR'),report:'TEST-junit-jupiter.xml',parse:junitXml,format:'junit-xml',zoneless:true,path:()=>({PATH:dirname(env.MINIPERF_TEST_JAVA)}),
    async setup(base,cwd){
      await writeFile(join(cwd,'CasesTest.java'),`import org.junit.jupiter.api.*; public class CasesTest {
  static String get(String p) throws Exception { try(var s=new java.net.URL("${base}/"+p).openStream()){ return new String(s.readAllBytes()); } }
  @Test public void okcase() throws Exception { Assertions.assertEquals("ok",get("ok")); }
  @Test public void assertcase() throws Exception { Assertions.assertEquals("ok",get("assert")); }
  @Test public void codecase() throws Exception { get("code"); } }`);
      for(const [tool,args] of [['javac',['-cp',env.MINIPERF_TEST_JUNIT_JAR,'-d','classes','CasesTest.java']],['jar',['cf','cases.jar','-C','classes','.']]]){
        const r=spawnSync(join(dirname(env.MINIPERF_TEST_JAVA),tool),args,{cwd,encoding:'utf8'});assert.equal(r.status,0,r.stderr);
      }
      await copyFile(env.MINIPERF_TEST_JUNIT_JAR,join(cwd,'console.jar'));
      return {script:'cases.jar','console-jar':'console.jar'};}},
};

// The bridge really runs what it is told. It ignores removals so the worker's native report can be read afterwards.
async function bridge(t,root,path){
  const children=[];
  const server=createServer(async(req,res)=>{
    const send=(value,status=200)=>res.writeHead(status,{'content-type':'application/json'}).end(JSON.stringify(value));
    try{
      const u=new URL(req.url,'http://x');
      if(u.pathname==='/info')return send({os:'linux',rootPath:root});
      if(u.pathname==='/upload'){
        const data=await new Request('http://x/upload',{method:'POST',headers:{'content-type':req.headers['content-type']},body:req,duplex:'half'}).formData();
        await writeFile(u.searchParams.get('path'),Buffer.from(await data.get('file').arrayBuffer()));return send({});
      }
      if(u.pathname==='/file'){
        const data=await readFile(u.searchParams.get('path')).catch(()=>null);if(!data)return send({},404);
        const offset=Number(u.searchParams.get('offset'));return send({chunk:data.subarray(offset,offset+65536).toString('base64')});
      }
      const parts=[];for await(const part of req)parts.push(part);
      const {command,workingDir}=JSON.parse(Buffer.concat(parts));
      if(command.startsWith('rm '))return send({output:''});
      if(command.startsWith('sh ')){
        const child=spawn('sh',['-c','exec '+command],{cwd:workingDir,stdio:'ignore',detached:true,
          env:{...env,...path,PATH:[path.PATH,env.PATH].filter(Boolean).join(delimiter)}});
        children.push(child);return send({pid:child.pid});
      }
      const {stdout}=await promisify(execFile)('sh',['-c',command],{cwd:workingDir??root}).catch(error=>error);
      send({output:stdout??''});
    }catch(error){send({error:error.message},500);}
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{for(const c of children)if(c.exitCode===null&&c.signalCode===null)try{process.kill(-c.pid,'SIGKILL');}catch{}
    server.closeAllConnections();server.close();});
  return `http://127.0.0.1:${server.address().port}`;
}

// Independent of src/hdr.ts: whole milliseconds, exact below 2048 ms, then three significant figures.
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
    const c=spawn(process.execPath,[resolve('dist/cli.js'),'t.yml'],{cwd,env:{...clean,HOME:cwd},stdio:['ignore','pipe','pipe']});
    let out='';c.stdout.on('data',d=>out+=d);c.stderr.on('data',d=>out+=d);c.on('close',code=>done({code,out}));
  });
}

async function check(workers,codeOutcome,executor){
  const table=[];
  for(const label of labels){
    const outcome=label==='ok'?'passed':label==='assert'?'failed_assertion':codeOutcome;
    const mine=w=>w.kpis.filter(r=>caseOf(r.label)===label);
    for(const worker of workers){
      const rows=kind=>mine(worker).filter(r=>r.outcome===kind);
      assert.ok(mine(worker).every(r=>r.executor===executor),`${label} attributed to ${executor}`);
      assert.equal(total(rows('all')),1,`${executor} ${label} retained`);
      for(const other of ['passed','failed_assertion','failed_error_code'])
        assert.equal(total(rows(other)),other===outcome?1:0,`${executor} ${label} ${other}`);
      assert.equal(rows('all').reduce((s,r)=>s+r.fail,0),label==='ok'?0:1,`${executor} ${label} failures`);
      const values=worker.native.filter(r=>r.label===label).map(r=>r.ms);
      assert.equal(values.length,1,`${executor} ${label} native records`);
      assert.deepEqual(merge(rows('all')),histogram(values),`${executor} ${label} bins`);
      const {aggregate}=await loadInspection(worker.art);
      const filter={label:mine(worker)[0].label,sampleKind:'transaction'};
      assert.equal(aggregate.snapshot(filter).count,1);
      assert.equal(aggregate.snapshot({...filter,outcome:'passed'}).count,label==='ok'?1:0,`${executor} ${label} passed view`);
    }
    const merged=merge(workers.flatMap(w=>mine(w).filter(r=>r.outcome==='all')));
    const independent=histogram(workers.flatMap(w=>w.native.filter(r=>r.label===label).map(r=>r.ms)));
    for(const p of [95,99])assert.equal(percentile(merged,p),percentile(independent,p),`${executor} ${label} merged p${p}`);
    table.push({executor,label,outcome:outcome??'failed, unclassified',p95:percentile(merged,95),native_p95:percentile(independent,95)});
  }
  return table;
}

const kpisOf=async(art,out)=>(await readFile(join(art,'maxoperf-kpis.ldjson'),'utf8').catch(()=>assert.fail(out))).trim().split('\n')
  .filter(Boolean).map(JSON.parse).filter(r=>r.sample_kind==='transaction'&&caseOf(r.label));

// feature: executors/remote-jmeter executors/remote-pytest executors/remote-selenium executors/remote-playwright executors/remote-junit executors/external-results-loader
// feature: workloadKeys/bridge-url workloadKeys/remote-jmeter workloadKeys/remote-pytest workloadKeys/remote-selenium workloadKeys/remote-playwright workloadKeys/remote-junit workloadKeys/console-jar
for(const [name,engine] of Object.entries(engines)){
  test(`${name} and its replay: pass, assertion and HTTP 500 cases survive into LDJSON, bins, merged percentiles and the passed view`,
    {skip:engine.need&&`Set ${engine.need}`,timeout:125000},async t=>{
    const hits={ok:0,assert:0,code:0};
    const server=createServer((req,res)=>{
      const label=req.url.slice(1);if(!(label in hits))return void res.writeHead(404).end();
      hits[label]++;
      setTimeout(()=>{res.writeHead(label==='code'?500:200,{'content-type':'text/plain'});res.end(label==='assert'?'bad':'ok');},delay[label]);
    });
    server.listen(0,'127.0.0.1');await once(server,'listening');
    const dir=await mkdtemp(join(tmpdir(),`rom-${name}-`));
    t.after(async()=>{server.closeAllConnections();server.close();await rm(dir,{recursive:true,force:true});});
    const base=`http://127.0.0.1:${server.address().port}`;
    const live=[],replayed=[],exits=[];
    for(const worker of ['a','b']){
      const cwd=join(dir,worker),root=join(dir,worker+'-worker');await mkdir(cwd);await mkdir(root);
      await engine.worker?.(root);
      // The worker keeps its own time zone, far from the controller's: sample times must still be the true ones.
      const url=await bridge(t,root,{...engine.path(),TZ:'Pacific/Kiritimati'});
      const scenario=await engine.setup(base,cwd);
      await writeFile(join(cwd,'t.yml'),JSON.stringify({execution:[{executor:name,scenario:'s'}],scenarios:{s:scenario},
        modules:{[name]:{'bridge-url':url}},settings:{'artifacts-dir':'./art'}}));
      const started=Math.floor(Date.now()/1000);
      const {code,out}=await run(cwd);exits.push(code);
      const ended=Math.ceil(Date.now()/1000);
      const report=(await readdir(root,{recursive:true})).find(f=>/^miniperf-[^/]+\/[^/]+$/.test(f)&&f.endsWith('/'+engine.report));
      assert.ok(report,`${out}\nno ${engine.report} on the worker`);
      const text=await readFile(join(root,report),'utf8'), native=engine.parse(text);
      const kpis=await kpisOf(join(cwd,'art'),out);
      assert.equal(new Set(kpis.map(r=>caseOf(r.label))).size,3,`${out}\n(exit ${code})`);
      for(const row of kpis)assert.ok(row.timestamp>=started-2&&row.timestamp<=ended+2,`${name} ${row.label} at ${row.timestamp}, run was ${started}..${ended}`);
      live.push({art:join(cwd,'art'),kpis,native});

      const again=join(dir,worker+'-replay');await mkdir(again);
      await writeFile(join(again,engine.report),text);
      await writeFile(join(again,'t.yml'),JSON.stringify({execution:[{executor:'external-results-loader','data-file':engine.report,...(engine.format&&{'data-format':engine.format}),scenario:'s'}],
        scenarios:{s:{}},settings:{'artifacts-dir':'./art'}}));
      const second=await run(again);
      // Jupiter's own report has no time zone. Imported by hand it is refused, never guessed.
      if(engine.zoneless){assert.equal(second.code,1,second.out);assert.match(second.out,/requires an ISO timestamp with a time zone/);continue;}
      replayed.push({art:join(again,'art'),kpis:await kpisOf(join(again,'art'),second.out),native});
    }
    for(const label of labels)assert.equal(hits[label],2,`${label} reached the server once per worker`);
    // A failing native tool exits non-zero and the remote adapter reports that; JMeter does not.
    assert.deepEqual(exits,name==='remote-jmeter'?[0,0]:[1,1]);
    t.diagnostic(JSON.stringify(await check(live,engine.codeOutcome,name)));
    if(!engine.zoneless)t.diagnostic(JSON.stringify(await check(replayed,engine.codeOutcome,'external-results-loader')));
  });
}
