// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer,request} from 'node:http';
import {spawn,spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {connect} from 'node:net';
import {once} from 'node:events';
import {mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createProxyRecorder,harToJmx,recordingEnvironment,recordingProxy,recordingSpki,seleniumEnvironment} from '../dist/services/proxy-recorder.js';
import {createMaxoPerfReporter} from '../dist/services/maxoperf-provider.js';
import {ResultAggregator} from '../dist/results.js';

for(const key of Object.keys(process.env)) if(key.startsWith('MAXOPERF_')) delete process.env[key];
const token='mpak_test_secretvalue',secret='mpxs_proxysecret';
const pem=`-----BEGIN CERTIFICATE-----
MIIDETCCAfmgAwIBAgIUAh9U403/t9dYwVUNxQqdTvK/EpYwDQYJKoZIhvcNAQEL
BQAwGDEWMBQGA1UEAwwNcmVjb3JkZXItdGVzdDAeFw0yNjEyMTUwMTEzNTRaFw0z
NjEyMTIwMTEzNTRaMBgxFjAUBgNVBAMMDXJlY29yZGVyLXRlc3QwggEiMA0GCSqG
SIb3DQEBAQUAA4IBDwAwggEKAoIBAQCht8hkBfN/5/OMryubCtk9tdZnopeM430d
us/r37JSjHJcawJrTWPKmjypGddp7BCACzIr1DiKx6Tf1dfcnOTaxCKzv0FaMRvq
8XUt0rIoIf2jyLQsCm7+GGkXgkkPCBL2aRT4BT1h/4zJSXe7tvN4GFePwvWBh7Dk
yALyipAo5cKsjtoJQSK+O3bW+ySbPHFI0XUNRT5Cx2zMtag8i03xwdaqJg9TWxSr
sCCwKMHwJF9JvYO9XQynf/SADoT6LF7f3ztEB+KxmniCh6aaCJ/1HDzA9qoaGWLU
cygen8zOmi10sbYxrVTqZ7n78szo3kkkhcq7VIKYL4z++YRAl4udAgMBAAGjUzBR
MB0GA1UdDgQWBBThiMVutz+vEi8vRSZUtejG72W/njAfBgNVHSMEGDAWgBThiMVu
tz+vEi8vRSZUtejG72W/njAPBgNVHRMBAf8EBTADAQH/MA0GCSqGSIb3DQEBCwUA
A4IBAQBun8TdEe6Yy817rbyFf1uf8Wez4OazsSC70bDvTS+pq2TAikuSfImlwVht
RS1QK26SICD2Wzx3YLmdtet+UPKp0VMMJjrXvMY4WA+mafv+uUWF2FWAQtc8TOkM
UzSc/2nQBh9ivCkKNCD57XSg1ZmWqHaQFQ0cBPPHjnIF+2uuAH8LaQHb4bBs4/IA
8Qiv8HNL86roKZf5+4g4G/hdmhzUDWz0Li8tU6dOfjkA0gWBNqXeOgSYYXpL9jto
gTXIvYYYMWvJf4nzNP9G1fWoELRfA4XEMSxdfZdONVNL2fNGT1LablsGFsOLHRwI
HqyjvySFGeks2Ugl8vcGLM1nk4V3
-----END CERTIFICATE-----
`;
const har={log:{entries:[
  {request:{method:'GET',url:'http://shop.example.test/cart?x=1',headers:[{name:'Host',value:'shop.example.test'},{name:'Authorization',value:'[REDACTED]'},{name:'X-Trace',value:'${__P(x)}'},{name:'Cookie',value:'a=1'}]},response:{status:200,content:{mimeType:'text/html'}}},
  {request:{method:'GET',url:'http://shop.example.test/app.css',headers:[]},response:{status:200,content:{mimeType:'text/css'}}},
  {request:{method:'POST',url:'https://shop.example.test/pay',headers:[{name:'content-type',value:'application/json'}],postData:{mimeType:'application/json',text:'{"q":"${__groovy(1)}"}'}},response:{status:201,content:{}}},
]}};

async function listen(t,handler) {
  const server=createServer(handler);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(done=>{server.closeAllConnections();server.close(done);}));
  return server;
}
/** The recorder pod and the platform API, both on loopback. */
async function peers(t,options={}) {
  const state={calls:[],proxied:[],status:options.status??'stopped',recorders:options.recorders??[],created:undefined};
  const proxy=await listen(t,(req,res)=>{
    state.proxied.push({url:req.url,auth:req.headers['proxy-authorization']});
    res.end('through');
  });
  proxy.on('connect',(req,socket)=>{
    state.proxied.push({url:req.url,auth:req.headers['proxy-authorization']});
    socket.end('HTTP/1.1 200 Connection Established\r\n\r\ntunnelled');
  });
  const api=await listen(t,async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const body=chunks.length?JSON.parse(Buffer.concat(chunks)):undefined;
    const path=new URL(req.url,'http://x').pathname,key=req.method+' '+path;
    state.calls.push({key,body,url:req.url});
    const send=(value,status=200)=>{res.statusCode=status;res.end(JSON.stringify(value));};
    if(req.headers.authorization!=='Bearer '+token) return send({},401);
    const row=()=>({id:'prc-0000000001',name:'miniperf-generated_checkout',status:state.status,
      ...(state.status==='ready'&&{connect:{scheme:'http',host:'127.0.0.1',port:proxy.address().port,username:'prc-0000000001'}}),
      ...(state.status==='error'&&{errorMessage:'no capacity'})});
    if(key==='GET /v1/me') return send({apiKey:{accountId:'acn-0000000001'}});
    if(key==='GET /v1/proxy-recorders') return send({items:state.recorders});
    if(key==='GET /v1/proxy-recorders/capabilities') return send({pdcs:options.pdcs??[{id:'pdc-0000000001',name:'Lab',gateway:true,direct:false}]});
    if(key==='POST /v1/proxy-recorders') {state.created=body;return send(row(),201);}
    if(key==='POST /v1/proxy-recorders/prc-0000000001/start') {state.status=options.startStatus??'ready';return send({recorder:row(),recording:{id:'trc-0000000001',status:'capturing'}},202);}
    if(key==='POST /v1/proxy-recorders/prc-0000000001/stop') {state.status='stopped';return send({recorder:row()},202);}
    if(key==='GET /v1/proxy-recorders/prc-0000000001') return send(row());
    if(key==='GET /v1/proxy-recorders/prc-0000000001/credentials') return send({username:'prc-0000000001',secret});
    if(key==='GET /v1/proxy-recorders/prc-0000000001/ca.pem') return res.end(pem);
    if(key==='GET /v1/traffic-recordings/trc-0000000001/har') return send(har);
    send({},404);
  });
  state.settings={token,account:'acn-0000000001',address:`http://127.0.0.1:${api.address().port}`};
  process.env.MAXOPERF_API_URL=state.settings.address;
  t.after(()=>{delete process.env.MAXOPERF_API_URL;});
  return state;
}
async function recorder(t,state,spec={},extra={}) {
  const dir=await realpath(await mkdtemp(join(tmpdir(),'mp-recorder-')));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const output=[],scope={label:'checkout'};
  const module=createProxyRecorder(spec,{moduleSettings:state.settings,projectDir:dir,artifactsDir:dir,recorder:scope,
    output:line=>output.push(line),stopReason:()=>({exitCode:0}),...extra});
  return {dir,output,scope,module,context:{signal:new AbortController().signal}};
}
const through=(address,url)=>new Promise((done,fail)=>{
  const proxy=new URL(address);
  request({host:proxy.hostname,port:proxy.port,path:url},res=>{let text='';res.on('data',d=>text+=d);res.on('end',()=>done(text));}).on('error',fail).end();
});

