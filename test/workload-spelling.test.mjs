// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {compileConfig} from '../dist/config.js';
import {loadProject} from '../dist/journey/bundle.js';
import {validateLiveControlConfig,validateCohortControlConfig,validate} from '../dist/schemas/index.js';

const scenario={requests:['https://example.test/']};
const config=value=>compileConfig(['case.yaml'],{readSource:async()=>({path:'case.yaml',content:JSON.stringify(value)})});

test('load wrappers normalize only settings and leave names, headers and plugin data alone',async()=>{
  const data={holdFor:'x','hold-for':'y'};
  const source={execution:[{scenario:'holdFor',executor:'k6',holdFor:'4s',rampUp:'1s',liveControl:{maxVus:4},env:data}],
    scenarios:{holdFor:{...scenario,defaultAddress:'https://example.test',headers:data}},modules:{custom:data}};
  const {config:result}=await config(source);
  assert.deepEqual(result.execution[0],{scenario:'holdFor',executor:'k6','hold-for':'4s','ramp-up':'1s','live-control':{'max-vus':4},env:data});
  assert.deepEqual(result.scenarios.holdFor,{...scenario,'default-address':'https://example.test',headers:data});
  assert.deepEqual(result.modules.custom,data);
  await assert.rejects(config({execution:[{holdFor:'1s','hold-for':'1s'}]}),/hold-for.*holdFor/);
  await assert.rejects(config({execution:[{liveControl:{maxVus:5,'max-vus':5}}]}),/max-vus.*maxVus/);
});

test('live and cohort validators preserve limits through both spellings',()=>{
  const live={scenario,executor:'k6',concurrency:2,holdFor:'30s',liveControl:{maxVus:4}};
  const cohort={scenario,executor:'k6',iterations:3,cohortControl:{maxVus:2}};
  assert.deepEqual(validateLiveControlConfig(live,'linux'),[]);
  assert.deepEqual(validateCohortControlConfig(cohort),[]);
  assert.ok(validateLiveControlConfig({...live,concurrency:5},'linux').length);
  assert.ok(validateCohortControlConfig({...cohort,holdFor:'10s'}).length);
  for(const [id,value] of [['live-control-config',live],['cohort-control-config',cohort]]){
    assert.deepEqual(validate(id,'1.1.0',value),[]);
    assert.ok(validate(id,'1.0.0',value).length);
  }
  assert.ok(validate('live-control-config','1.1.0',{...live,'hold-for':'30s'}).length);
});

test('portable k6 admission accepts both styles without relaxing reviewed fields',()=>{
  const run=(execution,settings)=>loadProject(Buffer.from(JSON.stringify({
    execution:[{scenario:'books',executor:'k6',concurrency:2,iterations:3,...execution}],
    scenarios:{books:{requests:['/books'],...settings}},
  })),'load.yaml');
  const camel=run({loadSource:'yaml'},{defaultAddress:'https://example.test'});
  assert.deepEqual(camel,run({'load-source':'yaml'},{'default-address':'https://example.test'}));
  assert.throws(()=>run({loadSource:'yaml','load-source':'yaml'},{}),/load-source.*loadSource/);
  assert.throws(()=>run({loadSource:'yaml',liveControl:{}},{}),/Use named/);
});

test('includes and named overrides use native spelling without changing user names',async()=>{
  const files={
    'case.yaml':{includedConfigs:['settings.yaml'],cliAliases:{'fast-run':{execution:[{scenarioId:'cart',scenarioRef:'shop',holdFor:'2s'}]}}},
    'settings.yaml':{settings:{defaultExecutor:'jmeter'}},
  };
  const result=await compileConfig(['case.yaml'],{aliases:['fast-run'],readSource:async path=>({path,content:JSON.stringify(files[path])})});
  assert.deepEqual(result.config.execution,[{'scenario-id':'cart','scenario-ref':'shop','hold-for':'2s'}]);
  assert.equal(result.config.settings['default-executor'],'jmeter');
  assert.deepEqual(result.config['included-configs'],['settings.yaml']);
});

