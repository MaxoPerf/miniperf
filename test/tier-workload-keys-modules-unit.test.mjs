// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parseArguments} from '../dist/arguments.js';
import {compileConfig} from '../dist/config.js';
import {rampDuration} from '../dist/consolidator-filter.js';
import {functionalExecutors} from '../dist/executors/functional.js';
import {remoteExecutors} from '../dist/executors/remote.js';
import {lintConfig} from '../dist/lint.js';
import {compilePlan} from '../dist/plan.js';
import {resolveLoadPython} from '../dist/prerequisites/load-python.js';
import {runCli} from '../dist/run-cli.js';
import {createRunOutput} from '../dist/run-output.js';
import {createBuiltinService} from '../dist/services.js';
import {createMaxoPerfCloudProvisioner,createMaxoPerfReporter,hostedSettings} from '../dist/services/maxoperf-provider.js';
import {cloudOptions} from '../dist/workload-keys.js';
import {harPath} from '../dist/services/proxy-recorder.js';
import {runSession} from '../dist/session.js';

// The fixture plugin is unsigned. Each test file runs in its own process.
process.env.MINIPERF_ALLOW_UNSIGNED_PLUGINS='1';
for(const name of Object.keys(process.env))if(/^(MAXOPERF_|BRIDGE_URL|REMOTE_OS|SE_CHROMEDRIVER)/.test(name))delete process.env[name];

