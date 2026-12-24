// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {LdjsonWriter} from '../dist/ldjson.js';
import {compilePlan} from '../dist/plan.js';
import {loadPlugins} from '../dist/plugins.js';
import {ResultAggregator} from '../dist/results.js';
import {RunCriteria} from '../dist/run-criteria.js';
import {createSampleConsumers} from '../dist/sample-plugins.js';
import {runSchedule} from '../dist/scheduler.js';
import {createBuiltinReporter,createBuiltinService} from '../dist/services.js';
import {consolidatedLabels} from '../dist/consolidator-filter.js';
import {consolidatorPercentiles} from '../dist/consolidator-percentiles.js';
import {createInfluxReporter} from '../dist/services/influx.js';
import {rampGoals} from '../dist/services/jmx-rampup.js';
import {readRampChange} from '../dist/services/jmx-rampup-peer.js';
import {assertNoPluginContributions,createMaxoPerfCloudProvisioner,createMaxoPerfReporter,hostedSettings,select} from '../dist/services/maxoperf-provider.js';
import {harToJmx} from '../dist/services/proxy-recorder.js';
import {replaceArchiveReferences} from '../dist/services/unpacker.js';

const context=()=>({signal:new AbortController().signal,reportFailure(){}});
/** A built-in service with its entry, its `modules` settings and what it prints. */
function service(name,spec={},moduleSettings={},options={}) {
  const lines=[];
  const instance=createBuiltinService(name,{module:name,...spec},{projectDir:tmpdir(),artifactsDir:tmpdir(),explicitUserConfig:true,moduleSettings,
    output:line=>lines.push(line),stopReason:()=>({exitCode:0}),results:new ResultAggregator(),...options});
  return Object.assign(instance,{lines});
}
const sample=(second,fields={})=>({timestampMs:second*1000,scenarioId:'cart',executor:'fixture',label:'pay',
  sampleKind:'transaction',outcome:'passed',elapsedMs:100,...fields});
const failed={outcome:'failed_error_code',error:{code:'503',message:'offline'}};