test('capture opt-out survives files, overrides, and aliases without rewriting user data',async()=>{
  const literal={captureErrorBodies:true,'capture-error-bodies':false};
  const source={settings:{'capture-error-bodies':false,env:literal},execution:[{holdFor:'2s'}]};
  const run=(overrides=[])=>compileConfig(['case.yaml'],{overrides,readSource:async()=>({path:'case.yaml',content:JSON.stringify(source)})});
  assert.deepEqual((await run()).config.settings,{captureErrorBodies:false,env:literal});
  const result=await run(['settings.captureErrorBodies=true','settings.capture-error-bodies=false',
    'execution.0.holdFor=5s','settings.env.capture-error-bodies=true']);
  assert.deepEqual(result.config.settings,{captureErrorBodies:false,env:{...literal,'capture-error-bodies':true}});
  assert.deepEqual(result.config.execution,[{'hold-for':'5s'}]);
  assert.deepEqual((await run(['settings={capture-error-bodies: false}'])).config.settings,{captureErrorBodies:false});
  assert.deepEqual((await run(['settings.^capture-error-bodies='])).config.settings,{env:literal});
  for(const settings of [literal,{'capture-error-bodies':false,captureErrorBodies:false}]){
    await assert.rejects(config({settings}),/captureErrorBodies.*capture-error-bodies/);
    await assert.rejects(run(['settings='+JSON.stringify(settings)]),/captureErrorBodies.*capture-error-bodies/);
  }
});

test('replay, bridge and scenario aliases resolve at their actual grammar positions',async()=>{
  const yaml={settings:{rampUpExclude:true,sampleListeners:[],bridgeUrl:'bridge',masterPublishUrl:'publisher'},
    cli:{linter:{ignoredWarnings:[],lintAndExit:true}},
    execution:[{dataFile:'old',resultsTimeout:'1s',waitForFile:'5s',scenario:{errorsFile:'errors'}}],
    scenarios:{bridgeUrl:{dataFilePattern:'*.csv',additionalArgs:['arg']}}};
  const source=async()=>({path:'test.yaml',content:JSON.stringify(yaml)});
  const {config:result}=await compileConfig(['test.yaml'],{readSource:source,overrides:['execution.0.dataFile=new']});
  assert.deepEqual(result.settings,{'ramp-up-exclude':true,'sample-listeners':[],'bridge-url':'bridge',master_publish_url:'publisher'});
  assert.deepEqual(result.cli.linter,{'ignored-warnings':[],'lint-and-exit':true});
  assert.deepEqual(result.execution,[{'data-file':'new','results-timeout':'1s','wait-for-file':'5s',scenario:{'errors-file':'errors'}}]);
  assert.deepEqual(result.scenarios,{bridgeUrl:{'data-file-pattern':'*.csv','additional-args':['arg']}});
  for(const name of ['master_publish_url','masterPublishUrl','master-publish-url']){
    assert.deepEqual((await config({settings:{[name]:'publisher'}})).config.settings,{master_publish_url:'publisher'});
    for(const other of ['master_publish_url','masterPublishUrl','master-publish-url']){
      if(other!==name) await assert.rejects(config({settings:{[name]:'a',[other]:'b'}}),/not both/);
    }
  }
});

test('built-in tool settings accept either spelling while plugin options and JVM properties stay literal',async()=>{
  const tools=['k6','jmeter','mocha','newman','pytest','robot','locust','molotov'];
  const literal={cacheDir:'one','cache-dir':'two'};
  const modules=Object.fromEntries(tools.map(tool=>[tool,{cacheDir:'warm',downloadsDisabled:true}]));
  Object.assign(modules.jmeter,{javaPath:'/bin/java',protocolHandlers:['http'],properties:literal});
  Object.assign(modules.locust,{pythonPath:'/bin/python',autoInstall:true});
  modules.custom=literal;
  modules.nunit={'test-filter':'Name=Demo'};
  modules.xunit={'test-filter':'Name=Demo'};
  const {config:result}=await config({modules});
  for(const tool of tools){
    assert.equal(result.modules[tool]['cache-dir'],'warm',tool);
    assert.equal(result.modules[tool]['downloads-disabled'],true,tool);
    for(const entry of [{cacheDir:'same','cache-dir':'same'},{'cache-dir':'first',cacheDir:'second'}])
      await assert.rejects(config({modules:{[tool]:entry}}),/cache-dir.*cacheDir/);
  }
  assert.equal(result.modules.jmeter['java-path'],'/bin/java');
  assert.deepEqual(result.modules.jmeter['protocol-handlers'],['http']);
  assert.equal(result.modules.locust['python-path'],'/bin/python');
  assert.equal(result.modules.locust['auto-install'],true);
  assert.deepEqual(result.modules.custom,literal);
  assert.equal(result.modules.nunit.testFilter,'Name=Demo');
  assert.equal(result.modules.xunit.testFilter,'Name=Demo');
  assert.deepEqual(result.modules.jmeter.properties,literal);
  const load=(key,override)=>compileConfig(['case.yaml'],{readSource:async()=>({path:'case.yaml',
    content:`modules:\n  k6:\n    ${key}: cold\n`}),overrides:[`modules.k6.${override}=warm`]});
  assert.deepEqual((await load('cache-dir','cacheDir')).config,(await load('cacheDir','cache-dir')).config);
});

