// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {chmod,mkdir,mkdtemp,readFile,readdir,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {LdjsonWriter} from '../dist/ldjson.js';
import {compilePlan} from '../dist/plan.js';
import {ResultAggregator} from '../dist/results.js';
import {RunCriteria} from '../dist/run-criteria.js';
import {createBuiltinService} from '../dist/services.js';
import {runSession} from '../dist/session.js';
import {bindRampJmeter} from '../dist/services/jmx-rampup.js';
import {createMaxoPerfReporter} from '../dist/services/maxoperf-provider.js';

process.env.MINIPERF_ALLOW_UNSIGNED_PLUGINS='1';
for(const name of Object.keys(process.env))if(name.startsWith('MAXOPERF_'))delete process.env[name];
const jtl='timeStamp,elapsed,label,responseCode,responseMessage,success\n1700000000000,25,cart,200,OK,true\n1700000001000,75,pay,500,No,false\n';

async function folder(t,files={}) {
  const dir=await realpath(await mkdtemp(join(tmpdir(),'module-parts-')));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  for(const [name,text] of Object.entries(files)) {
    await mkdir(dirname(join(dir,name)),{recursive:true});
    await writeFile(join(dir,name),text);
  }
  return dir;
}
/** A built-in service in `dir`. */
function service(name,dir,spec={},moduleSettings={},options={}) {
  const lines=[];
  const instance=createBuiltinService(name,{module:name,...spec},{projectDir:dir,artifactsDir:dir,explicitUserConfig:true,moduleSettings,
    output:line=>lines.push(line),stopReason:()=>({exitCode:0}),results:new ResultAggregator(),...options});
  return Object.assign(instance,{lines});
}
const context=()=>({signal:new AbortController().signal,emit:async()=>{},reportFailure(){}});
/** A session in `dir`. Returns its samples, its log lines and its error. */
async function session(dir,config,options={}) {
  const samples=[],lines=[];
  const change={execution:[{executor:'external-results-loader','data-file':'data.jtl'}],...config};
  const error=await runSession(compilePlan(change),change,{projectDir:dir,artifactsDir:dir,log:line=>lines.push(line),warning:line=>lines.push(line),
    onSample:sample=>{samples.push(sample);},...options}).then(()=>undefined,failure=>failure);
  return {samples,lines,error};
}
async function listen(t,answer) {
  const server=createServer(answer);
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>{server.closeAllConnections();server.close();});
  return server.address().port;
}

// feature: modules/appium
test('appium starts the configured server, waits for its status and stops it',{skip:process.platform==='win32'&&'the stand-in is a POSIX script'},async t=>{
  // Stands in for the listener of Appium 1.x: the same arguments, announcement and status route.
  const dir=await folder(t,{appium:`#!${process.execPath}
const arg=name=>process.argv[process.argv.indexOf(name)+1];
let asked=0;
require('node:http').createServer((req,res)=>{
  asked++;
  res.setHeader('content-type','application/json');
  res.end(JSON.stringify(req.url==='/wd/hub/status'&&asked>1?{status:0,value:{build:{version:'1.22.3'}}}:{value:{ready:false}}));
}).listen(Number(arg('--port')),arg('--address'),()=>console.log('Appium REST http interface listener started on '+arg('--address')+':'+arg('--port')));
process.on('SIGTERM',()=>{require('node:fs').writeFileSync(__dirname+'/stopped','');process.exit();});`,'broken':'#!/bin/sh\necho "no driver" >&2\nexit 4\n'});
  await chmod(join(dir,'appium'),0o755);await chmod(join(dir,'broken'),0o755);
  const probe=createServer();
  await new Promise(done=>probe.listen(0,'127.0.0.1',done));
  const {port}=probe.address();
  await new Promise(done=>probe.close(done));
  const status=()=>fetch(`http://127.0.0.1:${port}/wd/hub/status`).then(reply=>reply.json());
  const appium=service('appium',dir,{},{path:join(dir,'appium'),port,timeout:20});
  assert.throws(()=>appium.check(),/Appium is not running/);
  try {
    await appium.startup(context());
    assert.equal(appium.check(),false);
    assert.equal((await status()).value.build.version,'1.22.3');
  } finally {await appium.shutdown();}
  await assert.rejects(status(),/fetch failed/);
  assert.equal(await readFile(join(dir,'stopped'),'utf8'),'');
  await assert.rejects(service('appium',dir,{},{path:join(dir,'broken'),port}).startup(context()),/Appium exited 4: no driver/);
  await assert.rejects(service('appium',dir,{},{path:join(dir,'absent'),port}).startup(context()),/Appium failed: .*ENOENT/);
});