async function folder(t) {
  const dir=await mkdtemp(join(tmpdir(),'module-unit-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}

// feature: modules/local
test('local runs as many entries together as its settings allow',async()=>{
  const most=async local=>{
    let now=0,top=0;
    const entry=()=>({startup(){top=Math.max(top,++now);},check(){now--;return true;}});
    await runSchedule([{modules:[entry(),entry(),entry()]}],{maxConcurrency:compilePlan({modules:{local}}).capacity,checkIntervalMs:1});
    return top;
  };
  assert.deepEqual([await most({}),await most({capacity:2}),await most({sequential:true})],[3,2,1]);
  assert.throws(()=>compilePlan({modules:{local:{capacity:1.5}}}),/capacity must be a positive whole number/);
});

// Services that own a process: here only what they accept, before anything starts.
// feature: modules/appium modules/android-emulator modules/virtual-display modules/pip-install modules/shellexec
for(const [name,accepted,refused] of [
  ['appium',[{},{path:'/opt/appium',port:4800,timeout:'5s'}],[
    [{},{addr:'0.0.0.0'},/Appium service requires address 127\.0\.0\.1/],[{},{port:70000},/Invalid Appium port/],
    [{},{timeout:'3m'},/Invalid Appium timeout/],[{},{path:7},/Appium path must be a nonempty string/],[{port:1},{},/Unsupported Appium options: port/]]],
  ['android-emulator',[{'run-at':'local'},{timeout:'2m'}],[
    [{},{timeout:0},/Invalid Android emulator timeout/]]],
  ['virtual-display',[{width:800,height:600},{path:'/usr/bin/Xvfb'}],[
    [{width:0},{},/Invalid virtual display width/],[{height:9000},{},/Invalid virtual display height/],
    [{depth:8},{},/Unsupported virtual display options: depth/],[{},{path:1},/Virtual display path must be a string/]]],
  ['pip-install',[{packages:['a==1',{name:'b',version:2}],temp:false},{temp:true}],[
    [{packages:'a'},{},/packages must be a list/],[{packages:[{version:''}]},{},/requires a package name/],
    [{packages:[{name:'a',version:[]}]},{},/Invalid pip-install package version/],[{},{temp:'no'},/temp must be a boolean/],
    [{packages:['a']},{},/requires an explicitly authored local configuration/,{explicitUserConfig:false}]]],
  ['shellexec',[{prepare:'a',startup:['b',{command:'c',background:true,env:{A:1}}]},{'default-cwd':'artifacts-dir',env:{B:2}}],[
    [{prepare:' '},{},/Invalid prepare shell command/],[{check:{command:'a',background:'yes'}},{},/background must be boolean/],
    [{shutdown:{command:'a','ignore-failure':1}},{},/ignore-failure must be boolean/],[{prepare:{command:'a',cwd:1}},{},/cwd must be a path/],
    [{prepare:'a'},{env:['A']},/environment must be a mapping/],[{prepare:'a'},{'default-cwd':1},/default-cwd must be a path/],
    [{prepare:'a'},{},/explicitly authored local configuration/,{explicitUserConfig:false}]]],
])test(name+' accepts its documented options and refuses wrong ones',()=>{
  assert.equal(typeof service(name,...accepted).check,'function');
  for(const [spec,settings,message,options] of refused)assert.throws(()=>service(name,spec,settings,options),message);
});

// feature: modules/android-emulator
test('android-emulator asks for its path and virtual device',async()=>{
  const home=process.env.ANDROID_HOME;
  delete process.env.ANDROID_HOME;
  try {
    await assert.rejects(service('android-emulator').prepare(context()),/Set modules\.android-emulator\.path or ANDROID_HOME/);
    await assert.rejects(service('android-emulator',{},{path:7}).prepare(context()),/Invalid Android emulator path/);
    for(const avd of [undefined,'','../other'])await assert.rejects(service('android-emulator',{},{avd}).startup(context()),/Choose an AVD name/);
    // Another placement leaves the service out.
    assert.equal(service('android-emulator',{'run-at':'cloud'}).prepare,undefined);
  } finally {if(home!==undefined)process.env.ANDROID_HOME=home;}
});

// feature: modules/screenshoter modules/capturehar
for(const name of ['screenshoter','capturehar'])test(name+' says that a local run captures nothing',()=>{
  const capture=service(name);
  capture.startup();
  assert.deepEqual(capture.lines,[`WARNING: ${name} requires hosted capture; no capture was produced`]);
  assert.equal(capture.check(),false);
  assert.throws(()=>service(name,{},{},{provisioning:'cloud'}),{message:'Hosted capture is unavailable for '+name});
});

// feature: modules/install-checker
test('install-checker checks the tools that include and exclude leave',async()=>{
  const ran=[];
  const tools={k6:async()=>{ran.push('k6');},jmeter:async()=>{ran.push('jmeter');throw Error('no Java');},java:async()=>{ran.push('java');}};
  const check=settings=>service('install-checker',{},settings,{installTools:tools}).prepare(context());
  await assert.rejects(check({include:'k6,java'}),{name:'ToolCheckComplete'});
  assert.deepEqual(ran.splice(0),['k6','java']);
  await assert.rejects(check({exclude:['jmeter']}),{name:'ToolCheckComplete'});
  assert.deepEqual(ran.splice(0),['k6','java']);
  await assert.rejects(check({}),/Tool checks failed: jmeter \(no Java\)/);
  await assert.rejects(check({include:['gatling']}),/Tool checks failed: gatling/);
  await assert.rejects(check({include:['k6'],exclude:['k6']}),/No tool checks selected/);
  assert.throws(()=>service('install-checker',{},{offline:'yes'}),/install-checker offline must be a boolean/);
});

// feature: modules/jmx-rampup
test('jmx-rampup turns a command of the controller into user goals',async()=>{
  const goals=(...args)=>[...rampGoals(...args)];
  assert.deepEqual(goals(0,{concurrency:4,ramp_up_duration:1,ramp_up_steps:2},100),[{target:2,at:100},{target:4,at:130}]);
  assert.deepEqual(goals(4,{concurrency:1,ramp_up_duration:0,ramp_up_steps:0},100),[{target:1,at:100}]);
  assert.deepEqual(goals(4,{concurrency:0,ramp_up_duration:1,ramp_up_steps:1},100),[]);
  const key=name=>[0x8c,name.length,...Buffer.from(name),0x94];
  const command=[0x80,4,0x7d,0x94,0x28,...key('concurrency'),0x4b,9,...key('ramp_up_duration'),0x4b,2,...key('ramp_up_steps'),0x4e,0x75,0x2e];
  assert.deepEqual(readRampChange(Buffer.from(command)),{concurrency:9,ramp_up_duration:2,ramp_up_steps:0});
  assert.equal(readRampChange(Buffer.from([0x80,4,0x4e,0x2e])),null);
  assert.throws(()=>readRampChange(Buffer.from([0x80,4,0x63,0x2e])),/Invalid JMeter ramp-up command/);
  for(const wrong of [{rampup_addr:'10.0.0.1'},{rampup_port:0},{rampup_pass:7}])
    assert.throws(()=>service('jmx-rampup',{},{enabled:true,...wrong}).prepare(context()),/Invalid local JMeter ramp-up control settings/);
});

// feature: modules/monitoring
test('monitoring polls its sources and refuses unclear entries',async()=>{
  const seen=[];
  const plugin={monitorSources:{'acme:depth':{create:()=>async()=>({value:42,unit:'count'})}},monitorPermissions:['acme:depth'],onMonitoring:item=>{seen.push(item);}};
  const depth={label:'queue',metric:'depth',unit:'count'};
  const monitor=service('monitoring',{'acme:depth':[depth]},{},plugin);
  await monitor.prepare(context());
  await monitor.startup(context());
  for(let i=0;!seen.length&&i<100;i++) {
    await monitor.check(context());
    await new Promise(done=>setTimeout(done,5));
  }
  await monitor.shutdown(context());
  assert.deepEqual(seen.slice(0,1).map(({source,metric,value})=>[source,metric,value]),[['queue','depth',42]]);
  for(const [spec,message] of [[{},/Monitoring requires source settings/],[{nagios:[{}]},/Unsupported monitoring source: nagios/],
    [{local:[{metrics:[]}]},/metrics must be a nonempty list/],[{local:[{metrics:['heat']}]},/Unsupported local monitoring metrics: heat/],
    [{'acme:depth':[depth,depth]},/Duplicate monitor label and metric/],[{replay:'yes'},/replay must be boolean/]])
    assert.throws(()=>service('monitoring',spec,{},plugin),message);
});

// feature: modules/unpacker workloadKeys/run-at
test('unpacker replaces whole archive names, and only where it runs',async()=>{
  const config={execution:[{scenario:{script:'tests.zip'},files:['tests.zip','my tests.zip']}]};
  replaceArchiveReferences([config],new Map([['tests.zip','tests']]));
  assert.deepEqual(config,{execution:[{scenario:{script:'tests'},files:['tests','my tests.zip']}]});
  await assert.rejects(service('unpacker',{files:'tests.zip'}).prepare(context()),/files must be a list of up to 256 ZIP paths/);
  assert.equal(await service('unpacker',{files:'tests.zip','run-at':'cloud'}).prepare(context()),undefined);
});

// feature: modules/proxy2jmx
test('proxy2jmx writes the recorded requests as a JMeter plan',()=>{
  const entry=(method,url,extra={})=>({request:{method,url,headers:[{name:'Cookie',value:'id=1'},{name:'X-Shop',value:'${a}'}],...extra},response:{status:200}});
  const har={log:{entries:[entry('GET','http://shop.test/cart'),entry('GET','http://shop.test/logo.png'),entry('POST','http://shop.test/pay',{postData:{text:'total=5'}})]}};
  const simple=harToJmx(har,'shop',false),smart=harToJmx(har,'shop',true);
  assert.deepEqual([simple.samplers,smart.samplers],[3,2]);
  assert.match(simple.text,/GET \/logo\.png/);
  assert.match(simple.text,/id=1/);
  assert.doesNotMatch(smart.text,/logo\.png|id=1/);
  assert.match(smart.text,/total=5/);
  assert.match(smart.text,/\\\$\{a\}/);
  assert.throws(()=>harToJmx({log:{}},'shop',false),/invalid HAR document/);
  assert.throws(()=>service('proxy2jmx',{},{},{provisioning:'cloud'}),/Recorder requires local provisioning/);
  assert.throws(()=>service('proxy2jmx',{'simple-output':'a.jmx','smart-output':'a.jmx'},{},{recorder:{}}),/output paths must differ/);
});

// feature: modules/passfail
test('passfail stops or fails a run by its rules',()=>{
  const run=(samples,...criteria)=>{
    const stops=[],rules=new RunCriteria(compilePlan({reporting:[{module:'passfail',criteria}]}),verdict=>stops.push(verdict.exitCode));
    for(const item of samples)rules.add(item);
    for(const item of samples)rules.closeSecond(item.timestampMs);
    let verdict;
    try {rules.finish();} catch(error) {verdict=error;}
    return [verdict?.exitCode,verdict?.message,stops];
  };
  assert.deepEqual(run([sample(1),sample(2)],'fail>0'),[undefined,undefined,[]]);
  const [code,message]=run([sample(1),sample(2,failed)],'Failed pay: fail>0');
  assert.equal(code,3);
  assert.match(message,/Failed pay/);
  assert.deepEqual(run([sample(1,failed),sample(2,failed)],'fail>0 for 1s, stop as failed').at(-1),[3]);
  assert.deepEqual(run([sample(1,failed),sample(2,failed)],'fail>0 for 1s, stop as non-failed').at(-1),[0]);
  assert.throws(()=>run([],{condition:'>'}),/Each criterion must be a string or mapping with a subject/);
  assert.throws(()=>run([],'speed>1'),/unsupported criterion subject/);
});

// feature: modules/consolidator
test('consolidator settings choose percentiles, drop labels and fold similar ones',()=>{
  const config=settings=>({settings:{aggregator:'consolidator'},modules:{consolidator:settings}});
  assert.deepEqual(consolidatorPercentiles(config({percentiles:[99,50,50]})),[50,99]);
  assert.throws(()=>consolidatorPercentiles(config({percentiles:[101]})),/list of numbers from 0 to 100/);
  const labels=(settings,...names)=>{
    const project=consolidatedLabels(config(settings));
    return names.map(label=>project({kind:'observation',...sample(1,{label})})?.label);
  };
  assert.deepEqual(labels({},'ignore this','pay',''),[undefined,'pay','[empty]']);
  assert.deepEqual(labels({'ignore-labels':['pay']},'ignore this','pay now'),['ignore this',undefined]);
  assert.ok(new Set(labels({'generalize-labels':1},'order 1','order 2','order 3')).size<3);
  assert.equal(new Set(labels({'generalize-labels':0},'order 1','order 2','order 3')).size,3);
  assert.throws(()=>labels({'ignore-labels':[1]},'a'),/ignore-labels requires a list/);
  assert.throws(()=>labels({'generalize-labels':'few'},'a'),/generalize-labels requires a numeric limit/);
});

// feature: modules/functional-consolidator
test('functional-consolidator is built in and keeps each case under its own name',async()=>{
  const {registry}=await loadPlugins({projectDir:tmpdir(),packages:[]});
  const consumers=aggregator=>createSampleConsumers({aggregator},{},registry,{},'run.yml',instance=>instance);
  assert.deepEqual(await consumers('functional-consolidator'),[]);
  await assert.rejects(consumers('functional-consolidated'),/No aggregator registered for "functional-consolidated"/);
  const keeps=aggregator=>consolidatedLabels({settings:{aggregator}})({kind:'observation',...sample(1,{label:'ignored case'})})?.label;
  assert.deepEqual([keeps('functional-consolidator'),keeps('consolidator')],['ignored case',undefined]);
});

// feature: modules/junit-xml workloadKeys/data-source
test('junit-xml writes labels, functional cases or rules as test cases',async t=>{
  const projectDir=await folder(t),results=new ResultAggregator();
  results.add(sample(1,{label:'cart'}));
  results.add(sample(1,failed));
  const write=async(spec,cases=[])=>{
    const reporter=createBuiltinReporter('junit-xml',{filename:'x.xml',...spec},{results,projectDir,artifactsDir:projectDir,output(){},
      criteriaResults:()=>[{name:'fail>0',triggered:true,fail:true},{name:'slow',triggered:false,fail:true}]});
    for(const item of cases)reporter.onSample(item);
    await reporter.flush();
    return (await readFile(join(projectDir,'x.xml'),'utf8')).split('<testcase ').slice(1).map(text=>/name="([^"]*)"[^>]*>(?:<(\w+) message="([^"]*)")?/.exec(text.replace(/^classname="[^"]*" /,'')).slice(1));
  };
  assert.deepEqual(await write({}),[['cart',undefined,undefined],['pay','error','offline']]);
  assert.deepEqual(await write({'data-source':'pass-fail'}),[['fail&gt;0','error','fail&gt;0'],['slow',undefined,undefined]]);
  assert.deepEqual(await write({},[['opens','passed'],['pays','failed']].map(([label,status])=>({kind:'functional-case',timestamp:1,elapsedMs:5,label,status,message:'no money'}))),
    [['opens',undefined,undefined],['pays','failure','no money']]);
  await assert.rejects(write({'data-source':'logs'}),/Unsupported JUnit data source: logs/);
});

/** The lines of a final report. */
async function report(spec,options={},cases=[]) {
  const lines=[],results=new ResultAggregator();
  results.add(sample(1));
  results.add(sample(2,{...failed,elapsedMs:300}));
  const reporter=createBuiltinReporter('final-stats',spec,{results,projectDir:tmpdir(),artifactsDir:tmpdir(),output:line=>lines.push(line),durationSeconds:()=>3661,...options});
  for(const item of cases)reporter.onSample(item);
  await reporter.flush();
  return lines;
}
// feature: modules/final-stats workloadKeys/summary-labels workloadKeys/test-duration workloadKeys/report-tests
test('final-stats prints the sections that its options leave on',async()=>{
  const all=await report({},{percentiles:[50]});
  assert.deepEqual(all.slice(0,5),['Test duration: 1:01:01','Samples count: 2, 50.00% failures','Average response time: 0.200s','Percentile 50%: 0.100s',
    'Request label stats:\nlabel | status | succ | avg_rt | error']);
  assert.equal(all[5],'pay | FAIL | 50.00% | 0.200 | offline');
  assert.deepEqual(await report({'test-duration':false,summary:false,percentiles:false,'summary-labels':false}),[]);
  const tests=[{kind:'functional-case',label:'opens',status:'passed'},{kind:'functional-case',label:'pays',status:'failed',message:'no money'}];
  assert.deepEqual(await report({'test-duration':false},{functionalMode:true},tests),['Total: 2 tests','Test pays failed: no money']);
  assert.deepEqual(await report({'test-duration':false,'report-tests':'all'},{functionalMode:true},tests),['Total: 2 tests','Test opens - PASSED','Test pays - FAILED']);
  await assert.rejects(report({'dump-csv':true}),/dump-csv must be a path/);
  await assert.rejects(report({},{functionalMode:true},[{kind:'functional-case',label:'opens',status:'maybe'}]),/Invalid functional case/);
});

// feature: modules/influxdb-reporter workloadKeys/send-data
test('influxdb-reporter turns seconds into points for the configured server',async()=>{
  const settings={host:'db.test',port:8087,https:true,database:'perf',measurement:'run'};
  const send=async(spec={},change={},status=204)=>{
    const calls=[],results=new ResultAggregator();
    results.add(sample(1));
    results.add(sample(1,failed));
    const reporter=createInfluxReporter(spec,{...settings,...change},results,async(url,options)=>{calls.push([url,options.body]);return new Response(null,{status});},[50]);
    await reporter.flush();
    return calls;
  };
  const calls=await send({application:'shop'});
  assert.deepEqual(calls.map(([url])=>url),['https://db.test:8087/ping','https://db.test:8087/write?db=perf&precision=s']);
  assert.deepEqual(calls[1][1].trim().split('\n').slice(0,3),['run,transaction=pay,status=all,application=shop count=2,avg=0.1,pct50.0=0.1 1',
    'run,transaction=pay,status=ok,application=shop count=1 1','run,transaction=pay,status=ko,application=shop,responseCode=503,responseMessage=offline count=1 1']);
  assert.doesNotMatch((await send({percentiles:false}))[1][1],/pct/);
  assert.deepEqual(await send({'send-data':false}),[]);
  await assert.rejects(send({},{},500),/Influx connection failed \(500\)/);
  await assert.rejects(send({},{database:''}),/Influx database and measurement are required/);
  await assert.rejects(send({},{port:0}),/Invalid Influx host or port/);
});

const token='mpak_unit';
delete process.env.MAXOPERF_API_KEY;
// feature: modules/cloud
test('cloud settings join the shared ones, and what it cannot run is refused',()=>{
  assert.deepEqual(hostedSettings({maxoperf:{token,project:'Shop'},cloud:{timeout:'5s',project:'Old'}},['cloud']),{timeout:'5s',project:'Shop',token});
  const projects=[{id:'prj-1',name:'Shop'},{id:'prj-2',name:'Blog'}];
  assert.equal(select(projects,'Blog','project').id,'prj-2');
  assert.throws(()=>select(projects,undefined,'project'),/Choose a MaxoPerf project .*Visible: Shop \(prj-1\), Blog \(prj-2\)/);
  assert.throws(()=>select(projects,'News','project'),/No matching MaxoPerf project "News"/);
  const config={execution:[{executor:'acme:cases',scenario:{}}]};
  assert.throws(()=>assertNoPluginContributions({plan:compilePlan(config),config}),/Plugin contributions cannot run in MaxoPerf cloud: acme:cases/);
  const create=(settings,options={onRemoteResults(){}})=>createMaxoPerfCloudProvisioner({token,...settings},options);
  assert.equal(typeof create({}).prepare,'function');
  assert.throws(()=>create({'dedicated-ips':2}),/Setting dedicated-ips is not supported with MaxoPerf/);
  assert.throws(()=>create({},{}),/Remote result consumer is required/);
});

// feature: modules/maxoperf
test('maxoperf sends the totals of the run to the chosen project',async t=>{
  const artifactsDir=await folder(t),writer=await LdjsonWriter.create({directory:artifactsDir,flushIntervalMs:0}),calls=[];
  for(const item of [sample(1),sample(2,failed)])await writer.add({...item,executor:'k6',scenarioRef:'cart'});
  await writer.finalize();
  t.mock.method(globalThis,'fetch',async(url,{method,headers,body})=>{
    const {pathname}=new URL(url);
    calls.push([method??'GET',pathname,new Headers(headers).get('authorization'),body&&JSON.parse(body)]);
    return Response.json(pathname==='/v1/me'?{apiKey:{accountId:'acn-0000000001'}}:pathname==='/v1/projects'?{projects:[{id:'prj-0000000001',name:'Blog'},{id:'prj-0000000002',name:'Shop'}]}:{});
  });
  const reporter=createMaxoPerfReporter({project:'Shop',test:'Cart'},{token},{artifactsDir});
  await reporter.prepare(context());
  assert.ok(calls.every(([method])=>method==='GET'));
  await reporter.flush();
  const [method,path,key,{payload}]=calls.at(-1);
  assert.deepEqual([method,path,key],['PUT','/v1/projects/prj-0000000002/miniperf/cart-results/reports','Bearer '+token]);
  assert.deepEqual([payload.transaction.count,payload.transaction.passed],[2,1]);
});

test('maxoperf uploads unless its settings turn that off or cannot work',()=>{
  const create=settings=>{
    const lines=[];
    return {reporter:createMaxoPerfReporter({},settings,{artifactsDir:tmpdir(),output:line=>lines.push(line)}),lines};
  };
  assert.deepEqual(Object.keys(create({token}).reporter).sort(),['flush','prepare']);
  const off=create({token,'send-data':false});
  assert.deepEqual([off.reporter,off.lines],[{},['MaxoPerf: send-data is false; no results are uploaded.']]);
  assert.deepEqual(create({token,'send-interval':'5s'}).lines,['MaxoPerf: send-interval has no effect.']);
  assert.throws(()=>create({token,detach:true}),/Setting detach is not supported for local result upload/);
  assert.throws(()=>create({token,'session-id':'1'}),/Setting session-id is not supported with MaxoPerf/);
  assert.throws(()=>create({token:'other'}),/not a MaxoPerf API key/);
});
