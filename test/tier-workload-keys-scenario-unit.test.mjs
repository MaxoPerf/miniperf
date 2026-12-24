// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parseArguments} from '../dist/arguments.js';
import {compileApiritifScenario} from '../dist/executors/functional/apiritif-expressions.js';
import {attachPlaywrightSteps,playwrightOptions} from '../dist/executors/functional/playwright-options.js';
import {readPlaywrightCases} from '../dist/executors/functional/readers.js';
import {seleniumScenario} from '../dist/executors/functional/selenium-actions.js';
import {prepareJmeterRequestTree} from '../dist/executors/jmeter-dsl.js';
import {loadExecutors} from '../dist/executors/load.js';
import {k6CsvScript} from '../dist/executors/load/k6-csv.js';
import {runCli} from '../dist/run-cli.js';

const url='http://shop.test/cart';
const signal=AbortSignal.timeout(60000);
async function folder(t) {
  const dir=await mkdtemp(join(tmpdir(),'scenario-keys-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'books.csv'),'title,stock\npen,1\nink,2\nmap,3\n');
  await writeFile(join(dir,'order.json'),'{}');
  return dir;
}

const buy=extra=>({requests:[{transaction:'Buy',do:[url],...extra}]});
const send=extra=>({requests:[{url,method:'POST',...extra}]});
const extract=extra=>({requests:[{url,'extract-boundary':{id:{left:'<b>',right:'</b>',...extra}}}]});
const rows=extra=>({'data-sources':[{path:'books.csv',...extra}],requests:[url]});
const terminal=extra=>({protocol:'rte','rte-server':'host.test:992','rte-protocol':'TN3270',
  'rte-config':{ssl:'TLS','terminal-type':'IBM-3278-M2'},requests:[{label:'open','rte-action':'CONNECT'}],...extra});
// Key, scenario, JMX elements and properties that it must produce, scenario with a wrong value, its error.
const jmeter=[
  ['store-cache',{'store-cache':true,requests:[url]},{'<CacheManager ':1,clearEachIteration:'true'},{'store-cache':'on',requests:[url]},/store-cache must be boolean/],
  ['store-cookie',{'store-cookie':true,requests:[url]},{'<CookieManager ':1},{'store-cookie':'on',requests:[url]},/store-cookie must be boolean/],
  ['use-dns-cache-mgr',{'use-dns-cache-mgr':true,requests:[url]},{'<DNSCacheManager ':1},{'use-dns-cache-mgr':'on',requests:[url]},/use-dns-cache-mgr must be boolean/],
  ['http-defaults',{'http-defaults':'standard',requests:[url]},{'<CacheManager ':1,'<CookieManager ':1,'<DNSCacheManager ':1,
    'HTTPSampler.response_timeout':'30000','HTTPSampler.image_parser':'true'},{'http-defaults':'fast',requests:[url]},/http-defaults must be standard/],
  ['default-address',{'default-address':'https://shop.test:8443',requests:['/cart']},
    {'HTTPSampler.domain':'shop.test','HTTPSampler.port':'8443','HTTPSampler.protocol':'https','HTTPSampler.path':'/cart'}],
  ['follow-redirects',{'follow-redirects':false,requests:[url]},{'HTTPSampler.follow_redirects':'false'},{'follow-redirects':'no',requests:[url]},/follow-redirects must be boolean/],
  ['think-time',{'think-time':'250ms',requests:[url]},{'<ConstantTimer ':1,'ConstantTimer.delay':'250'}],
  ['content-encoding',{'content-encoding':'ISO-8859-1',requests:[url]},{'HTTPSampler.contentEncoding':'ISO-8859-1'},{'content-encoding':'a b',requests:[url]},/content-encoding must be a charset/],
  ['retrieve-resources',{'retrieve-resources':true,requests:[url]},{'HTTPSampler.image_parser':'true','HTTPSampler.concurrentPool':'4'},{'retrieve-resources':1,requests:[url]},/retrieve-resources must be boolean/],
  ['retrieve-resources-regex',{'retrieve-resources':true,'retrieve-resources-regex':'.*[.]css',requests:[url]},{'HTTPSampler.embedded_url_re':'.*[.]css'},
    {'retrieve-resources-regex':1,requests:[url]},/retrieve-resources-regex must be a string/],
  ['concurrent-pool-size',{'retrieve-resources':true,'concurrent-pool-size':9,requests:[url]},{'HTTPSampler.concurrentPool':'9'},{'concurrent-pool-size':0,requests:[url]},/concurrent-pool-size must be a positive/],
  ['force-parent-sample',{'force-parent-sample':true,...buy()},{'TransactionController.parent':'true'},buy({'force-parent-sample':1}),/force-parent-sample must be boolean/],
  ['include-timers',buy({'include-timers':true}),{'TransactionController.includeTimers':'true'},buy({'include-timers':1}),/include-timers must be boolean/],
  ['body-file',send({'body-file':'order.json'}),{'File.path':/[\\/]order\.json$/,'File.paramname':''},send({'body-file':'lost.json'}),/body-file requires an existing/],
  ['upload-files',send({'upload-files':[{param:'doc',path:'order.json'}]}),{'File.path':/[\\/]order\.json$/,'File.paramname':'doc','File.mimetype':'application/json'},
    send({'upload-files':'order.json'}),/upload-files must be a list/],
  ['mime-type',send({'upload-files':[{param:'doc',path:'order.json','mime-type':'text/csv'}]}),{'File.mimetype':'text/csv'},
    send({'upload-files':[{param:'doc',path:'order.json','mime-type':'csv'}]}),/mime-type/],
  ['extract-boundary',extract(),{'<BoundaryExtractor ':1,'BoundaryExtractor.refname':'id','BoundaryExtractor.lboundary':'&lt;b&gt;','BoundaryExtractor.match_number':'1'},
    {requests:[{url,'extract-boundary':{id:{left:'<b>'}}}]},/right must be a nonempty/],
  ['match-no',extract({'match-no':3}),{'BoundaryExtractor.match_number':'3'}],
  ['default-empty',extract({'default-empty':true}),{'BoundaryExtractor.default_empty_value':'true'},extract({'default-empty':1}),/default-empty must be boolean/],
  ['from-variable',extract({scope:'variable','from-variable':'page'}),{'Scope.variable':'page'},extract({'from-variable':'page'}),/from-variable requires variable scope/],
  ['data-sources',rows(),{'<CSVDataSet ':1,filename:/[\\/]books\.csv$/,delimiter:','},{'data-sources':[{path:''}],requests:[url]},/data-sources requires a nonempty file/],
  ['variable-names',rows({'variable-names':'name,count'}),{variableNames:'name,count'},rows({'variable-names':['name']}),/variable-names must be a comma/],
  ['random-order',rows({'random-order':true}),{'<com.blazemeter.jmeter.RandomCSVDataSetConfig ':1,randomOrder:'true'},rows({'random-order':'yes'}),/random-order must be boolean/],
  ['rte-server',terminal(),{'RTEConnectionConfig.server':'host.test','RTEConnectionConfig.port':'992'},terminal({'rte-server':['host.test']}),/RTE properties must be strings/],
  ['rte-protocol',terminal({'rte-protocol':'TN5250','rte-config':{ssl:'NONE','terminal-type':'IBM-3477-FC'}}),{'RTEConnectionConfig.protocol':'TN5250'},terminal({'rte-protocol':'SSH'}),/rte-protocol requires/],
  ['rte-config',terminal(),{'RTEConnectionConfig.sslType':'TLS','RTEConnectionConfig.terminalType':'IBM-3278-M2'},terminal({'rte-config':{ssl:'maybe'}}),/rte-config\.ssl requires/],
];
// feature: workloadKeys/store-cache workloadKeys/store-cookie workloadKeys/use-dns-cache-mgr workloadKeys/http-defaults workloadKeys/default-address workloadKeys/follow-redirects workloadKeys/think-time workloadKeys/content-encoding workloadKeys/retrieve-resources workloadKeys/retrieve-resources-regex workloadKeys/concurrent-pool-size workloadKeys/force-parent-sample workloadKeys/include-timers workloadKeys/body-file workloadKeys/upload-files workloadKeys/mime-type workloadKeys/extract-boundary workloadKeys/match-no workloadKeys/default-empty workloadKeys/from-variable workloadKeys/data-sources workloadKeys/variable-names workloadKeys/random-order workloadKeys/rte-server workloadKeys/rte-protocol workloadKeys/rte-config
for(const [key,scenario,expected,wrong,reason] of jmeter)test(key+' reaches the JMeter plan',async t=>{
  const dir=await folder(t);
  const compile=scenario=>prepareJmeterRequestTree(scenario,{},{projectDir:dir,artifactsDir:dir,signal,
    ...(scenario.protocol==='rte'&&{protocolHandlers:['rte']})});
  const xml=await compile(scenario);
  for(const [name,value] of Object.entries(expected)) {
    if(value===1)assert.ok(xml.includes(name),name);
    else {
      const found=xml.split(`name="${name}">`)[1]?.split('<')[0];
      if(value instanceof RegExp)assert.match(found??'',value,name);
      else assert.equal(found,value,name);
    }
  }
  if(wrong)await assert.rejects(compile(wrong),reason);
});

// feature: workloadKeys/data-offset
test('data-offset selects the first CSV row that generated k6 sends',async t=>{
  const dir=await folder(t);
  const compile=offset=>k6CsvScript({'data-sources':['books.csv'],'data-offset':offset,requests:[url+'?q=${csv.title}']},dir,1,2);
  const source=(await compile(4)).replace(/^import .*$/gm,'').replace('export const','const').replace('export default','return');
  const sent=[],exec={scenario:{iterationInTest:0}};
  const main=Function('http','exec','encoding','SharedArray',source)({request:(method,address)=>sent.push(address)},exec,
    {b64decode:text=>Buffer.from(text,'base64').toString()},class {constructor(name,read) {return read();}});
  main();
  exec.scenario.iterationInTest=1;
  main();
  assert.deepEqual(sent,[url+'?q=ink',url+'?q=map']);
  await assert.rejects(compile(-1),/Invalid k6 CSV/);
});

// feature: workloadKeys/auto-assert-ok
test('auto-assert-ok removes the status check from the Apiritif script',()=>{
  const calls=extra=>compileApiritifScenario({requests:[url],...extra}).script.match(/\.assert_ok\(\)/g)?.length??0;
  assert.deepEqual([calls(),calls({'auto-assert-ok':false})],[1,0]);
  assert.throws(()=>calls({'auto-assert-ok':'no'}),/auto-assert-ok must be a boolean/);
});

// feature: workloadKeys/maxoperf-auto-wait workloadKeys/maxoperf-sensitive-variables workloadKeys/maxoperf-start-variable-names workloadKeys/maxoperf-variables-lifetime
test('maxoperf- keys set the wait, private values and start variables of a Selenium journey',()=>{
  const read=extra=>seleniumScenario({requests:[url],...extra});
  assert.equal(read({'maxoperf-auto-wait':2.5}).autoWait,2.5);
  assert.throws(()=>read({'maxoperf-auto-wait':-1}),/auto-wait must be a non-negative/);
  assert.equal(read().privateValues,undefined);
  assert.equal(read({'maxoperf-sensitive-variables':['token']}).privateValues,true);
  assert.throws(()=>read({'maxoperf-sensitive-variables':'token'}),/sensitive variable names/);
  assert.deepEqual(read({'maxoperf-start-variable-names':['cart']}).startNames,['cart']);
  assert.throws(()=>read({'maxoperf-start-variable-names':'cart'}),/start variable names/);
  assert.equal(read({'maxoperf-variables-lifetime':'iteration'}).transactions.length,1);
  assert.throws(()=>read({'maxoperf-variables-lifetime':'run'}),/Unsupported Selenium variable lifetime/);
});

// feature: workloadKeys/report-granularity workloadKeys/report-exclude-prefix
test('report-granularity and report-exclude-prefix choose the Playwright steps that count',()=>{
  const step=(title,steps=[])=>({title,category:'test.step',steps,startTime:new Date(1000),duration:15});
  const result={steps:[step('setup'),step('buy',[step('pay'),step('ship')])],status:'passed',startTime:new Date(100),duration:30,attachments:[]};
  attachPlaywrightSteps(result);
  for(const entry of result.attachments)entry.body=entry.body.toString('base64');
  const native=JSON.stringify({suites:[{specs:[{title:'case',tests:[{results:[result]}]}]}]});
  const labels=scenario=>readPlaywrightCases(native,playwrightOptions(scenario,{})).cases.map(row=>row.label);
  assert.deepEqual(labels({'report-granularity':'step'}),['setup','buy']);
  assert.deepEqual(labels({'report-granularity':'step-leaf'}),['setup','pay','ship']);
  assert.deepEqual(labels({'report-granularity':'step','report-exclude-prefix':'set'}),['buy']);
});

// feature: workloadKeys/protocol-handlers workloadKeys/java-path
test('protocol-handlers and java-path configure the JMeter module',async t=>{
  const dir=await folder(t),context={signal,emit:async()=>{},reportFailure(){}};
  const create=settings=>loadExecutors.jmeter.create({executor:'load',scenarioId:'s',scenario:{requests:[url]},projectDir:dir,
    artifactsDir:join(dir,'out'),moduleSettings:{class:'miniperf.modules.JMeterExecutor',...settings}},context);
  await (await create({'protocol-handlers':{http:'HTTPProtocolHandler'}})).prepare(context);
  const [plan]=(await readdir(join(dir,'out'),{recursive:true})).filter(name=>name.endsWith('.jmx'));
  assert.match(await readFile(join(dir,'out',plan),'utf8'),/<HTTPSamplerProxy /);
  await assert.rejects(async()=>(await create({'protocol-handlers':{mqtt:'MQTTProtocolHandler'}})).prepare(context),/requires protocol-handlers\.http/);
  await assert.rejects(async()=>(await create({'protocol-handlers':{http:'other'}})).prepare(context),/protocol-handlers\.http to name the supported/);
  // A relative Java path is refused before any program starts.
  await assert.rejects(async()=>(await create({'java-path':'bin/java'})).startup(context),/Configured java path must be absolute/);
});

// feature: workloadKeys/test-case
test('test-case must match exactly one case of a SoapUI project',async t=>{
  const dir=await folder(t),plan=join(dir,'plan.json');
  const suite=name=>`<con:testSuite name="${name}"><con:testCase name="order"><con:testStep type="httprequest" name="save">
    <con:config method="POST"><con:endpoint>${url}</con:endpoint><con:request>pen</con:request></con:config></con:testStep></con:testCase></con:testSuite>`;
  await writeFile(join(dir,'shop.xml'),`<con:soapui-project xmlns:con="http://eviware.com/soapui/config" name="Shop">${suite('books')}${suite('pens')}</con:soapui-project>`);
  for(const [name,reason] of [['order',/test-case is ambiguous/],['lost',/no matching executable test-case/],[' ',/test-case must be a nonempty string/]]) {
    const out=join(dir,'out-'+name.trim());
    await writeFile(plan,JSON.stringify({provisioning:'local',modules:{local:{class:'miniperf.modules.provisioning.Local'}},settings:{'artifacts-dir':out},
      execution:[{executor:'k6',scenario:'shop'}],scenarios:{shop:{script:'shop.xml','test-case':name}}}));
    assert.equal(await runCli(parseArguments(['-n','-q',plan]),'0.0.0'),1);
    assert.match(await readFile(join(out,'miniperf.log'),'utf8'),reason);
  }
});
