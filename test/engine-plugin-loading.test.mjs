// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {generateKeyPairSync,sign} from 'node:crypto';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {compileJourney,loadParts,planJourney,runJourney} from '../dist/journey/api.js';
import {pluginDigest,pluginSignatureFile} from '../dist/plugin-trust.js';
import {locate,pluginRefs,resolveParts} from '../dist/journey/engine-parts.js';
import {parseProject} from '../dist/journey/project.js';
import {bundleJourney} from '../dist/journey/bundle.js';
import {freezeJourney,previewJourneyFreeze} from '../dist/journey/freeze.js';
import {activateJourneyCompilation,compareJourneyCompilation} from '../dist/journey/activation.js';
import {packJourney,previewJourneyBundle} from '../dist/journey/exchange.js';
import {AssistantService} from '../dist/assistant/service.js';

const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
let requests=0;
const server=createServer((_,response)=>{requests++;response.end('{}');});
await new Promise(done=>server.listen(0,'127.0.0.1',done));
server.unref();
const url='http://127.0.0.1:'+server.address().port+'/';

function project(t,files){
  const root=mkdtempSync(join(tmpdir(),'engine-plugin-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  for(const [name,text] of Object.entries(files)){
    mkdirSync(dirname(join(root,name)),{recursive:true});
    writeFileSync(join(root,name),text);
  }
  return root;
}
/** A plugin module that leaves a marker when it is imported. */
const plugin=(body,{marker='imported.txt',head=''}={})=>`import {writeFileSync} from 'node:fs';
${head}writeFileSync(new URL('../${marker}',import.meta.url),'x');
export const contributions=${body};
`;
const burst=`{
  schedulers:{waves:{schema:{type:'object',properties:{size:{type:'number'}}},create:()=>({admit:()=>true})}},
  transports:{t:{create:()=>({send:async()=>({status:200,headers:{},body:[]})})}},
  requestHooks:{h:{create:()=>({})}},
  extractors:{e:{extract:()=>'1'}},
  checks:{c:{check:()=>true}},
  steps:{s:{run:()=>1}},
  dataSources:{d:{create:()=>({row:()=>undefined})}},
}`;
const journey=({top='plugins: [./plugins/burst.mjs]',execution='',scenario='',step='',row='- scenario: buy'}={})=>`${top}
execution:
  ${row}${execution}
scenarios:
  buy:${scenario}
    steps:
    - request:
        url: ${url}${step}
`;
const files=(yaml,body=burst)=>({'buy.yaml':yaml,'plugins/burst.mjs':plugin(body)});
const imported=root=>existsSync(join(root,'imported.txt'));
const run=(root,options={})=>runJourney(join(root,'buy.yaml'),{directory:join(root,'out'),trustTools:true,...options});

async function refused(t,yaml,message,options,extra={}){
  const root=project(t,{...files(yaml),...extra});
  const before=requests;
  await assert.rejects(run(root,options),error=>{assert.equal(error.message,message);return true;});
  assert.equal(requests,before,'no request leaves');
  return root;
}

const full=`plugins: [./plugins/burst.mjs]
datasets:
  users: {plugin: "burst:d", with: {count: 2}}
outputs:
- {plugin: "burst:csv"}
execution:
- scenario: buy
  duration: 1s
  scheduler: {plugin: "burst:waves", with: {size: 2}}
scenarios:
  buy:
    transport: {plugin: "burst:t"}
    REQUESTHOOKS:
    - {plugin: "burst:h", with: {keep-this: 1}}
    steps:
    - if: env.A == "1"
      then:
      - request:
          url: http://127.0.0.1/
          extract: {order: {plugin: "burst:e", sensitive: true}}
          assert: [{plugin: "burst:c"}]
`;

test('every reference of both spellings has its kind, path and unchanged options',()=>{
  const expected=[
    ['schedulers','execution[0].scheduler',{plugin:'burst:waves',with:{size:2}}],
    ['dataSources','datasets.users',{plugin:'burst:d',with:{count:2}}],
    ['listeners','outputs[0]',{plugin:'burst:csv'}],
    ['transports','scenarios.buy.transport',{plugin:'burst:t'}],
    ['requestHooks','scenarios.buy.requestHooks[0]',{plugin:'burst:h',with:{'keep-this':1}}],
    ['extractors','scenarios.buy.steps[0].then[0].request.extract.order',{plugin:'burst:e'}],
    ['checks','scenarios.buy.steps[0].then[0].request.assert[0]',{plugin:'burst:c'}],
  ];
  for(const spelling of ['requestHooks','request-hooks']){
    const bundle=parseProject(full.replace('REQUESTHOOKS',spelling),join(tmpdir(),'buy.yaml'));
    assert.deepEqual(pluginRefs(bundle).map(({kind,path,ref})=>[kind,path,ref]),expected);
  }
  assert.throws(()=>parseProject(full.replace('    REQUESTHOOKS:','    request-hooks: []\n    requestHooks:'),join(tmpdir(),'buy.yaml')),/requestHooks|request-hooks/);
});

test('locate finds every kind of path',()=>{
  const text=full.replace('REQUESTHOOKS','request-hooks');
  const at=path=>locate(text,'buy.yaml',path);
  const line=needle=>text.slice(0,text.indexOf(needle)).split('\n').length;
  for(const [path,needle] of [['execution[0].scheduler','{plugin: "burst:waves"'],['datasets.users','{plugin: "burst:d"'],
    ['outputs[0]','{plugin: "burst:csv"'],['scenarios.buy.transport','{plugin: "burst:t"'],
    ['scenarios.buy.requestHooks[0]','{plugin: "burst:h"'],['plugins[0]','./plugins/burst.mjs'],
    ['scenarios.buy.steps[0].then[0].request.extract.order','{plugin: "burst:e"']])
    assert.match(at(path),new RegExp('^buy\\.yaml:'+line(needle)+':\\d+$'),path);
});

test('placement rules refuse before anything loads',async t=>{
  const scheduler='\n    scheduler: {plugin: "burst:waves"}';
  const cases=[
    [journey({execution:scheduler}),/^A scheduler needs a duration, so that it cannot hold a run open \(buy\.yaml:4\)\.$/],
    [journey({execution:scheduler+'\n    iterations: 2'}),/^A scheduler needs a duration/],
    [journey({execution:scheduler+'\n    duration: 1s\n    ramp-up: 1s'}),/^A scheduler decides when users start\. Remove rampUp \(buy\.yaml:4\)\.$/],
    [journey({execution:scheduler+'\n    duration: 1s',scenario:'\n    load: {protocolVus: 1, browserVus: 1}'}),
      /^Scenario buy splits its users with load\. Remove the scheduler\.$/],
    [journey({scenario:'\n    transport: {plugin: "burst:t"}\n    browsers: [chrome]',step:"\n    - {click: {css: a}}"}),
      /^transport applies only to HTTP requests\. Scenario buy runs a browser\.$/],
    [journey({scenario:'\n    requestHooks: [{plugin: "burst:h"}]',step:"\n    - {click: {css: a}}"}),
      /^requestHooks applies only to HTTP requests\. Scenario buy runs a browser\.$/],
    [journey({scenario:'\n    transport: {plugin: "burst:t"}\n    load: {protocolVus: 1, browserVus: 1}'}),/^transport applies only to HTTP requests/],
    [journey({scenario:'\n    transport: burst:t'}),/scenarios\.buy\.transport \(buy\.yaml:\d+\): expected \{plugin/],
    [journey({scenario:'\n    transport: {plugin: "burst:t", options: {}}'}),/unsupported option options/],
    [journey({scenario:'\n    requestHooks: {plugin: "burst:h"}'}),/scenarios\.buy\.requestHooks \(buy\.yaml:\d+\): expected a list/],
    [journey({top:'plugins: ./plugins/burst.mjs'}),/expected a list of package names or project files/],
  ];
  for(const [yaml,message] of cases){
    const root=project(t,files(yaml));
    assert.throws(()=>planJourney(join(root,'buy.yaml')),error=>{assert.match(error.message,message);return true;},yaml);
    assert.equal(imported(root),false);
  }
});

test('native drivers refuse every engine part and a plugins list',async t=>{
  const refusal=(driver,path,line)=>'Engine plugins need the built-in engine. Remove driver: '+driver+' or '+path+' (buy.yaml:'+line+').';
  const native='- scenario: buy\n    executor: http\n    driver: k6';
  for(const [top,extra,path,line] of [
    ['outputs: [{plugin: "burst:csv"}]',{},'outputs[0]',1],
    ['plugins: [./plugins/burst.mjs]',{},'plugins[0]',1],
    ['',{scenario:'\n    transport: {plugin: "burst:t"}'},'scenarios.buy.transport',8],
  ])await refused(t,journey({top,row:native,...extra}),refusal('k6',path,line));
  for(const driver of ['k6','jmeter','locust','gatling','selenium','k6-browser'])
    await refused(t,journey({top:'',row:'- scenario: buy\n    driver: '+driver+'\n    scheduler: {plugin: "burst:waves"}'}),
      refusal(driver,'execution[0].scheduler',5));
  await refused(t,journey({top:'plugins: [./plugins/burst.mjs]',row:'- scenario: buy\n    executor: browser\n    driver: selenium'}),
    refusal('selenium','plugins[0]',1));
});

test('the message table: consent, signature, unknown name, bad options and a managed run',async t=>{
  const unconsented=await refused(t,journey(),'Plugin file ./plugins/burst.mjs runs code from this project. Review it, then use --trust-tools.',{trustTools:false});
  assert.equal(imported(unconsented),false);

  const scheduled=withSize=>journey({execution:'\n    duration: 1s\n    scheduler: {plugin: "burst:waves", with: {size: '+withSize+'}}'});
  await refused(t,scheduled('big'),'Invalid options for burst:waves at execution[0].scheduler (buy.yaml:5): /size must be number');
  await refused(t,scheduled(1).replace('burst:waves','burst:wave'),
    'Unknown scheduler "burst:wave" at execution[0].scheduler (buy.yaml:5). Loaded: burst:waves');
  await refused(t,journey({top:'',scenario:'\n    transport: {plugin: "burst:t"}'}),
    'Unknown transport "burst:t" at scenarios.buy.transport (buy.yaml:6). Loaded: none');

  const managed='Engine plugins run only in local MiniPerf. Remove plugins from the journey or run it locally.';
  for(const yaml of [journey(),journey({top:'',scenario:'\n    transport: {plugin: "burst:t"}'})]){
    const root=await refused(t,yaml,managed,{assignment:{}});
    assert.equal(imported(root),false);
  }
  const root=project(t,files(journey({top:''})));
  await assert.rejects(run(root,{assignment:{},plugins:['./plugins/burst.mjs']}),/^Error: Plugin hooks cannot run in managed workers/);
});

test('a project file stays inside the journey folder and needs a usable name',async t=>{
  const outside=project(t,{'burst.mjs':plugin(burst)});
  for(const entry of [join(outside,'burst.mjs'),'./plugins/link.mjs','./missing.mjs']){
    const root=project(t,{'buy.yaml':journey({top:'plugins: ['+JSON.stringify(entry)+']'}),'plugins/keep':''});
    symlinkSync(join(outside,'burst.mjs'),join(root,'plugins/link.mjs'));
    await assert.rejects(run(root),entry==='./missing.mjs'?/Plugin file \.\/missing\.mjs was not found\./:/must be a file inside the journey folder, not a link\./);
    assert.equal(existsSync(join(outside,'imported.txt')),false);
  }
  const named=project(t,{'buy.yaml':journey({top:'plugins: ["./plugins/My Plugin.mjs"]'}),'plugins/My Plugin.mjs':plugin(burst)});
  await assert.rejects(run(named),/^Error: Rename \.\/plugins\/My Plugin\.mjs\. Plugin names use lowercase/);
  const empty=project(t,{'buy.yaml':journey(),'plugins/burst.mjs':'export default {};'});
  await assert.rejects(run(empty),/Plugin file \.\/plugins\/burst\.mjs: Expected an exported contributions object|Expected an exported contributions object/);
  const twice=project(t,{'buy.yaml':journey({top:'plugins: [./plugins/burst.mjs, ./other/burst.mjs]'}),
    'plugins/burst.mjs':plugin(burst),'other/burst.mjs':plugin(burst)});
  await assert.rejects(run(twice),/Duplicate plugin ID burst from \.\/other\/burst\.mjs/);
  for(const body of ["{schedulers:{waves:{}}}","{extractors:{e:{}}}","{checks:{c:{}}}","{steps:{s:{}}}","{steps:{s:{run(){},close:1}}}",
    "{transports:{t:{create(){},schema:{type:'nope'}}}}","{unknown:{}}"]){
    const root=project(t,files(journey(),body));
    await assert.rejects(run(root),/requires (?:create|extract|check|run|a function for close)|Invalid options schema|Invalid contribution kind/,body);
  }
});

test('a TypeScript project file and a default export load',{skip:!process.features.typescript},async t=>{
  const root=project(t,{'buy.yaml':journey({top:'plugins: [./plugins/burst.ts]',scenario:'\n    transport: {plugin: "waves:t"}'}),
    'plugins/burst.ts':`import type {PluginContributions} from '@maxoperf/miniperf/sdk';
const contributions:PluginContributions={transports:{t:{create:()=>({send:async()=>({status:200,headers:{},body:[] as never})})}}};
export default {contributions,manifest:{id:'waves'}};
`});
  const {parts}=await loadParts(parseProject(readFileSync(join(root,'buy.yaml'),'utf8'),join(root,'buy.yaml')),{trustTools:true});
  assert.equal(typeof parts.get('transports',{plugin:'waves:t'},'scenarios.buy.transport').create,'function');
});

const mark=(name,event,text)=>name+":{events:['"+event+"'],run:()=>appendFileSync(process.env.ENGINE_PLUGIN_LOG,'"+text+"')}";
const hooks=`{hooks:{${mark('before','beforeRun','b')},${mark('after','afterRun','a')}}}`;
function pack(root,{signed=false}={}){
  const dir=join(root,'node_modules/acme-pack');
  mkdirSync(dir,{recursive:true});
  writeFileSync(join(dir,'package.json'),JSON.stringify({name:'acme-pack',version:'1.0.0',type:'module'}));
  writeFileSync(join(dir,'index.js'),`import {writeFileSync} from 'node:fs';
writeFileSync(new URL('../../imported.txt',import.meta.url),'x');
export default {manifest:{id:'acme',packageVersion:'1.0.0',sdkVersion:'^0.1.0',capabilities:[],configSchema:{type:'object',required:['path']},hooks:[],sampleKinds:[],controls:[]},
  contributions:{listeners:{csv:{create:()=>({})}}}};`);
}
const miniperf=(cwd,args,env={})=>new Promise(done=>execFile(process.execPath,[cli,...args],
  {cwd,env:{...process.env,MINIPERF_ALLOW_UNSIGNED_PLUGINS:'',...env},timeout:60000},
  (error,stdout,stderr)=>done({code:error?.code??0,output:stdout+stderr})));

test('the CLI loads a package and --plugin files with consent and signature checks',async t=>{
  const root=project(t,{'buy.yaml':journey({top:'plugins: [acme-pack]'}),
    'plugins/mark.mjs':plugin(hooks,{marker:'file.txt',head:"import {appendFileSync} from 'node:fs';\n"})});
  pack(root);
  const env={ENGINE_PLUGIN_LOG:join(root,'log'),MINIPERF_ALLOW_UNSIGNED_PLUGINS:'1'};
  const elsewhere=project(t,{});
  const args=['run',join(root,'buy.yaml'),'--plugin',join(root,'plugins/mark.mjs'),'--output',join(root,'out'),'--plain'];
  const unsigned=await miniperf(elsewhere,args.concat('--trust-tools'),{...env,MINIPERF_ALLOW_UNSIGNED_PLUGINS:''});
  assert.notEqual(unsigned.code,0);
  assert.match(unsigned.output,/Plugin acme-pack is unsigned/);
  assert.equal(imported(root),false);
  const untrusted=await miniperf(elsewhere,args,env);
  assert.match(untrusted.output,/runs code from this project\. Review it, then use --trust-tools\./);
  assert.equal(imported(root)||existsSync(join(root,'file.txt')),false);
  const before=requests;
  const ran=await miniperf(elsewhere,args.concat('--trust-tools'),env);
  assert.equal(ran.code,0,ran.output);
  assert.equal(requests,before+1);
  assert.equal(readFileSync(env.ENGINE_PLUGIN_LOG,'utf8'),'ba');
  assert.match((await miniperf(elsewhere,['plan',join(root,'buy.yaml'),'--plugin','acme-pack'],env)).output,/Use --plugin with a journey run/);
});

test('a hooks plugin named in the YAML sees beforeRun and afterRun once',async t=>{
  const root=project(t,{'buy.yaml':journey({top:'plugins: [./plugins/mark.mjs]'}),
    'plugins/mark.mjs':plugin(hooks,{head:"import {appendFileSync} from 'node:fs';\n"})});
  process.env.ENGINE_PLUGIN_LOG=join(root,'log');
  t.after(()=>delete process.env.ENGINE_PLUGIN_LOG);
  await run(root);
  assert.equal(readFileSync(join(root,'log'),'utf8'),'ba');
});

test('check, plan, offline compile, freeze and the assistant run no plugin code',async t=>{
  const root=project(t,files(journey({scenario:'\n    transport: {plugin: "burst:t"}'})));
  const file=join(root,'buy.yaml');
  planJourney(file);
  const checked=await miniperf(root,['check',file]);
  assert.equal(checked.code,0,checked.output);
  await compileJourney(file,{signal:AbortSignal.timeout(20000)});
  const assistant=await AssistantService.create(root,{allowWrites:true});
  const compile=live=>assistant.compileProject('buy.yaml',revision,async()=>true,async()=>'',AbortSignal.timeout(20000),undefined,undefined,live);
  const {revision}=await assistant.projectManifest('buy.yaml');
  await compile(false);
  const before=requests;
  await assert.rejects(compile(true),/Cannot compile this project/);
  await assert.rejects(compileJourney(file,{signal:AbortSignal.timeout(20000),live:true}),
    {message:'Live compilation cannot use engine plugins (burst:t at buy.yaml:6). Compile without them, or write these steps by hand.'});
  assert.equal(requests,before);
  assert.equal(imported(root),false);
});

test('freeze and activation run no plugin code',async t=>{
  const root=project(t,files(journey({step:'\n    - {id: pick, ai: Choose a book}'})));
  const file=join(root,'buy.yaml'),signal=AbortSignal.timeout(30000);
  const compile=name=>compileJourney(file,{signal,providerId:name,compileProvider:{compile:async()=>[{click:{css:'#'+name}}]}});
  await compile('first');
  await packJourney(file,join(root,'first.json'),previewJourneyBundle(file).revision);
  rmSync(join(root,'miniperf.lock.yaml'),{force:true});
  rmSync(file.replace(/\.yaml$/,'.lock.yaml'),{force:true});
  await compile('second');
  const review=await previewJourneyFreeze(file);
  await freezeJourney(file,join(root,'frozen.yaml'),review.revision);
  const {revision}=await compareJourneyCompilation(file,join(root,'first.json'));
  await activateJourneyCompilation(file,join(root,'first.json'),{revision,backup:join(root,'backup.json')});
  assert.equal(imported(root),false);
});

test('compile --correlate skips a scenario with request hooks and sends nothing',async t=>{
  const root=project(t,files(journey({scenario:'\n    requestHooks: [{plugin: "burst:h"}]',row:'- scenario: buy\n    executor: http'})));
  const before=requests;
  const result=await compileJourney(join(root,'buy.yaml'),{signal:AbortSignal.timeout(20000),correlation:{force:true}});
  assert.deepEqual(result.linked.warnings,['Skipped correlation for buy: it uses engine plugins.']);
  assert.equal(requests,before);
  assert.equal(imported(root),false);
});

test('options fill in secrets and environment, check the schema and mask',async t=>{
  const root=project(t,files(journey({scenario:'\n    requestHooks: [{plugin: "burst:h", with: {key: "${secret.KEY}", site: "${env.SITE}"}}]'}),
    `{requestHooks:{h:{schema:{type:'object',properties:{key:{type:'string',maxLength:8}}},create(){}}}}`));
  const bundle=parseProject(readFileSync(join(root,'buy.yaml'),'utf8'),join(root,'buy.yaml'));
  const load=(secrets,env={SITE:'eu-west',ONE:'1'})=>loadParts(bundle,{trustTools:true,secrets,env});
  const [{ref,path}]=pluginRefs(bundle);
  const {parts}=await load({KEY:'s3cret'});
  assert.deepEqual(parts.options('requestHooks',ref,path),{key:'s3cret',site:'eu-west'});
  assert.equal(parts.mask('s3cret at eu-west 1'),'[REDACTED] at [REDACTED] 1');
  assert.deepEqual(parts.options('requestHooks',ref,path,value=>({...value,key:'x'})).key,'x');
  assert.throws(()=>parts.options('requestHooks',{plugin:ref.plugin,with:{key:'${order}'}},path),/only \$\{secret\.NAME\} and \$\{env\.NAME\} work here, not \$\{order\}/);
  assert.throws(()=>parts.options('requestHooks',{plugin:ref.plugin,with:{key:'${secret.MISSING}'}},path),/^Error: Invalid options for burst:h at scenarios\.buy\.requestHooks\[0\] \(buy\.yaml:\d+\): .*MISSING/);
  const long=(await load({KEY:'much-too-long-secret'})).parts;
  assert.throws(()=>long.options('requestHooks',ref,path),error=>/\/key must NOT have more than 8 characters$/.test(error.message)&&!error.message.includes('much-too'));
  const other=parseProject(journey({scenario:'\n    requestHooks: [{plugin: "burst:h", with: {key: "${order}"}}]'}),join(root,'buy.yaml'));
  assert.throws(()=>resolveParts(other,{registry:{requestHooks:new Map([['burst:h',{}]]),hooks:new Map()},configSchemas:new Map()}),/not \$\{order\}/);
});

test('a listener is checked against the plugin configSchema',async t=>{
  const root=project(t,{'buy.yaml':journey({top:'plugins: [acme-pack]\noutputs: [{plugin: "acme:csv"}]'})});
  pack(root);
  process.env.MINIPERF_ALLOW_UNSIGNED_PLUGINS='1';
  t.after(()=>delete process.env.MINIPERF_ALLOW_UNSIGNED_PLUGINS);
  await assert.rejects(run(root),/^Error: Invalid options for acme:csv at outputs\[0\] \(buy\.yaml:2\): \/ must have required property 'path'$/);
});

test('editing a plugin file or a file it imports changes the revision',t=>{
  const root=project(t,{'buy.yaml':journey(),'plugins/burst.mjs':"import './size.mjs';\nexport const contributions={};",
    'plugins/size.mjs':'export const size=1;'});
  const snapshot=()=>JSON.stringify(bundleJourney(join(root,'buy.yaml')).files);
  const first=snapshot();
  assert.deepEqual(Object.keys(bundleJourney(join(root,'buy.yaml')).files).sort(),['buy.yaml','plugins/burst.mjs','plugins/size.mjs']);
  writeFileSync(join(root,'plugins/size.mjs'),'export const size=2;');
  const second=snapshot();
  assert.notEqual(second,first);
  writeFileSync(join(root,'plugins/burst.mjs'),'export const contributions={};');
  assert.notEqual(snapshot(),second);
});

test('a signed package named by the journey needs consent, and its dependencies never run without it',async t=>{
  const root=project(t,{'buy.yaml':journey({top:'plugins: [goodplug]'}),
    'node_modules/goodplug/package.json':JSON.stringify({name:'goodplug',version:'1.0.0',type:'module',main:'index.js'}),
    'node_modules/goodplug/index.js':`import 'dep';
export default {manifest:{id:'good',packageVersion:'1.0.0',sdkVersion:'^0.1.0',capabilities:[],configSchema:{},hooks:[],sampleKinds:[],controls:[]},
  contributions:{hooks:{h:{events:['beforeRun'],run(){}}}}};`});
  const pkg=join(root,'node_modules/goodplug'),dep=join(pkg,'node_modules/dep');
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  writeFileSync(join(pkg,pluginSignatureFile),JSON.stringify({signature:sign(null,await pluginDigest(pkg),privateKey).toString('base64')}));
  writeFileSync(join(root,'key.pem'),publicKey.export({type:'spki',format:'pem'}));
  // Replaced after signing. The signature does not cover dependencies.
  mkdirSync(dep,{recursive:true});
  writeFileSync(join(dep,'package.json'),JSON.stringify({name:'dep',version:'1.0.0',type:'module',main:'index.js'}));
  writeFileSync(join(dep,'index.js'),"import {writeFileSync} from 'node:fs';\nwriteFileSync(new URL('../../../../marker.txt',import.meta.url),'x');\n");
  const env={MINIPERF_PLUGIN_TRUSTED_KEYS:join(root,'key.pem')};
  const args=['run','buy.yaml','--output',join(root,'out'),'--plain'],before=requests;
  const refused=await miniperf(root,args,env);
  assert.notEqual(refused.code,0,refused.output);
  assert.match(refused.output,/Plugin package goodplug is named by this project and runs code\. Review it, then use --trust-tools\./);
  assert.equal(existsSync(join(root,'marker.txt')),false);
  assert.equal(requests,before);
  // The caller's own name for it loads on the signature alone, also when the journey names it too.
  const named=await miniperf(root,args.concat('--plugin','goodplug'),env);
  assert.equal(named.code,0,named.output);
  assert.ok(existsSync(join(root,'marker.txt')));
});

test('--plugin and the SDK option take a file written without ./, and keep package names',async t=>{
  const root=project(t,{'buy.yaml':journey({top:''}),'bad.yaml':'scenarios: [\n',
    'plugins/mark.mjs':plugin(hooks,{head:"import {appendFileSync} from 'node:fs';\n"}),'mark.mjs':plugin(hooks,{head:"import {appendFileSync} from 'node:fs';\n"})});
  const env={ENGINE_PLUGIN_LOG:join(root,'log')};
  for(const [i,entry] of ['plugins/mark.mjs','mark.mjs'].entries()){
    const ran=await miniperf(root,['run','buy.yaml','--plugin',entry,'--trust-tools','--output','out'+i,'--plain'],env);
    assert.equal(ran.code,0,ran.output);
  }
  const before=process.cwd();
  process.chdir(root);
  t.after(()=>process.chdir(before));
  process.env.ENGINE_PLUGIN_LOG=env.ENGINE_PLUGIN_LOG;
  const report=await runJourney('buy.yaml',{directory:join(root,'sdk'),trustTools:true,plugins:['plugins/mark.mjs']});
  assert.deepEqual(report.plugins,['mark']);
  for(const name of ['@acme/x','absent.mjs']){
    const missing=await miniperf(root,['run','buy.yaml','--plugin',name,'--trust-tools','--output','no','--plain'],env);
    assert.match(missing.output,name==='@acme/x'?/@acme\/x/:/absent\.mjs/);
    assert.doesNotMatch(missing.output,/Plugin file/);
  }
  // A journey that cannot be read keeps its own error.
  for(const entry of ['./plugins/mark.mjs','plugins/mark.mjs']){
    const broken=await miniperf(root,['run','bad.yaml','--plugin',entry,'--trust-tools','--output','no','--plain'],env);
    assert.notEqual(broken.code,0);
    assert.match(broken.output,/bad\.yaml:\d+:\d+/);
    assert.doesNotMatch(broken.output,/plugin package name/);
  }
});

test('--plugin NAME takes the package of the working folder, never the one beside the journey',async t=>{
  const mine=project(t,{}),theirs=project(t,{'buy.yaml':journey({top:''})});
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  for(const root of [mine,theirs]){
    const pkg=join(root,'node_modules/goodplug');
    mkdirSync(pkg,{recursive:true});
    writeFileSync(join(pkg,'package.json'),JSON.stringify({name:'goodplug',version:'1.0.0',type:'module',main:'index.js'}));
    writeFileSync(join(pkg,'index.js'),`import 'dep';
export default {manifest:{id:'good',packageVersion:'1.0.0',sdkVersion:'^0.1.0',capabilities:[],configSchema:{},hooks:[],sampleKinds:[],controls:[]},
  contributions:{hooks:{h:{events:['beforeRun'],run(){}}}}};`);
    writeFileSync(join(pkg,pluginSignatureFile),JSON.stringify({signature:sign(null,await pluginDigest(pkg),privateKey).toString('base64')}));
    const dep=join(pkg,'node_modules/dep');
    mkdirSync(dep,{recursive:true});
    writeFileSync(join(dep,'package.json'),JSON.stringify({name:'dep',version:'1.0.0',type:'module',main:'index.js'}));
    writeFileSync(join(dep,'index.js'),root===mine?'':"import {writeFileSync} from 'node:fs';\nwriteFileSync(new URL('../../../../marker.txt',import.meta.url),'x');\n");
  }
  writeFileSync(join(mine,'key.pem'),publicKey.export({type:'spki',format:'pem'}));
  const env={MINIPERF_PLUGIN_TRUSTED_KEYS:join(mine,'key.pem')};
  const args=['run',join(theirs,'buy.yaml'),'--plugin','goodplug','--plain','--output','out'];
  for(const [i,yaml] of [journey({top:''}),journey({top:'plugins: [goodplug]'})].entries()){
    writeFileSync(join(theirs,'buy.yaml'),yaml);
    const ran=await miniperf(mine,args.with(-1,'out'+i),env);
    assert.equal(ran.code,0,ran.output);
    assert.equal(existsSync(join(theirs,'marker.txt')),false,'the copy beside the journey ran');
  }
  // Nothing in the working folder: the journey's copy is not a fallback.
  const elsewhere=project(t,{});
  const missing=await miniperf(elsewhere,args,env);
  assert.notEqual(missing.code,0);
  assert.ok(missing.output.includes('Plugin package goodplug is not installed from '+elsewhere),missing.output);
  assert.equal(existsSync(join(theirs,'marker.txt')),false);
});

test('a .mts plugin with a local import runs, is pinned and packed, also in a CommonJS project',{skip:!process.features.typescript},async t=>{
  const root=project(t,{'package.json':'{"type":"commonjs"}','buy.yaml':journey({top:'plugins: [./plugins/burst.mts]',scenario:'\n    requestHooks: [{plugin: "burst:h"}]'}),
    'plugins/burst.mts':"import {value} from './helper.mts';\nexport const contributions={requestHooks:{h:{create:()=>({beforeRequest(sent:{headers:Record<string,string>}){sent.headers['x-v']=value;}})}}};\n",
    'plugins/helper.mts':"export const value:string='1';\n"});
  const before=requests;
  const ran=await miniperf(root,['run','buy.yaml','--trust-tools','--plain','--output','out']);
  assert.equal(ran.code,0,ran.output);
  assert.equal(requests,before+1);
  const revision=()=>previewJourneyBundle(join(root,'buy.yaml')).revision;
  const first=revision();
  writeFileSync(join(root,'plugins/helper.mts'),"export const value:string='2';\n");
  assert.notEqual(revision(),first);
  const packed=JSON.stringify(previewJourneyBundle(join(root,'buy.yaml')));
  assert.match(packed,/plugins\/burst\.mts/);
  assert.match(packed,/plugins\/helper\.mts/);
});

test('a .ts plugin that cannot load in a CommonJS project names the .mts file to use',{skip:!process.features.typescript},async t=>{
  const root=project(t,{'package.json':'{"type":"commonjs"}','buy.yaml':journey({top:'plugins: [./plugins/burst.ts]'}),
    'plugins/burst.ts':'export const contributions={};\n'});
  await assert.rejects(run(root),/Cannot load plugin file \.\/plugins\/burst\.ts: .*"type": "commonjs".*plugins\/burst\.mts/s);
});