// feature: modules/jmx-rampup
test('jmx-rampup passes targets of an authenticated controller to JMeter',{timeout:60000},async t=>{
  const dir=await folder(t);
  const peer=spawn('python3',[resolve('test/fixtures/jmx-rampup-peer.py'),dir],{stdio:['ignore','pipe','inherit']});
  const ended=new Promise(done=>peer.once('close',done));
  t.after(async()=>{peer.kill();await ended;});
  const ports=JSON.parse(await new Promise((done,fail)=>{peer.stdout.once('data',done);peer.once('error',fail);}));
  const settings={enabled:true,rampup_addr:'127.0.0.1',rampup_port:ports.control};
  // Polls until the service has written a line.
  async function poll(rampup_pass) {
    const run=context(),ramp=service('jmx-rampup',dir,{},{...settings,rampup_pass});
    ramp.prepare(run);
    const jmeter=await bindRampJmeter(run.signal,dir);
    for(let i=0;!ramp.lines.length&&i<100;i++) {
      await ramp.check(run);
      await new Promise(done=>setTimeout(done,100));
    }
    ramp.shutdown(run);
    return {jmeter,lines:ramp.lines};
  }
  // The peer sends its target once the load has reached the site.
  await fetch(`http://127.0.0.1:${ports.http}/visit`);
  const {jmeter,lines}=await poll('fixture');
  assert.deepEqual(lines,['JMeter ramp-up target 3 delivered to 1 local executor(s)']);
  assert.ok(jmeter.args.includes('-Jminiperf.rampup.file='+join(dir,'rampup-target')));
  assert.equal(await readFile(join(dir,'rampup-target'),'utf8'),'3');
  assert.equal(await readFile(join(dir,'rampup.out'),'utf8'),lines[0]+'\n');
});

// feature: modules/unpacker
test('unpacker extracts archives into the artifacts and leaves nothing of a broken one',async t=>{
  const dir=await folder(t,{'broken.zip':'no archive'});
  execFileSync('python3',['-I','-c',`import sys, zipfile
with zipfile.ZipFile(sys.argv[1],'w') as z: z.writestr('data/cart.csv','id\\n7\\n')
with zipfile.ZipFile(sys.argv[2],'w') as z: z.writestr('../escape.csv','x')`,join(dir,'suite.zip'),join(dir,'escape.zip')]);
  const out=join(dir,'out');
  await mkdir(out);
  let unpacked;
  const unpack=(...files)=>service('unpacker',dir,{files},{},{artifactsDir:out,onUnpacked:(...found)=>{unpacked=found;}}).prepare(context());
  await assert.rejects(unpack('suite.zip','broken.zip'),/Could not unpack ZIP resources/);
  await assert.rejects(unpack('escape.zip'),/Could not unpack ZIP resources/);
  await assert.rejects(unpack('absent.zip'),/ZIP file not found: absent\.zip/);
  assert.deepEqual(await readdir(out),[]);
  await unpack('suite.zip');
  assert.equal(await readFile(join(out,'data/cart.csv'),'utf8'),'id\n7\n');
  assert.deepEqual(unpacked,[new Map([['suite.zip','suite']]),['data']]);
});

