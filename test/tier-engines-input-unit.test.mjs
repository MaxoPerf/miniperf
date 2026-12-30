// tier: unit
import test from 'node:test';
import assert,{AssertionError} from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {delimiter,dirname,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {classicExecutors} from '../dist/executors/classic.js';
import {functionalExecutors} from '../dist/executors/functional.js';
import {compileApiritifScenario} from '../dist/executors/functional/apiritif-expressions.js';
import {standaloneAssembly} from '../dist/executors/functional/dotnet-load.js';
import {dotnetCase} from '../dist/executors/functional/dotnet-results.js';
import {prepareJunit} from '../dist/executors/functional/junit-source.js';
import {mochaLoad,prepareMochaIterations} from '../dist/executors/functional/mocha-iterations.js';
import {newmanOptions} from '../dist/executors/functional/newman-options.js';
import {pytestArgs} from '../dist/executors/functional/pytest-options.js';
import {robotCommandLine,robotLoad} from '../dist/executors/functional/robot-iterations.js';
import {seleniumScenario} from '../dist/executors/functional/selenium-actions.js';
import {prepareTestng} from '../dist/executors/functional/testng-source.js';
import {wdioConfig} from '../dist/executors/functional/wdio.js';
import {vegetaObservation} from '../dist/executors/import-vegeta.js';
import {loadExecutors} from '../dist/executors/load.js';
import {molotovArgs} from '../dist/executors/load/molotov.js';
import {remoteExecutors} from '../dist/executors/remote.js';

const url='http://shop.test/cart';
// One limit for the whole file. Tsung is downloaded in it, also when its source is slow.
const signal=AbortSignal.timeout(300000);

async function save(dir,name,text='') {
  const path=join(dir,name);
  await mkdir(dirname(path),{recursive:true});
  await writeFile(path,text);
  return path;
}
/** Prepares a workload without starting its tool. */
async function prepare(module,dir,scenario,load={}) {
  const ctx={signal,emit:async()=>{},reportFailure(){}};
  const task=await module.create({scenarioId:'s',scenario,projectDir:dir,artifactsDir:join(dir,'out'),...load},ctx);
  await task.prepare(ctx);
  return task;
}
async function output(dir,name) {
  const file=(await readdir(dir,{recursive:true})).find(file=>file.endsWith(name));
  assert.ok(file,name+' is written');
  return readFile(join(dir,file),'utf8');
}
const {ab,siege,tsung,grinder}=classicExecutors;
async function grinderHome(dir) {
  await save(dir,'lib/grinder.jar');
  await save(dir,'shop.py');
  return {home:dir,'java-path':join(dir,'java')};
}
const junit=(dir,script,load={})=>prepareJunit(dir,script,dir,'/jdk/bin/java',{consoleJar:'console.jar'},{},load,signal);
const testng=(dir,script,load={})=>prepareTestng(dir,script,dir,'/jdk/bin/java',
  {testClass:'shop.CartTest',testngClasspath:'testng.jar'},{},load,signal,true);
const assembly=(dir,...libraries)=>save(dir,'Shop.deps.json',JSON.stringify({libraries:Object.fromEntries(libraries.map(id=>[id+'/1.0.0',{}]))}));
const receipt=callback=>({workerId:'worker_1',workerAdmittedAtMs:1000,iteration:1,timestampMs:2000,
  callback:{name:'adds',classname:'shop.Cart',result:'Failed',duration:0.25,...callback}});

// Each row checks what the tool gets to run or what its record becomes, and one input that is refused.
const rows={
  ab:{
    value:async dir=>(await prepare(ab,dir,{requests:[{url,headers:{'X-Shop':'main'}}]},{concurrency:3,iterations:4})).args.filter(arg=>!arg.includes(dir)),
    equal:['-c','3','-n','12','-g','-k','-H','X-Shop: main',url],
    refuse:dir=>prepare(ab,dir,{requests:[{url,method:'POST'}]}),reason:/GET/,
  },
  siege:{
    value:async dir=>[(await prepare(siege,dir,{requests:[url,url+'/2']},{concurrency:3,iterations:4})).args.slice(0,4),await output(dir,'urls.txt')],
    equal:[['--concurrent','3','--reps','4'],url+'\n'+url+'/2\n'],
    refuse:dir=>prepare(siege,dir,{requests:[url]}),reason:/iterations or a positive hold-for/,
  },
  tsung:{
    async value(dir) {
      await prepare(tsung,dir,{requests:[{url,method:'POST',body:'a=1'}]},{concurrency:4,'hold-for':'8s'});
      const xml=await output(dir,'generated.xml');
      return [/<arrivalphase .*?<\/arrivalphase>/.exec(xml)[0],/<http url="\S+" method="\w+"/.exec(xml)[0],await output(dir,'body-0.txt')];
    },
    equal:['<arrivalphase phase="1" duration="8" unit="second"><users interarrival="0.25" unit="second"/></arrivalphase>','<http url="/cart" method="POST"','a=1'],
    refuse:dir=>prepare(tsung,dir,{requests:[url,'http://other.test/']},{'hold-for':'8s'}),reason:/single origin/,
  },
  grinder:{
    async value(dir) {
      await prepare(grinder,dir,{script:'shop.py'},{moduleSettings:await grinderHome(dir),concurrency:3,iterations:4,processes:2});
      return (await output(dir,'grinder.properties')).match(/^grinder\.(?:processes|threads|runs)=.*$/gm);
    },
    equal:['grinder.processes=2','grinder.threads=3','grinder.runs=4'],
    refuse:async dir=>prepare(grinder,dir,{script:'shop.py'},{moduleSettings:await grinderHome(dir),iterations:1.5}),reason:/iterations must be a positive integer/,
  },
  vegeta:{
    value:()=>[200,503].map(code=>{
      const row={attack:'',seq:0,code,timestamp:'2026-01-01T00:00:00Z',latency:12e6,bytes_out:0,bytes_in:2,error:'',body:null,method:'GET',url};
      const {label,elapsedMs,outcome,responseCode}=vegetaObservation(row,'s',undefined,new Map([[url,'cart']]));
      return [label,elapsedMs,outcome,responseCode];
    }),
    equal:[['cart',12,'passed','200'],['cart',12,'failed_error_code','503']],
    refuse:dir=>prepare(classicExecutors.vegeta,dir,{requests:[url]},{throughput:0.5,'hold-for':'1s'}),reason:/positive integer throughput/,
  },
  external:{
    value:async dir=>(await prepare(classicExecutors.external,dir,{},{cmdline:`curl -H "X-Shop: main" '${url}?q=a b' c\\ d`})).args,
    equal:['curl','-H','X-Shop: main',url+'?q=a b','c d'],
    refuse:dir=>prepare(classicExecutors.external,dir,{},{cmdline:`curl ${url}; rm cart`}),reason:/Shell syntax is not supported/,
  },
  k6:{
    async value(dir) {
      await prepare(loadExecutors.k6,dir,{requests:[{url,method:'POST',body:'a=1',headers:{'X-Shop':'main'}}]},{concurrency:3,iterations:4,'load-source':'yaml'});
      const source=(await output(dir,'generated.js')).replace(/^import .*$/gm,'').replace('export const options','const options').replace('export default','return [options,');
      const sent=[],http={request(method,address,body,{headers}) {sent.push([method,address,body,headers['X-Shop']]);return {};}};
      const [options,main]=Function('http',source+']')(http);
      main();
      return [options,sent];
    },
    equal:[{vus:3,iterations:12},[['POST',url,'a=1','main']]],
    refuse:dir=>prepare(loadExecutors.k6,dir,{requests:[url]},{iterations:1.5}),reason:/iterations/,
  },
  molotov:{
    value:()=>molotovArgs({concurrency:3,processes:2,iterations:4,'ramp-up':'1500ms'},{'think-time':'250ms'}),
    equal:['--workers','3','--processes','2','--max-runs','4','--ramp-up','2','--delay','0.25','--use-extension=miniperf_molotov_hook'],
    refuse:()=>molotovArgs({concurrency:3},{}),reason:/requires iterations or hold-for/,
  },
  pytest:{
    value:()=>pytestArgs(6,'-m "smoke and not slow"',4),
    equal:['-n','4','--dist=loadscope','-m','smoke and not slow'],
    refuse:()=>pytestArgs(1,'--junitxml=other.xml'),reason:/supports -k and -m/,
  },
  apiritif:{
    value:()=>compileApiritifScenario({headers:{'X-Shop':'main'},requests:[{url,method:'post',body:'a=1'}]}).script.match(/apiritif\.http\.request\(.*/g),
    equal:[`apiritif.http.request("POST", "${url}", session=vu_session(), headers={"X-Shop": "main"}, data="a=1").assert_ok()`],
    refuse:()=>compileApiritifScenario({requests:[{url,timeout:'1s'}]}),reason:/Unsupported generated request option/,
  },
  robot:{
    value:()=>[robotLoad({iterations:'3'}),robotLoad({'hold-for':'2s'}),{...robotCommandLine('--include smoke --variable=SHOP:main')}],
    equal:[{iterations:3,holdSeconds:0},{iterations:0,holdSeconds:2},{include:'smoke',variable:'SHOP:main'}],
    refuse:()=>robotLoad({iterations:-1}),reason:/non-negative integer/,
  },
  selenium:{
    value:()=>{
      const {browser,timeout,transactions}=seleniumScenario({browser:'Firefox',timeout:'5s',requests:[{label:'open',url},{label:'buy',actions:['clickByID(pay)']}]});
      return {browser,timeout,transactions};
    },
    equal:{browser:'firefox',timeout:5,transactions:[{label:'open',actions:[{kind:'go',value:url}]},
      {label:'buy',actions:[{kind:'click',locators:[{by:'id',selector:'pay'}]}]}]},
    refuse:()=>seleniumScenario({browser:'opera',requests:[url]}),reason:/Chrome, Firefox and Safari/,
  },
  mocha:{
    async value(dir) {
      await save(dir,'b.js');await save(dir,'a.js');await save(dir,'notes.txt');
      await prepareMochaIterations(dir,dir,dir,mochaLoad({iterations:3},{},{}),{scenarioId:'s',executor:'mocha'});
      const plan=JSON.parse(await output(dir,'mocha-iterations.json'));
      return {...plan,files:plan.files.map(file=>file.slice(dir.length+1))};
    },
    equal:{files:['a.js','b.js'],iterations:3,holdMs:0},
    refuse:()=>mochaLoad({iterations:3},{'additional-args':'--bail'},{}),reason:/Unsupported Mocha arguments/,
  },
  newman:{
    value:async dir=>[(await newmanOptions({timeout:'2s',environment:{shop:'main'}},4,dir,dir)).filter(arg=>!arg.startsWith(dir)),
      JSON.parse(await output(dir,'environment.json')).values.map(({key,value})=>[key,value])],
    equal:[['--iteration-count','4','--timeout-request','2000','--environment'],[['shop','main']]],
    refuse:dir=>newmanOptions({environment:[{key:'shop'}]},1,dir,dir),reason:/Invalid Newman environment/,
  },
  junit:{
    async value(dir) {
      await save(dir,'console.jar');
      return (await junit(dir,await save(dir,'shop.jar'))).args.map(arg=>arg.replaceAll(dir,'.'));
    },
    equal:['-jar','./console.jar','execute','--class-path','./shop.jar','--scan-class-path=./shop.jar','--disable-banner','--fail-if-no-tests','--reports-dir=./junit/0'],
    async refuse(dir) {await save(dir,'console.jar');return junit(dir,await save(dir,'shop.txt'));},reason:/requires Java sources, compiled classes or a JAR/,
  },
  testng:{
    value:async dir=>(await testng(dir,await save(dir,'shop.jar'))).args.map(arg=>arg.replaceAll(dir,'.')),
    equal:['-cp','testng.jar'+delimiter+'./shop.jar','org.testng.TestNG','-d','./testng','-testclass','shop.CartTest'],
    refuse:async dir=>testng(dir,await save(dir,'shop.jar'),{iterations:-1}),reason:/Invalid TestNG iteration count/,
  },
  // The two frameworks report a failed assertion differently.
  nunit:{
    async value(dir) {
      await assembly(dir,'NUnit');
      return [await standaloneAssembly('nunit',join(dir,'Shop.dll')),await standaloneAssembly('xunit',join(dir,'Shop.dll')),
        ...[null,'Error'].map(label=>dotnetCase(receipt({label}),'nunit').failureKind)];
    },
    equal:[true,false,'assertion','unknown'],
    async refuse(dir) {await save(dir,'Shop.deps.json','{}');return standaloneAssembly('nunit',join(dir,'Shop.dll'));},reason:/Invalid \.NET dependency manifest/,
  },
  xunit:{
    async value(dir) {
      await assembly(dir,'xunit');
      const alone=await standaloneAssembly('xunit',join(dir,'Shop.dll'));
      await assembly(dir,'xunit','Microsoft.NET.Test.Sdk');
      return [alone,await standaloneAssembly('xunit',join(dir,'Shop.dll')),
        ...['Xunit.Sdk.EqualException','System.Exception'].map(exception=>dotnetCase(receipt({exception}),'xunit').failureKind)];
    },
    equal:[true,false,'assertion','unknown'],
    refuse:()=>dotnetCase(receipt({result:'Lost'}),'xunit'),reason:/Invalid \.NET native case/,
  },
  wdio:{
    async value(dir) {
      const file=await wdioConfig(await save(dir,'wdio.conf.mjs','export const config={framework:"mocha",maxInstances:2};'),dir);
      const {config}=await import(pathToFileURL(file));
      const reported=[],listen=({name})=>reported.push(name);
      process.on('junit:addProperty',listen);
      try {
        for(const error of [new AssertionError({message:'no cart'}),new TypeError('no cart')]) {
          const cart={};
          config.beforeTest[0](cart,{test:cart});
          config.afterTest[0](cart,{},{passed:false,error});
        }
      } finally {process.off('junit:addProperty',listen);}
      return [config.maxInstances,config.rootDir===dir,reported];
    },
    equal:[2,true,['miniperf.case-attempt','miniperf.assertion-attempt','miniperf.case-attempt']],
    refuse:dir=>prepare(functionalExecutors.wdio,dir,{script:'wdio.conf.mjs'},{iterations:2}),reason:/wdio unsupported execution setting iterations/,
  },
};

// feature: executors/ab executors/siege executors/tsung executors/grinder executors/vegeta executors/k6 executors/molotov executors/pytest executors/apiritif executors/robot executors/selenium executors/mocha executors/newman executors/junit executors/testng executors/nunit executors/xunit executors/wdio executors/external workloadKeys/hold-for workloadKeys/ramp-up workloadKeys/consoleJar workloadKeys/testClass workloadKeys/testngClasspath workloadKeys/requests
for(const [name,{value,equal,refuse,reason}] of Object.entries(rows)) test(name+' turns its workload into native input and refuses a wrong one',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'engine-input-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  assert.deepEqual(await value(dir),equal);
  const other=join(dir,'refused');
  await mkdir(other);
  await assert.rejects(async()=>refuse(other),reason);
});

const remote={
  'remote-jmeter':{script:'shop.jmx',command:/^setsid jmeter -n -t '\S+\/shop\.jmx' -l '\S+\/kpi\.jtl' /m,refuse:{load:{iterations:2}},reason:/does not yet support execution iterations/},
  'remote-pytest':{script:'shop.py',scenario:{'additional-args':'-k cart'},command:/^setsid python -m pytest -p miniperf_cases '-k' 'cart' '\S+\/shop\.py' --junitxml='\S+\/report\.xml' /m,
    refuse:{scenario:{'additional-args':'--lf'}},reason:/supports -k and -m/},
  'remote-selenium':{script:'shop.py',scenario:{runner:'pytest'},command:/^setsid python -m pytest -p miniperf_cases '\S+\/shop\.py' --junitxml='\S+\/report\.xml' /m,
    refuse:{scenario:{runner:'nose'}},reason:/only supports explicit pytest runner/},
  'remote-junit':{script:'shop.jar',scenario:{'console-jar':'console.jar'},command:/^setsid java -jar '\S+\/console\.jar' execute --class-path '\S+\/shop\.jar' --scan-class-path /m,
    refuse:{scenario:{'console-jar':undefined}},reason:/requires a test JAR and console-jar/},
  'remote-playwright':{script:'shop.spec.js',scenario:{browser:'chrome',test:'cart'},
    command:/^setsid env PLAYWRIGHT_JSON_OUTPUT_NAME='\S+\/report\.json' npx --no-install playwright test '\S+\/shop\\\.spec\\\.js\$\/' --reporter='\S+\/miniperf_cases\.cjs,json' .*'--project=chrome' '--grep=cart' /m,
    refuse:{load:{throughput:5}},reason:/does not yet support execution throughput/},
};
// feature: executors/remote-jmeter executors/remote-pytest executors/remote-selenium executors/remote-junit executors/remote-playwright workloadKeys/additional-args workloadKeys/console-jar
for(const [id,{script,scenario,command,refuse,reason}] of Object.entries(remote)) test(id+' uploads its files with the native worker command and refuses a wrong workload',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'engine-remote-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await save(dir,script,'authored suite');
  await save(dir,'console.jar','console');
  const uploads=new Map();
  t.mock.method(globalThis,'fetch',async(address,{body})=>{
    const {pathname,searchParams}=new URL(address);
    if(pathname==='/upload')uploads.set(searchParams.get('path').split('/').at(-1),await body.get('file').text());
    return Response.json(pathname==='/info'?{os:'linux',rootPath:'/work'}:{pid:7,output:''});
  });
  const create=(load,extra)=>prepare(remoteExecutors[id],dir,{script,...scenario,...extra},{moduleSettings:{'bridge-url':'http://127.0.0.1:1'},...load});
  const task=await create();
  t.after(()=>task.postProcess());
  assert.equal(uploads.get(script),'authored suite');
  assert.match(uploads.get('run.sh'),command);
  await assert.rejects(create(refuse.load,refuse.scenario),reason);
});