test('browser and Java module options normalize through the file loader before launch',async()=>{
  const read=(content,overrides=[])=>compileConfig(['case.yaml'],{readSource:async()=>({path:'case.yaml',content}),overrides});
  const camel=`modules:
  selenium: {chromeBinary: chrome, driverPath: driver, noSandbox: false, generateFlowMarkers: true}
  junit: {consoleJar: console.jar}
  testng: {testngClasspath: path, testClass: Demo}
`;
  const dashed=`modules:
  selenium: {chrome-binary: chrome, driver-path: driver, no-sandbox: false, generate-flow-markers: true}
  junit: {console-jar: console.jar}
  testng: {testng-classpath: path, test-class: Demo}
`;
  const expected={selenium:{chromeBinary:'chrome',driverPath:'driver',noSandbox:false,'generate-flow-markers':true},
    junit:{consoleJar:'console.jar'},testng:{testngClasspath:'path',testClass:'Demo'}};
  for(const source of [camel,dashed]){
    assert.deepEqual((await read(source)).config.modules,expected);
    const changed=await read(source,['modules.selenium.generateFlowMarkers=false','modules.testng.test-class=Other']);
    assert.equal(changed.config.modules.selenium['generate-flow-markers'],false);
    assert.equal(changed.config.modules.testng.testClass,'Other');
  }
  await assert.rejects(read(camel.replace('driverPath: driver','driverPath: driver, driver-path: driver')),/not both/);
});

test('CSV source keys normalize in named and inline scenarios without rewriting column names',async()=>{
  const source={path:'data.csv',variableNames:'variableNames,random-order',randomOrder:false};
  const scenario={dataSources:[source]};
  const result=await config({scenarios:{orders:scenario},execution:[{scenario}]});
  const expected={'data-sources':[{path:source.path,'variable-names':source.variableNames,'random-order':false}]};
  assert.deepEqual(result.config.scenarios.orders,expected);
  assert.deepEqual(result.config.execution[0].scenario,expected);
  await assert.rejects(config({scenarios:{orders:{dataSources:[{...source,'variable-names':source.variableNames}]}}}),/not both/);
});

test('every executor with independent case scheduling accepts either isolation key',async()=>{
  for(const name of ['playwright','mocha','pytest','selenium','apiritif']){
    for(const key of ['caseIsolation','case-isolation']){
      const {config:result}=await config({modules:{[name]:{[key]:true}}});
      assert.deepEqual(result.modules[name],{caseIsolation:true});
    }
    await assert.rejects(config({modules:{[name]:{caseIsolation:true,'case-isolation':true}}}),/not both/);
  }
});

test('nested transaction override changes one controller without recasing user payloads',async()=>{
  const body={includeTimers:1,'include-timers':2,transaction:'literal'};
  const source={scenarios:{shop:{requests:[{transaction:'Shop',do:[{transaction:'Buy',includeTimers:false,
    forceParentSample:false,do:[{url:'/order',body}]}]}]}}};
  const {config}=await compileConfig(['run.yml'],{readSource:async()=>({path:'run.yml',content:JSON.stringify(source)}),
    overrides:['scenarios.shop.requests.0.do.0.includeTimers=true','scenarios.shop.requests.0.do.0.force-parent-sample=true']});
  assert.deepEqual(config.scenarios.shop.requests[0].do[0],{transaction:'Buy','include-timers':true,
    'force-parent-sample':true,do:[{url:'/order',body}]});
});

// feature: executors/junit
test('JVM selectors normalize both spellings without renaming Java properties',async()=>{
  const properties={'run-items':'one',runItems:'two'};
  const selectors={runItems:['Books#checkout'],includeCategories:['smoke'],excludeCategories:['slow']};
  const source={execution:[{executor:'junit',...selectors,scenario:{script:'Books.java',...selectors,properties}}],
    modules:{junit:{junitVersion:5,'test-class':'Books',consoleJar:'console.jar',additionalClasspath:['dep.jar'],compileTargetJava:'17'},
      testng:{autodetectXml:false,compileTargetJava:'11',additionalClasspath:['testng.jar']}}};
  const {config:result}=await config(source);
  const expected={'run-items':['Books#checkout'],'include-categories':['smoke'],'exclude-categories':['slow']};
  assert.deepEqual(result.execution[0],{executor:'junit',...expected,scenario:{script:'Books.java',...expected,properties}});
  assert.deepEqual(result.modules.junit,{'junit-version':5,testClass:'Books',consoleJar:'console.jar','additional-classpath':['dep.jar'],'compile-target-java':'17'});
  assert.deepEqual(result.modules.testng,{'autodetect-xml':false,'compile-target-java':'11','additional-classpath':['testng.jar']});
  await assert.rejects(config({execution:[{executor:'junit',runItems:[],'run-items':[]}]}),/run-items.*runItems/);
});