const url='http://shop.test/cart',token='mpak_unit',account='acn-0000000001';
const context={signal:new AbortController().signal,emit:async()=>{},reportFailure(){}};
async function folder(t) {
  const dir=await mkdtemp(join(tmpdir(),'module-keys-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}
/** Each row reads one key. The same input under a name that MiniPerf does not know must not have the effect. */
async function rows(t,table) {
  for(const [key,read,expected] of table)await t.test(key,async()=>{
    assert.deepEqual(await read(key),expected);
    const unknown=await Promise.resolve().then(()=>read(key+'-x')).catch(error=>error);
    assert.notDeepEqual(unknown,expected,key+'-x has the effect of '+key);
  });
}
const message=run=>Promise.resolve().then(run).then(()=>'accepted',error=>error.message);
/** Every request goes to `reply`. Nothing leaves this process. */
function requests(t,reply) {
  const calls=[];
  t.mock.method(globalThis,'fetch',async(address,{method='GET',headers,body}={})=>{
    const {pathname,search,origin}=new URL(address);
    const call={key:method+' '+pathname,origin,search,authorization:new Headers(headers).get('authorization'),body:typeof body==='string'?JSON.parse(body):undefined};
    calls.push(call);
    const answer=reply(call);
    return new Response(typeof answer==='string'?answer:JSON.stringify(answer??{}),{status:answer===undefined?404:200});
  });
  return calls;
}
const run=(dir,config)=>message(()=>runSession(compilePlan(config),config,
  {projectDir:dir,artifactsDir:join(dir,'out'),entrypoint:join(dir,'run.yml'),explicitUserConfig:true,runId:'r',sessionId:'s',runnerId:'r'}));

const script=file=>({script:file});
const command=[{command:7},'command must be a string'],bridge=[{'bridge-url':'http://127.0.0.1:1','bridge-token':7},'bridge-token must be a string'];
const option=name=>[{['only-'+name]:1},`Unsupported ${name} module options: only-${name}`];
// The scenario, a wrong setting of the module, what the module says about it, and settings that it takes.
const executors={
  apiritif:[script('a.py'),...command],
  gatling:[{requests:[url]},{version:'2'},'Supported Gatling versions are 3.9.5 and 3.13.5'],
  jmeter:[script('a.jmx'),...option('jmeter')],
  junit:[script('a.jar'),{consoleJar:'c.jar',...command[0]},command[1],{consoleJar:'c.jar'}],
  k6:[script('a.js'),...option('k6')],
  locust:[script('a.py'),...option('locust')],
  mocha:[script('a.js'),...command],
  molotov:[script('a.py'),...option('molotov')],
  newman:[script('a.json'),...command],
  nunit:[script('a.dll'),...command],
  playwright:[script('a.spec.ts'),...command],
  pytest:[script('a.py'),...command],
  'remote-jmeter':[script('a.jmx'),...bridge],
  'remote-junit':[{...script('a.jar'),'console-jar':'c.jar'},...bridge],
  'remote-playwright':[script('a.spec.ts'),...bridge],
  'remote-pytest':[script('a.py'),...bridge],
  'remote-selenium':[{...script('a.py'),runner:'pytest'},...bridge],
  robot:[script('a.robot'),...command],
  selenium:[{requests:[url]},...command],
  testng:[script('a.jar'),...command],
  vegeta:[{requests:[url]},{format:'http'},'Generated vegeta targets require JSON format'],
  xunit:[script('a.dll'),...command],
};
// Each of these is refused by some module, so a section that reaches a wrong module is noticed.
const wrong={command:7,'bridge-token':7,'simple-output':7,'prepare-only':'yes',assets:7,other:1};
const others=(...names)=>Object.fromEntries([...Object.keys(executors),'cloud','maxoperf','proxy2jmx'].filter(name=>!names.includes(name)).map(name=>[name,wrong]));

// feature: workloadKeys/apiritif workloadKeys/gatling workloadKeys/jmeter workloadKeys/junit workloadKeys/k6 workloadKeys/locust workloadKeys/mocha
// feature: workloadKeys/molotov workloadKeys/newman workloadKeys/nunit workloadKeys/playwright workloadKeys/pytest workloadKeys/remote-jmeter workloadKeys/remote-junit
// feature: workloadKeys/remote-playwright workloadKeys/remote-pytest workloadKeys/remote-selenium workloadKeys/robot workloadKeys/selenium workloadKeys/testng workloadKeys/vegeta workloadKeys/xunit
test('the settings of an executor come from its own section only',async t=>{
  const dir=await folder(t);
  for(const file of ['a.py','a.js','a.jmx'])await writeFile(join(dir,file),'');
  for(const [name,[scenario,bad,refusal,good=bad===bridge[0]?{'bridge-url':bad['bridge-url']}:{}]] of Object.entries(executors))await t.test(name,async()=>{
    const load=name==='vegeta'?{throughput:1,'hold-for':'1s'}:{};
    // Selenium runs generated requests with the runner of Apiritif and takes the settings of both.
    const rest=name==='selenium'?others(name,'apiritif'):others(name);
    const start=(own,...more)=>run(dir,{modules:{...rest,[name]:own},execution:[{executor:name,scenario,...load},...more]});
    assert.equal(await start(bad),refusal);
    // The second entry stops the run once the first one has been accepted, before a tool starts.
    assert.equal(await start(good,{executor:'nowhere',scenario:{}}),'No executor registered for "nowhere"');
  });
});

// feature: workloadKeys/cloud workloadKeys/maxoperf workloadKeys/proxy2jmx workloadKeys/shellexec
test('the settings of a provider, the recorder and shell commands come from their own section only',async t=>{
  const dir=await folder(t);
  const execution=[{executor:'k6',scenario:{requests:[url]}}];
  for(const [name,config,bad,refusal,accepted] of [
    // `cloud` also reads the account and project settings that it shares with `maxoperf`.
    ['cloud',{provisioning:'cloud',execution},{'prepare-only':'yes'},'modules.cloud.prepare-only must be a boolean',/cloud has no anonymous access/],
    ['maxoperf',{provisioning:'maxoperf',execution},{assets:7},'Hosted assets must be a list of project-relative paths',/Hosted API origin, API key and account ID are required/],
    // A run creates its services first, then the wrong setting of the executor stops it.
    ['proxy2jmx',{services:['proxy2jmx'],execution:[{executor:'pytest',scenario:script('a.py')}]},{'simple-output':7},'Recorder simple-output must be a path',/^command must be a string$/],
    ['shellexec',{services:[{module:'shellexec',prepare:'exit 1'}],execution:[{executor:'pytest',scenario:script('a.py')}]},{'default-cwd':7},'default-cwd must be a path',/^command must be a string$/],
  ])await t.test(name,async()=>{
    const rest=name==='cloud'?others(name,'maxoperf'):others(name);
    assert.equal(await run(dir,{...config,modules:{...rest,[name]:bad}}),refusal);
    assert.match(await run(dir,{...config,modules:rest}),accepted);
  });
});

// feature: workloadKeys/report-name workloadKeys/generate-failed-transactions workloadKeys/upload-evidence
test('the report settings of MaxoPerf work in either spelling, and an unknown key is refused by name',async()=>{
  const kebab={'report-name':'nightly','generate-failed-transactions':true,'upload-evidence':true};
  const camel={reportName:'nightly',generateFailedTransactions:true,uploadEvidence:true};
  assert.deepEqual(cloudOptions(camel),kebab);
  assert.deepEqual(hostedSettings({maxoperf:camel},[]),hostedSettings({maxoperf:kebab},[]));
  assert.deepEqual(hostedSettings({cloud:camel},['cloud']),hostedSettings({cloud:kebab},['cloud']));
  assert.throws(()=>cloudOptions({reportName:'a','report-name':'b'}),/reportName|report-name/);
  // A reporting entry of the module reads the same names, and the key check reads them after the rename.
  assert.equal(await message(()=>createMaxoPerfReporter({uploadEvidence:true},{},{artifactsDir:tmpdir()})),'Setting upload-evidence needs an API key. Set MAXOPERF_API_KEY.');
  assert.equal(await message(()=>hostedSettings({maxoperf:{reportnme:'x'}},[])),'Setting reportnme is not supported with MaxoPerf. Remove it to continue.');
  assert.equal(await message(()=>hostedSettings({maxoperf:{assets:[],'api-origin':'http://x','project-id':'p',class:'maxoperf','send-interval':1,'dedicated-ips':true,token:'t'}},[])),'accepted');
});

// feature: workloadKeys/prepare workloadKeys/startup workloadKeys/check workloadKeys/shutdown workloadKeys/post-process
// feature: workloadKeys/ignore-failure workloadKeys/default-cwd
test('each stage of shellexec takes its commands, and their options are checked',async t=>{
  const create=(spec,moduleSettings={})=>message(()=>{createBuiltinService('shellexec',{module:'shellexec',...spec},
    {projectDir:tmpdir(),artifactsDir:tmpdir(),explicitUserConfig:true,moduleSettings,output(){},stopReason:()=>({exitCode:0})});});
  assert.equal(await create({startup:['a',{command:'b','ignore-failure':true}]},{'default-cwd':'artifacts-dir'}),'accepted');
  await rows(t,[
    ...['prepare','startup','check','shutdown','post-process'].map(stage=>[stage,key=>create({[key]:' '}),`Invalid ${stage} shell command`]),
    ['ignore-failure',key=>create({prepare:{command:'a',[key]:1}}),'ignore-failure must be boolean'],
    ['default-cwd',key=>create({prepare:'a'},{[key]:7}),'default-cwd must be a path'],
  ]);
});

const executor='external-results-loader',scenario={'data-file':'a.jtl'};
// feature: workloadKeys/execution workloadKeys/scenarios workloadKeys/services workloadKeys/reporting workloadKeys/modules workloadKeys/settings workloadKeys/default-executor workloadKeys/ramp-up-exclude
test('each section of a workload lands in its part of the plan',t=>rows(t,[
  ['execution',key=>compilePlan({[key]:[{executor,scenario}]}).executions.map(item=>item.executor),[executor]],
  ['scenarios',key=>compilePlan({execution:[{executor,scenario:'shop'}],[key]:{shop:scenario}}).executions[0].scenario,scenario],
  ['services',key=>compilePlan({[key]:['shellexec']}).services,[{module:'shellexec'}]],
  ['reporting',key=>compilePlan({[key]:['final-stats']}).reporting,[{module:'final-stats'}]],
  ['modules',key=>compilePlan({[key]:{local:{capacity:2}}}).capacity,2],
  ['settings',key=>compilePlan({[key]:{'default-executor':'k6'},execution:[{scenario}]}).executions[0].executor,'k6'],
  ['default-executor',key=>compilePlan({settings:{[key]:'k6'},execution:[{scenario}]}).executions[0].executor,'k6'],
  ['ramp-up-exclude',key=>rampDuration({settings:{[key]:true},execution:[{'ramp-up':'2s'},{'ramp-up':'5s'}]}),5000],
]));

const typo={execution:[{executor,scenario}],executon:[]};
const lint=config=>{const {problems,exitCode}=lintConfig({...typo,...config});return [problems.map(item=>item.identifier),exitCode];};
// feature: workloadKeys/cli workloadKeys/linter workloadKeys/lint-and-exit workloadKeys/ignored-warnings workloadKeys/install-id
test('the linter follows its own settings and knows every top-level key',async t=>{
  await rows(t,[
    ['cli',key=>lint({[key]:{linter:{'lint-and-exit':true}}}).at(-1),1],
    ['linter',key=>lint({cli:{[key]:{'lint-and-exit':true}}}).at(-1),1],
    ['lint-and-exit',key=>lint({cli:{linter:{[key]:true}}}),[['possible-typo'],1]],
    ['ignored-warnings',key=>lint({cli:{linter:{[key]:['possible-typo']}}}),[[],null]],
    ['install-id',key=>lint({executon:undefined,[key]:'laptop'})[0].length,1],
  ]);
  assert.match(lintConfig({'instal-id':'laptop'}).problems[0].message,/Did you mean 'install-id'\?/);
});

// feature: workloadKeys/cli-aliases workloadKeys/included-configs workloadKeys/artifacts-dir
test('aliases, included files and the output folder apply when a file is loaded',async t=>{
  const dir=await folder(t),cwd=process.cwd();
  process.chdir(dir);
  t.after(()=>process.chdir(cwd));
  await writeFile('more.json',JSON.stringify({settings:{aggregator:'other'}}));
  const load=async(config,aliases=[])=>{
    await writeFile('run.json',JSON.stringify(config));
    return (await compileConfig(['run.json'],{aliases,env:{}})).config.settings.aggregator;
  };
  await rows(t,[
    ['cli-aliases',key=>load({settings:{aggregator:'usual'},[key]:{strict:{settings:{aggregator:'strict'}}}},['strict']),'strict'],
    ['included-configs',key=>load({settings:{aggregator:'usual'},[key]:['more.json']}),'other'],
    ['artifacts-dir',async key=>{
      await rm('chosen',{recursive:true,force:true});
      await writeFile('run.json',JSON.stringify({settings:{[key]:'chosen'},cli:{linter:{'lint-and-exit':true}},execution:[{executor,scenario}]}));
      return [await runCli(parseArguments(['-n','-q','-l','run.log','run.json']),'0.0.0'),existsSync('chosen/effective.json')];
    },[0,true]],
  ]);
  await assert.rejects(load({'included-configs':'more.json'}),/included-configs must be a list of paths/);
});

// feature: workloadKeys/check-interval workloadKeys/plugin-timeout workloadKeys/bridge-url
test('a run waits, gives up and finds its bridge by its settings',async t=>{
  const dir=await folder(t),plugin=join(dir,'node_modules','wait-fixture');
  await mkdir(plugin,{recursive:true});
  await writeFile(join(plugin,'package.json'),JSON.stringify({name:'wait-fixture',version:'1.0.0',type:'module',exports:'./index.js'}));
  await writeFile(join(plugin,'index.js'),`export default {manifest:{id:'wait',packageVersion:'1.0.0',sdkVersion:'^0.1.0',configSchema:{},hooks:[],sampleKinds:[],controls:[],capabilities:[]},
    contributions:{executors:{once:{create(){let checks=0;return {check:()=>++checks>1};}}},services:{hang:{create:()=>({check:()=>new Promise(()=>{})})}}}};`);
  const wait=(settings,more)=>run(dir,{settings:{plugins:['wait-fixture'],...settings},execution:[{executor:'wait:once',scenario:{}}],...more});
  const delays=[],timer=globalThis.setTimeout;
  t.mock.method(globalThis,'setTimeout',(work,ms,...args)=>{delays.push(ms);return timer(work,ms,...args);});
  const calls=requests(t,()=>undefined);
  await rows(t,[
    ['check-interval',async key=>{delays.length=0;return [await wait({[key]:'37ms'}),delays.includes(37)];},['accepted',true]],
    ['plugin-timeout',key=>wait({[key]:0}),'settings.plugin-timeout must be a positive duration of at most 24 days'],
    ['bridge-url',async key=>{
      calls.length=0;
      await run(dir,{settings:{[key]:'http://127.0.0.1:4444'},execution:[{executor:'remote-pytest',scenario:script('a.py')}]});
      return calls.map(call=>call.origin+call.key);
    },['http://127.0.0.1:4444GET /info']],
  ]);
  assert.match(await wait({'plugin-timeout':'40ms','check-interval':'1ms'},{services:['wait:hang'],execution:[{executor:'wait:once',scenario:{},delay:'20s'}]}),/wait:hang.*40/);
});

// feature: workloadKeys/captureErrorBodies
test('captureErrorBodies decides whether failed exchanges are kept',async t=>{
  const dir=await folder(t);
  const evidence={scenario_id:'shop',scenario_ref:'shop',executor:'k6',label_id:'pay',sample_label:'pay',timestamp:1,duration_ms:2,response_code:'503',response_message:'busy',
    error_key:'503 busy',capture_source:'k6-generated-http',request:{method:'GET',url,body:'a'},response:{status:503,body:'b'}};
  const kept=async settings=>{
    const output=await createRunOutput(await mkdtemp(join(dir,'out-')),settings);
    await output.accept({kind:'failed-exchange',timestamp:1,evidence});
    await output.finish();
    return output.evidence.items().some(item=>item.label_id==='pay');
  };
  await rows(t,[['captureErrorBodies',key=>kept({[key]:false}),false]]);
  assert.equal(await kept({captureErrorBodies:true}),true);
  await assert.rejects(kept({captureErrorBodies:'no'}),/settings\.captureErrorBodies must be a YAML boolean/);
});

// feature: workloadKeys/bridge-url workloadKeys/bridge-token workloadKeys/orphan-timeout workloadKeys/remote-os
test('bridge settings choose the worker and how long it waits',async t=>{
  const dir=await folder(t),calls=requests(t,()=>undefined);
  const connect=async settings=>{
    calls.length=0;
    const task=remoteExecutors['remote-pytest'].create({scenarioId:'s',projectDir:dir,scenario:script('a.py'),moduleSettings:{'bridge-url':'https://worker.test',...settings}},context);
    await assert.rejects(task.prepare(context),/404/);
    return calls[0];
  };
  await rows(t,[
    ['bridge-url',async key=>(await connect({'bridge-url':'https://first.test',[key]:'https://second.test'})).origin,'https://second.test'],
    ['bridge-token',async key=>(await connect({[key]:'secret'})).authorization,'Bearer secret'],
    ['orphan-timeout',key=>message(()=>connect({[key]:'1500ms'})),'orphan-timeout requires a whole number of seconds, at least 1'],
    ['remote-os',key=>message(()=>connect({[key]:'windows'})),'Remote native executors require a Linux worker'],
  ]);
});

/** What the generated Python file of a Selenium journey tells the driver. */
async function journey(moduleSettings,browser='chrome') {
  const before=new Set(await readdir(tmpdir()));
  const task=await functionalExecutors.selenium.create({scenario:{browser,requests:[url]},moduleSettings},context);
  try {
    await task.prepare(context);
    for(const name of await readdir(tmpdir())) {
      if(before.has(name)||!name.startsWith('miniperf-functional-'))continue;
      const source=await readFile(join(tmpdir(),name,'test_generated.py'),'utf8').catch(()=>'');
      return JSON.parse(JSON.parse(/json\.loads\(("(?:[^"\\]|\\.)*")\)/.exec(source)[1]));
    }
  } finally {await task.postProcess(context);}
}
// feature: workloadKeys/chromeBinary workloadKeys/driverPath workloadKeys/firefoxBinary workloadKeys/geckodriverPath workloadKeys/noSandbox
// feature: workloadKeys/generate-flow-markers workloadKeys/remoteUrl workloadKeys/remoteCapabilities workloadKeys/provider
test('Selenium settings end in the generated journey',async t=>{
  const temporary=process.env.TMPDIR;
  process.env.TMPDIR=await folder(t);
  t.after(()=>{if(temporary===undefined)delete process.env.TMPDIR;else process.env.TMPDIR=temporary;});
  process.env.MODULE_KEYS_GRID='https://grid.test';
  const calls=requests(t,()=>({value:{sessionId:'grid-1'}}));
  await rows(t,[
    ['chromeBinary',async key=>(await journey({[key]:'/opt/chrome'})).chromeBinary,'/opt/chrome'],
    ['firefoxBinary',async key=>(await journey({[key]:'/opt/firefox'},'firefox')).firefoxBinary,'/opt/firefox'],
    // Each browser gets the driver of its own setting.
    ['driverPath',async key=>(await journey({[key]:'/opt/chromedriver',geckodriverPath:'/opt/gecko'})).driverPath,'/opt/chromedriver'],
    ['geckodriverPath',async key=>(await journey({[key]:'/opt/gecko',driverPath:'/opt/chromedriver'},'firefox')).driverPath,'/opt/gecko'],
    ['noSandbox',async key=>(await journey({[key]:true})).noSandbox,true],
    ['generate-flow-markers',async key=>(await journey({[key]:true})).markers,true],
    ['remoteUrl',async key=>(await journey({[key]:'https://remote.test/wd/hub'})).remoteUrl,'https://remote.test/wd/hub'],
    ['remoteCapabilities',async key=>(await journey({[key]:{browserVersion:'131'}})).capabilities,{browserVersion:'131'}],
    ['provider',async key=>(await journey({[key]:'appium',credentialsRef:'env:MODULE_KEYS_GRID'})).remoteUrl,'https://grid.test'],
  ]);
  // The driver opens the only session on an Appium server, so preparing the journey must not open another.
  assert.deepEqual(calls.map(call=>call.key),[]);
  for(const [settings,reason] of [[{chromeBinary:7},/Invalid chromeBinary/],[{noSandbox:'yes'},/Invalid noSandbox/],[{'generate-flow-markers':'yes'},/generate-flow-markers must be a boolean/],
    [{remoteUrl:'remote.test'},/Invalid remoteUrl/],[{provider:'nowhere'},/No session provider nowhere/]])
    await assert.rejects(journey(settings),reason);
});

// feature: workloadKeys/auto-install workloadKeys/python-path
test('a missing Python engine is installed on every system unless refused, with the chosen Python',t=>{
  // Without PATH there is no engine and no Python, so nothing starts.
  const resolve=(name,settings)=>message(()=>resolveLoadPython(name,settings,{},tmpdir()));
  return rows(t,[
    // Both engines install by default, so the key shows its effect by refusing the install.
    ['auto-install',key=>resolve('molotov',{[key]:false,version:'0.0'}),'molotov executable is required'],
    ['auto-install',key=>resolve('locust',{[key]:false,version:'0.0'}),'locust executable is required'],
    ['python-path',key=>resolve('locust',{[key]:' ','downloads-disabled':true}),'python-path must be a non-empty string'],
  ]);
});

// feature: workloadKeys/locations-weighted
test('locations-weighted: false reads the location values as engine counts',async t=>{
  const dir=await folder(t);
  const calls=requests(t,({key})=>({
    'GET /v1/projects':{projects:[{id:'prj-0000000001',name:'Shop',workspaceId:'ws-1'}]},'GET /v1/tests':{tests:[]},
    'GET /v1/execution-locations':{managed:{providers:[{id:'aws',regions:[{id:'us-east-1'},{id:'eu-west-1'}]}]}},
  }[key]));
  const placed=async settings=>{
    calls.length=0;
    const config={...settings,locations:{'us-east-1':3,'eu-west-1':1},execution:[{executor:'jmeter',scenario:{requests:[url]}}]};
    const cloud=createMaxoPerfCloudProvisioner({token,account},{workload:{plan:compilePlan(config),config,projectDir:dir},source:'cloud',hasLocalExecutions:true,onRemoteResults(){}});
    // The new test is refused here, after its body is complete.
    await assert.rejects(cloud.prepare(context),/404/);
    const {locationPlan,loadProfile}=calls.at(-1).body;
    return [locationPlan.rows.map(row=>[row.runnerCount,row.weight]),loadProfile.agentCount];
  };
  await rows(t,[['locations-weighted',key=>placed({[key]:false}),[[[3,3],[1,1]],4]]]);
  assert.deepEqual(await placed({'locations-weighted':true}),[[[1,3],[1,1]],2]);
});

const site=(id,name)=>({id:'pdc-000000000'+id,name,gateway:true,direct:true});
// feature: workloadKeys/recorder workloadKeys/private-datacenter workloadKeys/exposure workloadKeys/start-timeout workloadKeys/reveal workloadKeys/simple-output workloadKeys/smart-output
test('recorder settings choose the recorder, its site and the saved plans',async t=>{
  const saved='prc-0000000005',created='prc-0000000009',limits=[],timeout=AbortSignal.timeout;
  let status;
  t.mock.method(AbortSignal,'timeout',ms=>{limits.push(ms);return timeout.call(AbortSignal,ms);});
  // A previous run left the recorder up, so `prepare` stops it.
  const calls=requests(t,({key})=>{
    if(key.endsWith('/stop'))status='stopped';
    return {
      'GET /v1/proxy-recorders':{items:[{id:saved,name:'nightly',status}]},
      'GET /v1/proxy-recorders/capabilities':{pdcs:[site(1,'Lab'),site(2,'Yard')]},
    }[key]??{id:/prc-\w{10}/.exec(key)?.[0]??created,status};
  });
  const record=async settings=>{
    calls.length=limits.length=0;status='ready';
    const dir=await folder(t);
    const recorder=createBuiltinService('proxy2jmx',{module:'proxy2jmx'},{projectDir:dir,artifactsDir:dir,
      moduleSettings:{token,account,'private-datacenter':'Lab',...settings},recorder:{label:'shop'},output(){},stopReason:()=>({exitCode:0})});
    await recorder.prepare(context);
    const find=end=>calls.find(call=>call.key.endsWith(end));
    return {made:find('POST /v1/proxy-recorders')?.body,stopped:find('/stop').key,limits:[...limits]};
  };
  await rows(t,[
    ['recorder',async key=>{const {made,stopped}=await record({[key]:'nightly'});return [made,stopped];},[undefined,'POST /v1/proxy-recorders/'+saved+'/stop']],
    ['private-datacenter',async key=>(await record({[key]:'Yard'})).made.privateDatacenterId,site(2).id],
    ['exposure',async key=>(await record({[key]:'direct'})).made.exposure,'direct'],
    ['start-timeout',async key=>(await record({[key]:'7s'})).limits.includes(7000),true],
    ['reveal',key=>harPath('trc-0000000001',{[key]:true}),'/v1/traffic-recordings/trc-0000000001/har?reveal=true'],
    ['simple-output',key=>message(()=>record({[key]:7})),'Recorder simple-output must be a path'],
    ['smart-output',key=>message(()=>record({[key]:7})),'Recorder smart-output must be a path'],
  ]);
});