let pip=true;
try {execFileSync('python3',['-m','pip','--version'],{stdio:'ignore'});} catch {pip=false;}
// feature: modules/pip-install
test('pip-install puts a wheel on the Python path for the run only',{skip:!pip&&'needs python3 with pip',timeout:90000},async t=>{
  const dir=await folder(t),wheels=join(dir,'wheels');
  execFileSync('python3',[resolve('test/fixtures/pip-install/make_wheel.py'),wheels,'1.0']);
  const saved={...process.env};
  t.after(()=>{process.env=saved;});
  delete process.env.PYTHONPATH;
  Object.assign(process.env,{HOME:dir,PIP_NO_INDEX:'1',PIP_FIND_LINKS:pathToFileURL(wheels).href,PIP_CONFIG_FILE:'/dev/null'});
  const version=()=>execFileSync('python3',['-c','import miniperf_pip_fixture as m; print(m.VERSION)'],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();
  const install=async(...packages)=>{
    const pips=service('pip-install',dir,{packages});
    await pips.prepare(context());
    return pips;
  };
  const pips=await install('miniperf-pip-fixture==1.0');
  assert.deepEqual(pips.lines,['pip-install installed 1 requested package(s)']);
  assert.equal(version(),'1.0');
  await pips.postProcess();
  assert.equal(process.env.PYTHONPATH,undefined);
  assert.throws(version);
  const missing=await install('miniperf-never-published-fixture');
  assert.match(missing.lines[0],/WARNING: pip install failed \(exit 1\), continuing the run/);
  await missing.postProcess();
});

// feature: modules/passfail
test('passfail judges the samples of a session',async t=>{
  const dir=await folder(t,{'data.jtl':jtl});
  // The caller of a session feeds its samples to the rules.
  const judge=criteria=>{
    const rules=new RunCriteria(compilePlan({reporting:[{module:'passfail',criteria}]}),()=>{});
    return session(dir,{},{runCriteria:rules,onSample:sample=>rules.add(sample)});
  };
  assert.equal((await judge(['fail>1'])).error,undefined);
  const {error}=await judge(['One of pay failed: fail of pay>0']);
  assert.equal(error.exitCode,3);
  assert.match(error.message,/One of pay failed/);
  assert.match((await judge(['fail of refund>0'])).error.message,/no transaction is named "refund"/);
});

// feature: modules/junit-xml modules/final-stats
test('junit-xml and final-stats report the samples and the rules of a session',async t=>{
  const dir=await folder(t,{'data.jtl':jtl}),config={reporting:[
    {module:'passfail',criteria:['Payments: fail of pay>0, continue as failed','Slow: avg-rt>1s, continue as failed']},{module:'final-stats','test-duration':false},
    {module:'junit-xml',filename:'labels.xml'},{module:'junit-xml','data-source':'pass-fail',filename:'rules.xml'}]};
  const rules=new RunCriteria(compilePlan(config),()=>{}),aggregate=new ResultAggregator();
  const {lines,error}=await session(dir,config,{runCriteria:rules,aggregate,onSample:sample=>{rules.add(sample);aggregate.add(sample);}});
  assert.equal(error.exitCode,3);
  assert.ok(lines.includes('Samples count: 2, 50.00% failures'),lines.join('\n'));
  const cases=async name=>(await readFile(join(dir,name),'utf8')).split('<testcase ').slice(1).map(text=>[/ name="([^"]*)"/.exec(text)[1],/<error message="([^"]*)"/.exec(text)?.[1]]);
  assert.deepEqual(await cases('labels.xml'),[['cart',undefined],['pay','No']]);
  const [[paid,problem],slow,...more]=await cases('rules.xml');
  assert.match(paid+problem,/Payments.*Payments/);
  assert.match(slow[0],/Slow/);
  assert.deepEqual([slow[1],more],[undefined,[]]);
});

// feature: modules/consolidator
test('consolidator settings change the samples and percentiles of a session',async t=>{
  const dir=await folder(t,{'data.jtl':jtl+'1700000002000,10,ignored,200,OK,true\n'});
  const run=(settings,options)=>session(dir,{settings:{aggregator:'consolidator'},modules:{consolidator:settings},
    reporting:[{module:'final-stats','test-duration':false,'summary-labels':false}]},options);
  const usual=await run({});
  assert.deepEqual(usual.samples.map(({label})=>label),['cart','pay']);
  assert.deepEqual((await run({'ignore-labels':['pay']})).samples.map(({label})=>label),['cart','ignored']);
  // Without a sample observer the session totals the samples itself.
  const levels=async settings=>(await run(settings,{onSample:undefined})).lines.flatMap(line=>/^Percentile ([\d.]+)%/.exec(line)?.[1]??[]);
  assert.ok((await levels({})).includes('99.9'));
  assert.deepEqual(await levels({percentiles:[10,90]}),['10','90']);
  assert.match((await run({percentiles:[200]})).error.message,/list of numbers from 0 to 100/);
});

/** An installed plugin whose executor `cases` runs `check`. */
const cases=check=>({'node_modules/acme-pack/package.json':JSON.stringify({name:'acme-pack',version:'1.0.0',type:'module',exports:'./index.js'}),
  'package.json':'{"private":true}','node_modules/acme-pack/index.js':`import {appendFileSync} from 'node:fs';
const wait=ms=>new Promise(done=>setTimeout(done,ms));
export default {manifest:{id:'acme',packageVersion:'1.0.0',sdkVersion:'^0.1.0',configSchema:{},hooks:[],sampleKinds:['functional-case'],controls:[],capabilities:[]},
contributions:{executors:{cases:{create:({name,projectDir})=>({async check(ctx){${check};return true;}})}}}};`});

// feature: modules/functional-consolidator
test('functional-consolidator reports cases instead of load samples',async t=>{
  const dir=await folder(t,cases(`await ctx.emit({kind:'functional-case',timestamp:1000,label:'opens',status:'passed',elapsedMs:5});
    await ctx.emit({kind:'functional-case',timestamp:1000,label:'pays',status:'failed',elapsedMs:5,message:'no money'})`));
  const run=aggregator=>session(dir,{settings:{plugins:['acme-pack'],aggregator},execution:[{executor:'acme:cases',scenario:{}}],
    reporting:[{module:'final-stats','test-duration':false}]});
  const functional=await run('functional-consolidator');
  assert.equal(functional.error,undefined);
  assert.ok(functional.lines.includes('Total: 2 tests')&&functional.lines.includes('Test pays failed: no money'),functional.lines.join('\n'));
  assert.ok(!(await run('consolidator')).lines.some(line=>/Total: 2 tests|pays/.test(line)));
  assert.match((await run('functional')).error.message,/No aggregator registered for "functional"/);
});

// feature: modules/local
test('local runs entries together unless its settings limit them',async t=>{
  const dir=await folder(t,cases("const log=text=>appendFileSync(projectDir+'/order',text);log('+'+name);await wait(150);log('-'+name)")),log=join(dir,'order');
  const run=async local=>{
    await rm(log,{force:true});
    const {error}=await session(dir,{settings:{plugins:['acme-pack'],'check-interval':'5ms'},modules:{local},execution:['a','b'].map(name=>({executor:'acme:cases',name,scenario:{}}))});
    assert.equal(error,undefined);
    return readFile(log,'utf8');
  };
  assert.match(await run({}),/^\+a\+b/);
  assert.equal(await run({capacity:1}),'+a-a+b-b');
  assert.equal(await run({sequential:true}),'+a-a+b-b');
  assert.throws(()=>compilePlan({modules:{local:{capacity:-1}}}),/capacity/);
});

// feature: modules/maxoperf
test('maxoperf stores the results of a finished run under a project',async t=>{
  const dir=await folder(t),calls=[];
  let refuse=false;
  const port=await listen(t,async(req,res)=>{
    let body='';
    for await(const chunk of req)body+=chunk;
    calls.push([req.method,req.url,req.headers.authorization,body&&JSON.parse(body)]);
    const reply=req.url==='/v1/me'?{apiKey:{accountId:'acn-0000000001'}}:req.url==='/v1/projects'?{projects:[{id:'prj-0000000001',name:'Shop'}]}:{};
    res.writeHead(refuse&&req.method==='PUT'?403:200,{'content-type':'application/json'}).end(JSON.stringify(reply));
  });
  process.env.MAXOPERF_API_URL='http://127.0.0.1:'+port;
  t.after(()=>{delete process.env.MAXOPERF_API_URL;});
  const writer=await LdjsonWriter.create({directory:dir,flushIntervalMs:0});
  await writer.add({timestampMs:1700000000000,scenarioId:'cart',scenarioRef:'cart',executor:'k6',label:'pay',sampleKind:'transaction',outcome:'passed',elapsedMs:100});
  await writer.finalize();
  const send=async()=>{
    const lines=[],reporter=createMaxoPerfReporter({project:'Shop',test:'My Test'},{token:'mpak_part',live:false},{artifactsDir:dir,output:line=>lines.push(line)});
    await reporter.prepare(context());
    await reporter.flush();
    return lines;
  };
  assert.match((await send())[0],/results upload after the run to project prj-0000000001 as "my-test-results"/);
  const [method,url,key,body]=calls.at(-1);
  assert.deepEqual([method,url,key],['PUT','/v1/projects/prj-0000000001/miniperf/my-test-results/reports','Bearer mpak_part']);
  assert.deepEqual([body.payload.transaction.passed,body.payload.transaction.p95Ms],[1,100]);
  refuse=true;
  await assert.rejects(send(),/MaxoPerf request failed \(403\)[^]*Check the API key/);
});