// integration feature: modules/proxy2jmx
test('proxy2jmx creates a recorder, relays the workload with credentials and writes both plans',async t=>{
  const f=await peers(t),r=await recorder(t,f,{'smart-output':'smart.jmx'});
  await r.module.prepare(r.context);
  await r.module.startup(r.context);
  assert.deepEqual(f.created,{name:'miniperf-generated_checkout',privateDatacenterId:'pdc-0000000001',exposure:'gateway'});
  const env=recordingEnvironment({[recordingProxy]:r.scope.address},{});
  assert.equal(env.http_proxy,r.scope.address);
  assert.doesNotMatch(JSON.stringify(env),/mpxs_/);
  assert.equal(await through(env.http_proxy,'http://shop.example.test/cart'),'through');
  const socket=connect(new URL(env.http_proxy).port,'127.0.0.1');
  socket.write('CONNECT shop.example.test:443 HTTP/1.1\r\nHost: shop.example.test:443\r\n\r\n');
  let tunnel='';for await(const chunk of socket) {tunnel+=chunk;if(tunnel.includes('tunnelled'))break;}
  const auth='Basic '+Buffer.from('prc-0000000001:'+secret).toString('base64');
  assert.deepEqual(f.proxied.map(x=>x.auth),[auth,auth]);
  await r.module.shutdown(r.context);
  assert.equal(r.scope.address,undefined);
  assert.equal(f.status,'stopped');
  await r.module.postProcess(r.context);
  const simple=await readFile(join(r.dir,'generated_checkout.simple.jmx'),'utf8');
  const smart=await readFile(join(r.dir,'smart.jmx'),'utf8');
  assert.match(simple,/app\.css/);
  assert.doesNotMatch(smart,/app\.css|CookieManager" enabled="false"/);
  assert.match(smart,/CookieManager/);
  assert.match(smart,/HTTPSamplerProxy/);
  assert.match(r.output.join('\n'),/masked/);
  assert.match(r.output.join('\n'),/recorder-ca\.pem/);
  assert.doesNotMatch(r.output.join('\n'),/mpxs_|secretvalue/);
});

test('a recorder that fails to start stops the run and writes no plan',async t=>{
  const f=await peers(t,{startStatus:'error'}),r=await recorder(t,f);
  await r.module.prepare(r.context);
  await assert.rejects(r.module.startup(r.context),/did not start: no capacity/);
  await r.module.shutdown(r.context);
  await r.module.postProcess(r.context);
  assert.equal(r.scope.address,undefined);
  assert.equal(f.calls.some(c=>c.url.includes('/har')),false);
});

test('proxy2jmx reuses a named recorder, stops a leftover one and refuses an unsupported platform',async t=>{
  const f=await peers(t,{status:'ready',recorders:[{id:'prc-0000000001',name:'ci',status:'ready'}]}),r=await recorder(t,f,{recorder:'ci'});
  await r.module.prepare(r.context);
  assert.equal(f.status,'stopped');
  assert.equal(f.created,undefined);
  const none=await peers(t,{pdcs:[]}),other=await recorder(t,none);
  await assert.rejects(other.module.prepare(other.context),/No private datacenter/);
});

test('recorded values never become JMeter expressions',()=>{
  const {text,samplers}=harToJmx(har,'generated',false);
  assert.equal(samplers,3);
  assert.doesNotMatch(text,/(?<!\\)\$\{/);
  assert.equal(harToJmx({log:{entries:[]}},'generated',true).samplers,0);
  assert.throws(()=>harToJmx({},'generated',true),/invalid HAR/);
});

test('a Linux browser launcher receives the relay as Chromium flags only while recording',()=>{
  const base={CHROMIUM_USER_FLAGS:'--own',XDG_CURRENT_DESKTOP:'GNOME'};
  assert.equal(recordingEnvironment({},base),base);
  const env=recordingEnvironment({[recordingProxy]:'http://127.0.0.1:9'},base);
  assert.equal(env.CHROMIUM_USER_FLAGS,'--proxy-server=http://127.0.0.1:9');
  assert.equal(env.XDG_CURRENT_DESKTOP,undefined);
});

test('Selenium gets the relay and CA, keeps user exclusions and drops inherited recorder variables',()=>{
  const base={MINIPERF_SELENIUM_RECORDER:'stale',MINIPERF_SELENIUM_RECORDER_SPKI:'stale',NO_PROXY:'internal.example.test'};
  assert.equal(seleniumEnvironment({},base).MINIPERF_SELENIUM_RECORDER,undefined);
  assert.equal(seleniumEnvironment({},base).MINIPERF_SELENIUM_RECORDER_SPKI,undefined);
  const env=seleniumEnvironment({[recordingProxy]:'http://127.0.0.1:9',[recordingSpki]:'abc='},base);
  assert.equal(env.MINIPERF_SELENIUM_RECORDER,'http://127.0.0.1:9');
  assert.equal(env.MINIPERF_SELENIUM_RECORDER_SPKI,'abc=');
  assert.match(env.no_proxy,/internal\.example\.test/);
  assert.equal(env.http_proxy,undefined);
});

test('generate-failed-transactions writes failed_transactions.json without any API call',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'mp-failures-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const results=new ResultAggregator(),output=[];
  const reporter=createMaxoPerfReporter({'send-data':false,'generate-failed-transactions':true},{},{artifactsDir:dir,results,output:line=>output.push(line)});
  const sample={kind:'sample',sampleKind:'transaction',timestamp:Date.now(),timestampMs:Date.now(),label:'pay',scenarioId:'s',executor:'jmeter',success:false,outcome:'failed_error_code',elapsedMs:5,
    error:{code:'500',message:'boom'},failedTransactionUrls:['http://shop.example.test/pay']};
  results.add(sample);
  await reporter.onSample(sample);
  await reporter.flush({});
  const saved=JSON.parse(await readFile(join(dir,'failed_transactions.json'),'utf8'));
  assert.equal(saved.reportInfo.type,'FAILED_TRANSACTIONS');
  assert.equal(saved.transactions[0].label,'pay');
  assert.equal(saved.transactions[0].errors[0].cnt,1);
});

// The run starts the `pytest` executable, which can be broken while `import pytest` works.
const pytest=spawnSync('pytest',['--version']);
// feature: modules/proxy2jmx
test('a CLI run sends its pytest workload, and nothing else, through the recorder',{skip:pytest.status!==0&&'needs a working pytest: `pytest --version` failed',timeout:90000},async t=>{
  const f=await peers(t),dir=await realpath(await mkdtemp(join(tmpdir(),'mp-recorder-cli-')));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'test_shop.py'),"import urllib.request\ndef test_shop():\n    assert urllib.request.urlopen('http://shop.example.test/cart').read() == b'through'\n");
  await writeFile(join(dir,'run.yml'),`
settings: {artifacts-dir: out}
services: [{module: proxy2jmx, smart-output: smart.jmx}]
execution: [{executor: pytest, scenario: checkout}]
scenarios: {checkout: {script: test_shop.py}}
`);
  const env={...process.env,MAXOPERF_API_URL:f.settings.address,MAXOPERF_API_KEY:token};
  const child=spawn(process.execPath,[resolve('dist/cli.js'),'run.yml'],{cwd:dir,env,stdio:['ignore','pipe','pipe']});
  let output='';child.stdout.on('data',d=>output+=d);child.stderr.on('data',d=>output+=d);
  const [code]=await once(child,'close');
  assert.equal(code,0,output);
  assert.deepEqual(f.proxied.map(x=>x.url),['http://shop.example.test/cart']);
  assert.match(await readFile(join(dir,'smart.jmx'),'utf8'),/jmeterTestPlan/);
  assert.doesNotMatch(output,/mpxs_|secretvalue/);
});

