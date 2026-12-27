// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {classicExecutors} from '../dist/executors/classic.js';
import {functionalExecutors} from '../dist/executors/functional.js';
import {javaArchive} from '../dist/executors/functional/java-archive.js';
import {prepareJunit} from '../dist/executors/functional/junit-source.js';
import {seleniumScenario} from '../dist/executors/functional/selenium-actions.js';
import {seleniumRunner} from '../dist/executors/functional/selenium-dispatch.js';
import {adjacentSuite} from '../dist/executors/functional/testng-source.js';
import {loadExecutors} from '../dist/executors/load.js';
import {k6NativeShortcuts} from '../dist/executors/load/k6-shortcuts.js';
import {molotovArgs} from '../dist/executors/load/molotov.js';
import {replayExecutors} from '../dist/executors/replay.js';
import {compilePlan} from '../dist/plan.js';
import {resolveVegeta} from '../dist/prerequisites/vegeta.js';
import {localScenarioId} from '../dist/run-criteria.js';

const url='http://shop.test/cart';
const signal=AbortSignal.timeout(60000);

async function save(dir,name,text='') {
  const path=join(dir,name);
  await mkdir(dirname(path),{recursive:true});
  await writeFile(path,text);
  return path;
}
async function output(dir,name) {
  const file=(await readdir(dir,{recursive:true})).find(file=>file.endsWith(name));
  assert.ok(file,name+' is written');
  return readFile(join(dir,file),'utf8');
}
/** Prepares a workload without starting its tool. */
async function prepare(module,dir,scenario,load={}) {
  const ctx={signal,emit:async()=>{},reportFailure(){},registerControl(){},registerCohort(){}};
  const task=await module.create({scenarioId:'s',scenario,projectDir:dir,artifactsDir:join(dir,'out'),...load},ctx);
  await task.prepare(ctx);
  return task;
}
/** Imports saved results and returns their events. */
async function replay(dir,config) {
  const events=[],ctx={signal,emit:async event=>{events.push(event);}};
  const task=await replayExecutors['external-results-loader'].create({scenarioId:'s',scenario:{},projectDir:dir,...config},ctx);
  while(!await task.check(ctx));
  return events;
}
const jtl='timeStamp,elapsed,label,responseCode,responseMessage,success\n1000,3,cart,200,OK,true\n';
function environment(t,values) {
  for(const [name,value] of Object.entries(values)) {
    const before=process.env[name];
    if(value===undefined)delete process.env[name];else process.env[name]=value;
    t.after(()=>{if(before===undefined)delete process.env[name];else process.env[name]=before;});
  }
}
/** Runs a test with its own folder. */
const scratch=proof=>async t=>{
  const dir=await mkdtemp(join(tmpdir(),'workload-keys-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await proof(dir,t);
};

// feature: workloadKeys/scenario workloadKeys/scenario-id workloadKeys/start-at
test('scenario, scenario-id and start-at decide what the plan runs, under which ID and when',()=>{
  const cart={requests:[url]};
  const plan=execution=>compilePlan({scenarios:{cart},execution:{executor:'k6',...execution}}).executions[0];
  assert.deepEqual(plan({scenario:'cart'}).scenario,cart);
  assert.throws(()=>plan({scenario:'gone'}),/Undefined scenario "gone"/);
  assert.equal(plan({scenario:'cart','start-at':'2030-01-02 03:04'}).startAt,'2030-01-02 03:04');
  for(const bad of [630,1500,true,{at:'10:30'}])assert.throws(()=>plan({scenario:'cart','start-at':bad}),/start-at must be quoted text such as "10:30"/);
  assert.equal(plan({scenario:'cart','start-at':'10:30'}).startAt,'10:30');
  for(const none of [null,''])assert.equal(plan({scenario:'cart','start-at':none}).startAt,undefined);
  assert.equal(localScenarioId('cart',{'scenario-id':'scn-1'},0),'scn-1');
  assert.throws(()=>localScenarioId('cart',{'scenario-id':''},0),/Scenario ID/);
});

test('an execution entry keeps its own keys under its settings and never changes the modules section',()=>{
  const config={modules:{apiritif:{caseIsolation:false}},execution:[{executor:'apiritif',caseIsolation:true,scenario:{requests:[url]}}]};
  const [entry]=compilePlan(structuredClone(config)).executions;
  assert.equal(entry.settings.caseIsolation,true);
  assert.deepEqual(config.modules.apiritif,{caseIsolation:false});
});

// feature: workloadKeys/load-source
test('load-source chooses whether the script or the workload owns the k6 schedule',()=>{
  const script="export const options={scenarios:{shop:{executor:'externally-controlled'}}};";
  const args=source=>k6NativeShortcuts(script,{concurrency:3,'hold-for':'8s','load-source':source},undefined,{},false);
  assert.deepEqual([args(),args('yaml')],[[],['--vus','3','--duration','8s']]);
  assert.throws(()=>args('script'),/remove YAML settings concurrency, hold-for/);
});

// feature: workloadKeys/load-segment
test('load-segment runs one share of the k6 script schedule',()=>{
  const args=segment=>k6NativeShortcuts('export default function(){}',{'load-source':'script','load-segment':segment},undefined,{},false);
  assert.deepEqual(args('2/3'),['--execution-segment','1/3:2/3','--execution-segment-sequence','0,1/3,2/3,1']);
  assert.throws(()=>args('4/3'),/load-segment requires/);
});

// feature: workloadKeys/fail-on-error
test('fail-on-error makes Molotov stop at the first failure',()=>{
  assert.deepEqual(molotovArgs({iterations:1,'fail-on-error':true},{}).slice(4,6),['--fail','1']);
  assert.throws(()=>molotovArgs({iterations:1,'fail-on-error':'yes'},{}),/fail-on-error must be boolean/);
});

// feature: workloadKeys/run-items workloadKeys/include-categories workloadKeys/exclude-categories workloadKeys/junit-version workloadKeys/additional-classpath workloadKeys/compile-target-java
test('run-items, categories, junit-version and additional-classpath select the JUnit tests',scratch(async dir=>{
  await save(dir,'console.jar');await save(dir,'lib.jar');
  const jar=await save(dir,'shop.jar');
  const args=async(settings,load)=>(await prepareJunit(await mkdtemp(join(dir,'run-')),jar,dir,'/jdk/bin/java',
    {consoleJar:'console.jar',...settings},{},load,signal)).args;
  const plain=await args({},{}),chosen=await args({'junit-version':4,'additional-classpath':['lib.jar']},
    {'run-items':['shop.Cart','shop.Pay#card'],'include-categories':'smoke','exclude-categories':['slow']});
  for(const arg of ['--select-class=shop.Cart','--select-method=shop.Pay#card','--include-tag=smoke','--exclude-tag=slow','--include-engine=junit-vintage'])
    assert.ok(chosen.includes(arg),arg);
  const classpath=list=>list[list.indexOf('--class-path')+1];
  assert.equal(classpath(plain).includes('lib.jar'),false);
  assert.ok(classpath(chosen).endsWith(join(dir,'lib.jar')));
  await assert.rejects(args({'compile-target-java':'seven'},{}),/compile-target-java/);
}));

// feature: workloadKeys/rc-file
test('rc-file replaces the generated Siege settings',scratch(async dir=>{
  const rc=await save(dir,'shop.rc','verbose = true\n');
  const run=file=>prepare(classicExecutors.siege,dir,{requests:[url]},{iterations:1,'rc-file':file});
  assert.equal((await run('shop.rc')).env.SIEGERC,rc);
  await assert.rejects(run(' '),/Invalid siege rc-file/);
}));

// feature: workloadKeys/skip-on-failure
test('skip-on-failure ends a Selenium journey after its first failure',()=>{
  const stops=scenario=>seleniumScenario({requests:[url],...scenario}).stopAfterFailure;
  assert.deepEqual([stops({}),stops({'skip-on-failure':true})],[false,true]);
  assert.throws(()=>stops({'skip-on-failure':1}),/skip-on-failure/);
});

// feature: workloadKeys/testng-xml
test('testng-xml selects TestNG for a Java Selenium suite',scratch(async dir=>{
  const jar=await save(dir,'shop.jar');
  assert.deepEqual([await seleniumRunner(jar,{},dir),await seleniumRunner(jar,{'testng-xml':'suite.xml'},dir)],['junit','testng']);
}));

// feature: workloadKeys/autodetect-xml
test('autodetect-xml decides whether the testng.xml next to the script is used',scratch(async dir=>{
  const script=join(dir,'tests.jar');
  assert.equal(await adjacentSuite(script,{}),'');
  const suite=await save(dir,'testng.xml','<suite/>');
  assert.equal(await adjacentSuite(script,{'autodetect-xml':true}),suite);
  assert.equal(await adjacentSuite(script,{'autodetect-xml':false}),'');
}));

// feature: workloadKeys/working-dir workloadKeys/jar-name
test('working-dir places the compiled Java suite and jar-name must name a JAR',scratch(async dir=>{
  assert.equal(javaArchive(dir,{'working-dir':'built'}).classes,join(dir,'built'));
  assert.throws(()=>javaArchive(dir,{'jar-name':'shop.zip'}),/Invalid Java jar-name/);
}));

// feature: workloadKeys/caseIsolation
test('caseIsolation dispatches single cases and needs the identity of the run',scratch(async dir=>{
  await save(dir,'shop.py');
  const create=settings=>functionalExecutors.pytest.create({scenarioId:'s',scenario:{script:'shop.py'},projectDir:dir,moduleSettings:settings});
  await create({});
  await assert.rejects(async()=>create({caseIsolation:true}),/Isolated case dispatch requires run/);
}));

// feature: workloadKeys/testFilter
test('testFilter refuses anything but one filter expression',scratch(async dir=>{
  const create=filter=>functionalExecutors.nunit.create({scenarioId:'s',scenario:{script:'Shop.dll'},projectDir:dir,moduleSettings:{testFilter:filter}});
  await create('Category=smoke');
  await assert.rejects(async()=>create(['smoke']),/testFilter must be a string/);
}));

// feature: workloadKeys/live-control workloadKeys/max-vus
test('live-control and max-vus reserve users in the generated k6 script',scratch(async(dir,t)=>{
  if(process.platform!=='linux')return t.skip('k6 live control needs Linux');
  const run=max=>prepare(loadExecutors.k6,dir,{requests:[url]},{concurrency:2,'hold-for':'8s','live-control':{'max-vus':max}});
  await run(5);
  assert.deepEqual(JSON.parse(/options = (.*);/.exec(await output(dir,'generated.js'))[1]).scenarios.miniperf,
    {executor:'externally-controlled',vus:2,maxVUs:5,duration:'8000ms'});
  await assert.rejects(run(1),/max-vus must be at least concurrency/);
}));

// feature: workloadKeys/plugins-dir
test('plugins-dir supplies the JMeter control plugins',scratch(async dir=>{
  const run=plugins=>prepare(loadExecutors.jmeter,dir,{requests:[url]},{'hold-for':'8s','live-control':{'max-vus':2,'plugins-dir':plugins}});
  await assert.rejects(run(dir),error=>error.code==='ENOENT'&&dirname(error.path)===dir);
  await assert.rejects(run('plugins'),/absolute plugins-dir/);
}));

// feature: workloadKeys/cohort-control workloadKeys/disable-native-api
test('cohort-control limits its users and disable-native-api takes a boolean',scratch(async dir=>{
  const run=(load,moduleSettings)=>prepare(loadExecutors.k6,dir,{requests:[url]},
    {runId:'r',sessionId:'s',runnerId:'w',iterations:4,'cohort-control':{'max-vus':2},moduleSettings,...load});
  await assert.rejects(run({concurrency:3}),/max-vus must be at least concurrency/);
  await assert.rejects(run({},{'disable-native-api':'yes'}),/disable-native-api must be boolean/);
}));

// feature: workloadKeys/scenario-ref
test('scenario-ref names the workload in the generated JMeter plan',scratch(async dir=>{
  const run=ref=>prepare(loadExecutors.jmeter,dir,{steps:[{id:'open',request:{url,method:'GET',status:200}}]},{concurrency:1,iterations:1,'scenario-ref':ref});
  await run('spring-sale');
  assert.match(await output(dir,'main.jmx'),/spring-sale/);
  await assert.rejects(run(5),/scenario-ref must be a string/);
}));

// feature: workloadKeys/k6-version
test('k6-version selects the binary of that major version',scratch(async(dir,t)=>{
  environment(t,{PATH:'',MINIPERF_K6_PATH:undefined,MINIPERF_K6_V1_PATH:'k6-one'});
  const start=async version=>(await prepare(loadExecutors.k6,dir,{requests:[url]},{'k6-version':version})).startup({signal});
  await assert.rejects(start(1),/Configured k6 path must be absolute/);
  await assert.rejects(start(3),/k6-version must be 1 or 2/);
}));

// feature: workloadKeys/java-home workloadKeys/maven-repository workloadKeys/miniperf-read-body-files
test('java-home, maven-repository and miniperf-read-body-files shape the Gatling project',scratch(async(dir,t)=>{
  await save(dir,'order.json','{"item":"book"}');
  const run=async settings=>{
    const task=await prepare(classicExecutors.gatling,dir,{requests:[{url,method:'POST','body-file':'order.json'}]},{iterations:1,moduleSettings:settings});
    t.after(()=>rm(task.stagedProject,{recursive:true,force:true}));
    return {env:task.env,dir:task.stagedProject,java:await output(task.stagedProject,'MiniperfSimulation.java')};
  };
  const {env,java,dir:staged}=await run({'java-home':'jdk','maven-repository':'m2','miniperf-read-body-files':true});
  assert.deepEqual([env.JAVA_HOME,env.REPO_HOME],[join(dir,'jdk'),join(dir,'m2')]);
  assert.match(java,/ElFileBody/);
  assert.equal(await output(staged,'miniperf-body-0.txt'),'{"item":"book"}');
  assert.doesNotMatch((await run({})).java,/ElFileBody/);
  await assert.rejects(run({'miniperf-read-body-files':'yes'}),/miniperf-read-body-files must be a boolean/);
}));

// feature: workloadKeys/data-format workloadKeys/data-format-version
test('data-format and data-format-version must match the saved results',scratch(async dir=>{
  await save(dir,'x.csv',jtl);
  const labels=async config=>(await replay(dir,{'data-file':'x.csv',...config})).map(event=>event.label);
  assert.deepEqual(await labels({'data-format':'jmeter-csv','data-format-version':1}),['cart']);
  await assert.rejects(labels({'data-format':'k6-csv'}),/does not match data-format k6-csv/);
  await assert.rejects(labels({'data-format':'jmeter-csv','data-format-version':9}),/Unsupported data-format-version 9 for jmeter-csv/);
}));

// feature: workloadKeys/duplicates
test('duplicates decides whether an equal report counts twice',scratch(async dir=>{
  await save(dir,'a.csv',jtl);await save(dir,'b.csv',jtl);
  await save(dir,'all.json',JSON.stringify({version:1,format:'jmeter-csv',shards:['a','b'].map(worker=>({worker,file:worker+'.csv'}))}));
  const count=async duplicates=>(await replay(dir,{'data-file':'all.json','data-format':'manifest-v1',duplicates,warning(){}}))
    .filter(event=>event.kind==='observation').length;
  assert.deepEqual([await count('keep'),await count('skip')],[2,1]);
  await assert.rejects(count('some'),/duplicates must be skip or keep/);
}));

// feature: workloadKeys/phantom-full-log
test('phantom-full-log supplies the exchanges of a Phantom report',scratch(async dir=>{
  await save(dir,'phout.log','1700000000.123\tcart\t5000\t1000\t500\t3000\t500\t4500\t20\t30\t0\t200\n');
  const run=log=>replay(dir,{'data-file':'phout.log','data-format':'phantom-phout',captureErrorBodies:true,'phantom-full-log':log});
  assert.equal((await run()).length,1);
  await assert.rejects(run('full.log'),error=>error.code==='ENOENT'&&error.path===join(dir,'full.log'));
  await assert.rejects(run(''),/phantom-full-log must be a nonempty path/);
}));

// feature: workloadKeys/results-timeout
test('results-timeout ends a followed report after its idle time',scratch(async(dir,t)=>{
  await save(dir,'x.csv',jtl);
  t.mock.timers.enable({apis:['Date'],now:1000});
  const ctx={signal,emit:async()=>{}};
  const task=await replayExecutors['external-results-loader'].create(
    {scenarioId:'s',scenario:{},projectDir:dir,'data-file':'x.csv',tail:true,'results-timeout':'10s'},ctx);
  assert.equal(await task.check(ctx),false);
  t.mock.timers.tick(9000);
  assert.equal(await task.check(ctx),false);
  t.mock.timers.tick(1000);
  assert.equal(await task.check(ctx),true);
}));

// feature: workloadKeys/cache-dir workloadKeys/downloads-disabled
test('cache-dir is searched for a tool and downloads-disabled forbids to fetch it',scratch(async(dir,t)=>{
  environment(t,{PATH:'',MINIPERF_VEGETA_PATH:undefined,MINIPERF_DISABLE_DOWNLOADS:undefined});
  const find=settings=>resolveVegeta({'cache-dir':'tools',...settings},dir,signal);
  await assert.rejects(find({'downloads-disabled':'yes'}),/downloads-disabled must be a boolean/);
  await assert.rejects(find({'downloads-disabled':true}),/missing or corrupt in offline cache/);
  // A file in place of the directory shows which path is read.
  const file=await save(dir,'tools');
  await assert.rejects(find({'downloads-disabled':true}),error=>error.cause?.path?.startsWith(file)===true);
}));
