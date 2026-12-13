import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer, get} from 'node:http';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, mkdir, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {stringify} from 'yaml';
import {createProxyRecorder} from '../dist/services/proxy-recorder.js';

const bin=process.env.MINIPERF_RECORDER_TEST_CLI ?? resolve('dist/cli.js');
const pytest=process.env.MINIPERF_TEST_PYTEST;
const native={skip:process.platform!=='linux' || !pytest ? 'requires Linux and MINIPERF_TEST_PYTEST' : false, timeout:30000};
const api='/api/latest/proxy';
async function listen(t,handler) {
  const server=createServer(handler);
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(()=>{server.closeAllConnections(); return new Promise(done=>server.close(done));});
  return 'http://127.0.0.1:'+server.address().port;
}
async function fixture(t, options={}) {
  const dir=await mkdtemp(join(tmpdir(),'miniperf-recorder-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const artifacts=join(dir,'artifacts'); await mkdir(artifacts);
  const targetRequests=[], recorded=[], calls=[], driverRequests=[];
  let active=options.existing==='active', acquired=Boolean(options.existing);
  const target=await listen(t,(req,res)=>{targetRequests.push(req.url);if(options.browser)res.setHeader('content-type','text/html');res.end(options.browser ? '<title>Recorded</title>' : 'owned target');});
  const proxy=await listen(t,(req,res)=>{
    if (req.url.includes('/session') || req.url.endsWith('/status')) driverRequests.push(req.url);
    if (!active || req.url!==(options.browser?'http://browser.invalid':target)+'/record-me') {res.writeHead(403);res.end();return;}
    recorded.push(req.url);
    const outgoing=get(target+'/record-me',upstream=>{res.writeHead(upstream.statusCode);upstream.pipe(res);});
    outgoing.on('error',()=>{res.writeHead(502);res.end();});
  });
  const peer=await listen(t,async(req,res)=>{
    const chunks=[];for await (const chunk of req) chunks.push(chunk);
    calls.push({path:req.url,method:req.method,body:Buffer.concat(chunks).toString(),auth:req.headers.authorization,key:req.headers['x-api-key']});
    const info={host:'127.0.0.1',port:new URL(proxy).port,status:active?'active':'stopped',...(options.authProxy && {username:'fixture-user'})};
    const json=result=>res.end(JSON.stringify({result}));
    if (req.url===api && req.method==='GET') return json(acquired ? info : null);
    if (req.url===api && req.method==='POST') {acquired=true;return json(info);}
    if (req.url===api+'/recording/start') {active=true;if (options.failStart) {res.writeHead(400);res.end();return;}return json(true);}
    if (req.url===api+'/recording/stop') {active=false;return json(true);}
    if (req.url===api+'/recording/clear') {recorded.length=0;return json(true);}
    if (req.url.startsWith(api+'/download?format=jmx&smart=')) {
      return json((options.crossOrigin ? target : peer)+'/artifact/'+(req.url.endsWith('true')?'smart':'simple'));
    }
    if (req.url.startsWith('/artifact/')) {
      const mode=req.url.slice(10);
      const samplers=recorded.map(value=>{
        const url=new URL(value);
        return '<HTTPSamplerProxy testname="owned" testclass="HTTPSamplerProxy" guiclass="HttpTestSampleGui" enabled="true"><stringProp name="HTTPSampler.domain">'+url.hostname+
          '</stringProp><stringProp name="HTTPSampler.port">'+url.port+'</stringProp><stringProp name="HTTPSampler.protocol">http</stringProp>'+
          '<stringProp name="HTTPSampler.path">'+url.pathname+'</stringProp><stringProp name="HTTPSampler.method">GET</stringProp>'+
          '<elementProp name="HTTPsampler.Arguments" elementType="Arguments" testclass="Arguments" guiclass="HTTPArgumentsPanel" testname="Arguments" enabled="true"><collectionProp name="Arguments.arguments"/></elementProp></HTTPSamplerProxy><hashTree/>';
      }).join('');
      res.end('<?xml version="1.0"?><jmeterTestPlan version="1.2" properties="5.0"><hashTree><TestPlan testname="'+mode+'" testclass="TestPlan" guiclass="TestPlanGui" enabled="true"><elementProp name="TestPlan.user_defined_variables" elementType="Arguments" guiclass="ArgumentsPanel" testclass="Arguments" testname="Variables" enabled="true"><collectionProp name="Arguments.arguments"/></elementProp></TestPlan><hashTree>'+
        '<ThreadGroup testname="replay" testclass="ThreadGroup" guiclass="ThreadGroupGui" enabled="true"><stringProp name="ThreadGroup.num_threads">1</stringProp>'+
        '<stringProp name="ThreadGroup.ramp_time">0</stringProp><boolProp name="ThreadGroup.scheduler">true</boolProp><stringProp name="ThreadGroup.duration">2</stringProp><elementProp name="ThreadGroup.main_controller" elementType="LoopController" guiclass="LoopControlPanel" testclass="LoopController" testname="Loop" enabled="true">'+
        '<boolProp name="LoopController.continue_forever">false</boolProp><stringProp name="LoopController.loops">1</stringProp></elementProp></ThreadGroup><hashTree>'+samplers+'</hashTree></hashTree></hashTree></jmeterTestPlan>');
      return;
    }
    res.writeHead(404);res.end();
  });
  return {dir,artifacts,target,proxy,peer,targetRequests,recorded,calls,driverRequests,active:()=>active};
}
const step=(r)=>r.method+' '+r.path;
async function launch(t, f, mode, onRequest) {
  const script=join(f.dir,'test_owned.py'), file=join(f.dir,'project.yml');
  const workload=['import os, urllib.request, time','def test_owned():',
    '    assert os.environ["HTTP_PROXY"] == os.environ["https_proxy"]',
    '    assert urllib.request.urlopen('+JSON.stringify(f.target+'/record-me')+', timeout=5).read() == b"owned target"',
    ...(mode==='failed'?['    assert False, "selected workload failed"']:mode==='SIGINT' || mode==='SIGTERM'?['    time.sleep(20)']:[])].join('\n');
  await writeFile(script,workload);
  const module={class:'bzt.modules.proxy2jmx.Proxy2JMX',...(mode==='success' && {'simple-output':'selected.jmx'})};
  const config={modules:{rec:module,blazemeter:{address:f.peer,token:mode==='success'?'fixture:pair':'fixture-key'},pytest:{command:pytest}},
    services:[{module:'rec',...(mode==='success' && {simpleOutput:'override.jmx'})},{module:'shellexec',startup:'echo "$HTTP_PROXY" > sibling-env'}],
    settings:{'artifacts-dir':f.artifacts},execution:[{executor:'pytest',scenario:'shopping'}],scenarios:{shopping:{script}}};
  if(mode==='duplicate') Object.assign(config.services[0],{smartOutput:'same.jmx','smart-output':'same.jmx'});
  await writeFile(file,stringify(config));
  const child=spawn(process.execPath,[bin,'-n',file],{cwd:f.dir,env:{...process.env,HOME:f.dir,HTTP_PROXY:'',http_proxy:'',HTTPS_PROXY:'',https_proxy:'',NO_PROXY:'',no_proxy:'',ALL_PROXY:'',all_proxy:'',PYTEST_DISABLE_PLUGIN_AUTOLOAD:'1'}});
  const closed=once(child,'close');let output='';
  child.stdout.on('data',v=>output+=v);child.stderr.on('data',v=>output+=v);
  t.after(async()=>{if(child.exitCode===null && child.signalCode===null) {child.kill('SIGTERM');await closed;}});
  if (onRequest) {
    const deadline=Date.now()+10000;
    while (!f.recorded.length && Date.now()<deadline && child.exitCode===null) await new Promise(done=>setTimeout(done,20));
    assert.equal(f.recorded.length,1,output);
    await onRequest(child);
  }
  const [code,signal]=await closed;
  assert.ok(!output.includes('fixture-key') && !output.includes('fixture:pair'));
  return {code,signal,output};
}
test('normal CLI records only the owned pytest request and retrieves both JMX formats',native,async t=>{
  const f=await fixture(t); await fetch(f.target+'/outside');
  const {code,output}=await launch(t,f,'success');
  assert.equal(code,0,output);assert.equal(f.active(),false);
  assert.deepEqual(f.recorded,[f.target+'/record-me']);assert.deepEqual(f.targetRequests,['/outside','/record-me']);
  assert.equal((await readFile(join(f.dir,'sibling-env'),'utf8')).trim(),'');
  assert.deepEqual(f.calls.map(step),['GET '+api,'POST '+api,...['clear','start','stop'].map(x=>'POST '+api+'/recording/'+x),
    'GET '+api+'/download?format=jmx&smart=false','GET /artifact/simple','GET '+api+'/download?format=jmx&smart=true','GET /artifact/smart']);
  assert.deepEqual(JSON.parse(f.calls[1].body),{auth:false,shipId:null});
  for (const call of f.calls) {
    if(call.path.startsWith('/artifact/')) {assert.equal(call.key,'fixture:pair');assert.equal(call.auth,undefined);}
    else {assert.equal(call.auth,'Basic '+Buffer.from('fixture:pair').toString('base64'));assert.equal(call.key,undefined);}
  }
  for(const [path,mode] of [[join(f.dir,'override.jmx'),'simple'],[join(f.artifacts,'generated_shopping.smart.jmx'),'smart']]) {
    const jmx=await readFile(path,'utf8');assert.match(jmx,new RegExp('testname="'+mode+'"'));assert.match(jmx,/>\/record-me</);
  }
  await assert.rejects(readFile(join(f.dir,'selected.jmx')),{code:'ENOENT'});
});
for (const mode of ['failed','SIGINT','SIGTERM']) test('CLI stops existing recorder and handles '+mode,native,async t=>{
  const f=await fixture(t,{existing:'active'});
  const {code,signal,output}=await launch(t,f,mode,mode==='failed'?undefined:child=>child.kill(mode));
  if (mode==='SIGTERM') assert.equal(signal,'SIGTERM',output);else assert.equal(code,1,output);
  assert.equal(f.active(),false);assert.equal(f.recorded.length,1);
  assert.deepEqual(f.calls.slice(0,5).map(step),['GET '+api,...['stop','clear','start','stop'].map(x=>'POST '+api+'/recording/'+x)]);
  assert.ok(f.calls.every(call=>call.key==='fixture-key'));
  const files=(await readdir(f.artifacts)).filter(name=>name.endsWith('.jmx')).sort();
  assert.deepEqual(files,mode==='SIGINT'?['generated_shopping.simple.jmx','generated_shopping.smart.jmx']:[]);
  assert.equal(f.calls.length,mode==='SIGINT'?9:5);
});
function service(f,extra={}) {
  return createProxyRecorder({}, {moduleSettings:{token:'fixture-key',address:f.peer},projectDir:f.dir,artifactsDir:f.artifacts,recorder:{},
    explicitUserConfig:true,stopReason:()=>({exitCode:0}),output:()=>{},...extra});
}
const ctx={signal:new AbortController().signal};
test('credentialed proxies are refused before clearing or starting',async t=>{
  const f=await fixture(t,{existing:'active',authProxy:true});
  await assert.rejects(service(f).prepare(ctx),/unauthenticated/);assert.deepEqual(f.calls.map(step),['GET '+api]);
});
test('rejected start still stops the account recorder without downloading',async t=>{
  const f=await fixture(t,{failStart:true}), rec=service(f,{stopReason:()=>({exitCode:1})});
  await rec.prepare(ctx);await assert.rejects(rec.startup(ctx),/HTTP 400/);await rec.shutdown(ctx);await rec.postProcess(ctx);
  assert.equal(f.active(),false);assert.equal(f.calls.at(-1).path,api+'/recording/stop');assert.equal(f.calls.length,5);
});
test('concurrent runs cannot clear the same relay or send credentials to a different download origin',async t=>{
  const f=await fixture(t,{crossOrigin:true}), first=service(f),second=service(f);
  await first.prepare(ctx);await first.startup(ctx);
  await assert.rejects(second.prepare(ctx),/already in use/);await second.shutdown(ctx);await second.postProcess(ctx);
  assert.equal(f.active(),true);
  await first.shutdown(ctx);await assert.rejects(first.postProcess(ctx),/configured API origin/);
  assert.deepEqual(f.targetRequests,[]);assert.deepEqual(await readdir(f.artifacts),[]);
  const next=service(f);await next.prepare(ctx);await next.shutdown(ctx);await next.postProcess(ctx);
});

test('JMeter independently replays the two downloaded plans against the owned target',
  {skip:native.skip || !process.env.MINIPERF_JMETER_PATH, timeout:60000},async t=>{
    const f=await fixture(t);
    const {code,output}=await launch(t,f,'success');assert.equal(code,0,output);
    for(const [index,path] of [join(f.dir,'override.jmx'),join(f.artifacts,'generated_shopping.smart.jmx')].entries()) {
      const file=join(f.dir,'replay-'+index+'.csv');
      const p=spawn(process.env.MINIPERF_JMETER_PATH,['-n','-t',path,'-l',file,'-j',join(f.dir,'jmeter-'+index+'.log')],{cwd:f.dir,detached:true,env:{...process.env,HEAP:'-Xms64m -Xmx160m'}});
      const done=once(p,'close');
      const stop=()=>{if(p.pid && p.exitCode===null && p.signalCode===null) {try {process.kill(-p.pid,'SIGKILL');} catch(e) {if(e.code!=='ESRCH') throw e;}}};
      const timer=setTimeout(stop,15000);void done.finally(()=>clearTimeout(timer));
      t.after(async()=>{stop();await done;});
      let log='';p.stdout.on('data',v=>log+=v);p.stderr.on('data',v=>log+=v);
      assert.equal((await done)[0],0,log);const result=await readFile(file,'utf8');assert.match(result,/,owned,200,/);
      assert.equal(f.targetRequests.length,index+2);
    }
    assert.equal(f.recorded.length,1);assert.equal(f.active(),false);
  });

test('empty Smart JMX warns once and keeps both valid plans',async t=>{
  const f=await fixture(t), messages=[];
  const recorder=service(f,{output:line=>messages.push(line)});
  await recorder.prepare(ctx);await recorder.startup(ctx);await recorder.shutdown(ctx);await recorder.postProcess(ctx);
  assert.deepEqual(messages.filter(line=>line.includes('WARNING')),['WARNING: Recorder smart JMX contains no HTTP samplers']);
  assert.deepEqual((await readdir(f.artifacts)).sort(),['generated.simple.jmx','generated.smart.jmx']);
});
test('missing recorder credentials fail before discovery',async t=>{
  const f=await fixture(t);
  assert.throws(()=>service(f,{moduleSettings:{address:f.peer}}),/API token/);
  assert.deepEqual(f.calls,[]);
});

test('conflicting recorder options fail before the CLI contacts the recorder',native,async t=>{
  const f=await fixture(t);
  const {code,output}=await launch(t,f,'duplicate');
  assert.notEqual(code,0);
  assert.match(output,/not both/);
  assert.deepEqual(f.calls,[]);
  assert.deepEqual(f.targetRequests,[]);
  assert.deepEqual(await readdir(f.artifacts),[]);
});

const {MINIPERF_TEST_SELENIUM_PYTEST:selenium,MINIPERF_TEST_CHROME:chrome,MINIPERF_TEST_CHROMEDRIVER:driver}=process.env;
test('generated Selenium sends Chrome through the recorder without proxying driver commands',{
  skip:!selenium||!chrome||!driver,timeout:60000
},async t=>{
  const f=await fixture(t,{browser:true});
  const file=join(f.dir,'browser.yml');
  await writeFile(file,stringify({
    services:[{module:'proxy2jmx'}],settings:{artifactsDir:f.artifacts},
    modules:{proxy2jmx:{token:'fixture-key',address:f.peer},
      selenium:{command:selenium,chromeBinary:chrome,driverPath:driver,headless:true,noSandbox:process.platform==='linux'}},
    execution:[{executor:'selenium',scenario:'shopping',iterations:1}],
    scenarios:{shopping:{browser:'Chrome',requests:[{label:'shop',url:'http://browser.invalid/record-me',actions:['assertTitle(Recorded)']}]}}
  }));
  const child=spawn(process.execPath,[bin,'-n',file],{cwd:f.dir,env:{...process.env,HOME:f.dir,
    HTTP_PROXY:'',http_proxy:'',HTTPS_PROXY:'',https_proxy:'',NO_PROXY:'',no_proxy:'',ALL_PROXY:'',all_proxy:'',PYTEST_DISABLE_PLUGIN_AUTOLOAD:'1'}});
  const closed=once(child,'close');let output='';
  child.stdout.on('data',v=>output+=v);child.stderr.on('data',v=>output+=v);
  t.after(async()=>{if(child.exitCode===null && child.signalCode===null){child.kill();await closed;}});
  const [code]=await closed;
  assert.equal(code,0,output);
  assert.deepEqual(f.driverRequests,[]);
  assert.deepEqual(f.recorded,['http://browser.invalid/record-me']);
  assert.deepEqual(f.targetRequests,['/record-me']);
  assert.equal(f.active(),false);
  for(const kind of ['simple','smart']){
    const plan=await readFile(join(f.artifacts,'generated_shopping.'+kind+'.jmx'),'utf8');
    assert.match(plan,/>browser.invalid</);
    assert.doesNotMatch(plan,/fixture-key|\/session/);
  }
});

test('Selenium keeps user proxy exclusions and ignores inherited recording addresses',async()=>{
  const {recordingProxy,seleniumEnvironment}=await import('../dist/services/proxy-recorder.js');
  const base={No_Proxy:'private.example',no_proxy:'internal',HTTP_PROXY:'http://corporate.invalid',
    MiniPerf_Selenium_Recorder:'http://untrusted.invalid',MINIPERF_SELENIUM_RECORDER:'http://stale.invalid'};
  const direct=seleniumEnvironment({},base);
  assert.deepEqual(direct,{No_Proxy:'private.example',no_proxy:'internal',HTTP_PROXY:base.HTTP_PROXY});
  const env=seleniumEnvironment({[recordingProxy]:'http://127.0.0.1:8123'},base);
  assert.equal(env.MINIPERF_SELENIUM_RECORDER,'http://127.0.0.1:8123');
  assert.equal(env.HTTP_PROXY,base.HTTP_PROXY);
  assert.equal(env.NO_PROXY,'localhost,127.0.0.1,::1,private.example,internal');
  assert.equal(env.no_proxy,env.NO_PROXY);
  assert.equal(base.no_proxy,'internal');
});