// Bug: an unsupported Selenium browser could provision a recorder before Python refused the run.
// Fix: reject the resolved combination before any contact with the platform or proxy.
test('proxy2jmx refuses generated non-Chrome Selenium before contacting the recorder', {timeout:15000}, async t=>{
  const {compilePlan}=await import('../dist/plan.js');
  const {runSession,resolveBuiltinPlan}=await import('../dist/session.js');
  const state=await peers(t), dir=await mkdtemp(join(tmpdir(),'mp-recorder-refusal-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const config={modules:{capture:{...state.settings,class:'vendor.modules.Proxy2JMX'},
    ui:{class:'vendor.modules.SeleniumExecutor',command:join(dir,'no-browser-expected')}},
    services:['capture'],execution:[{executor:'ui',scenario:'checkout'}],
    scenarios:{checkout:{browser:'Chrome',requests:['http://127.0.0.1/']}}};
  assert.doesNotThrow(()=>resolveBuiltinPlan(compilePlan(config),config));
  for (const browser of ['Firefox','Safari']) {
    config.scenarios.checkout.browser=browser;
    await assert.rejects(runSession(compilePlan(config),config,{projectDir:dir,signal:t.signal}), /proxy2jmx.*Chrome/);
    assert.deepEqual(state.calls,[]);
    assert.deepEqual(state.proxied,[]);
  }
  config.services=[{module:'capture','run-at':'cloud'}];
  assert.equal(resolveBuiltinPlan(compilePlan(config),config).services.length,0);
});