// feature: modules/junit-xml
test('JUnit and both final summary names resolve camelCase options without changing plugin data',async()=>{
  const {workloadReporter}=await import('../dist/workload-keys.js');
  const spec={dataSource:'pass-fail'};
  assert.deepEqual(workloadReporter({module:'junit-xml',...spec}),{module:'junit-xml','data-source':'pass-fail'});
  assert.deepEqual(workloadReporter({module:'acme:stats',...spec}),{module:'acme:stats',...spec});
  for(const module of ['final-stats','final_stats']){
    const keys=['summary-labels','test-duration','failed-labels','dump-csv','dump-xml','report-tests','print-stacktrace'];
    for(const key of keys){
      const alternate=key.replace(/-([a-z])/g,(_,letter)=>letter.toUpperCase());
      assert.deepEqual(workloadReporter({module,[alternate]:'v'}),{module,[key]:'v'});
      assert.throws(()=>workloadReporter({module,[alternate]:'v',[key]:'other'}));
    }
  }
});

test('local provider keeps a compound ramp and hold before the native whole-second conversion',async()=>{
  const {compilePlan,durationMs}=await import('../dist/plan.js');
  const {locustPlan}=await import('../dist/executors/load/locust.js');
  for(const timing of [{rampUp:'1s500ms',holdFor:'2s'},{'ramp-up':'1s500ms','hold-for':'2s'}]){
    const {config:merged}=await config({provisioning:'local',
      execution:[{executor:'locust',scenario:'shop',concurrency:{local:4,cloud:50},...timing}],
      scenarios:{shop:{script:'shop.py'}}});
    const {settings,scenario}=compilePlan(merged).executions[0];
    assert.equal(settings.concurrency,4);
    assert.equal(durationMs(settings['ramp-up'])+durationMs(settings['hold-for']),3500);
    const plan=await locustPlan(settings,scenario,'.');
    assert.equal(plan.limit,0);
    assert.deepEqual(plan.args.slice(2,8),['--users','4','--spawn-rate',String(4/1.5),'--run-time','3s']);
    assert.deepEqual(merged.execution[0].concurrency,{local:4,cloud:50});
  }
});

test('Java archive and HTTP upload settings accept aliases without changing payload data',async()=>{
  const body={mimeType:'literal',uploadFiles:'literal',contentEncoding:'literal'};
  const upload={url:'/upload',contentEncoding:'UTF-8',uploadFiles:[{path:'a.txt',mimeType:'text/plain'}]};
  const input={modules:{junit:{jarName:'unit.jar',workingDir:'unit'},testng:{'jar-name':'suite.jar',workingDir:'suite'}},
    scenarios:{shop:{httpDefaults:'standard',contentEncoding:'UTF-8',concurrentPoolSize:4,
      requests:[{if:'true',then:[upload]},{url:'/json',body}]}}};
  const {config:result}=await compileConfig(['run.yml'],{readSource:async()=>({path:'run.yml',content:JSON.stringify(input)}),
    overrides:['scenarios.shop.requests.0.then.0.uploadFiles.0.mimeType=text/csv']});
  assert.deepEqual(result.modules.junit,{'jar-name':'unit.jar','working-dir':'unit'});
  assert.deepEqual(result.modules.testng,{'jar-name':'suite.jar','working-dir':'suite'});
  assert.deepEqual(result.scenarios.shop,{'http-defaults':'standard','content-encoding':'UTF-8','concurrent-pool-size':4,
    requests:[{if:'true',then:[{url:'/upload','content-encoding':'UTF-8','upload-files':[{path:'a.txt','mime-type':'text/csv'}]}]},
      {url:'/json',body}]});
  await assert.rejects(config({modules:{testng:{jarName:'a.jar','jar-name':'b.jar'}}}),/jar-name.*jarName|jarName.*jar-name/);
});

test('Gatling group reporting normalizes both scenario and replay options, leaving payloads alone',async()=>{
  const headers={gatlingGroups:'literal'};
  const {config:result}=await config({
    execution:[{executor:'external-results-loader',scenario:'checkout',gatlingGroups:'transactions'}],
    scenarios:{checkout:{dataFile:'simulation.log','gatling-groups':'requests',headers}},
  });
  assert.equal(result.execution[0]['gatling-groups'],'transactions');
  assert.equal(result.scenarios.checkout['gatling-groups'],'requests');
  assert.deepEqual(result.scenarios.checkout.headers,headers);
  await assert.rejects(config({scenarios:{checkout:{gatlingGroups:'transactions','gatling-groups':'requests'}}}),/gatling-groups.*gatlingGroups|gatlingGroups.*gatling-groups/);
});
