// tier: unit
import {after,test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {parse,stringify} from 'yaml';
import {compileJourney} from '@maxoperf/miniperf';
import {loadPlugins} from '../dist/plugins.js';
import {apiNativePlan} from '../dist/journey/api-native-plan.js';
import {loadRecordedResponses} from '../dist/journey/deterministic-replay.js';
import {pluginRefs} from '../dist/journey/engine-parts.js';
import {describePins,hashBytes,saveSnapshot} from '../dist/journey/flow-storage.js';
import {composeHeaders,headerLayers} from '../dist/journey/header-rules.js';
import {lifecycle,validateHooks} from '../dist/journey/hooks.js';
import {resolveMonitors} from '../dist/journey/monitors.js';
import {parseThinkTime} from '../dist/journey/pacing.js';
import {browserConfiguration,parseProject} from '../dist/journey/project.js';
import {runtimeGate} from '../dist/journey/runtime-sampling.js';
import {runtimeTools} from '../dist/journey/runtime-tools.js';
import {toolCatalog} from '../dist/journey/tool-catalog.js';
import {toolPins} from '../dist/journey/tool-pins.js';
import {createTools} from '../dist/journey/tools.js';
import {compiledTwin} from '../dist/journey/twin.js';
import {assign,createVariables} from '../dist/journey/variables.js';
import {validate} from '../dist/schemas/index.js';

// Every row gives a project, the value that MiniPerf takes from it and a project that it refuses.
const root=mkdtempSync(join(tmpdir(),'journey-keys-')),dir=join(root,'project'),file=join(dir,'shop.yaml');
after(()=>rmSync(root,{recursive:true,force:true}));
const files={
  'guide.md':'Use the green theme.',
  'pages.yaml':'elements: {buy: {css: "#buy"}}',
  'flows/pay.yaml':'steps: [{request: "https://a.test/pay"}]',
  'cost.mjs':'export const price=({sku})=>sku+"-10";export const slow=()=>new Promise(done=>setTimeout(done,300));'+
    'export class Cart{constructor(page){this.page=page} count(){return this.page.items}}',
  'stock.mjs':'export {}','stock.py':'','bin/python':'',
  'plugins/burst.mjs':'export const contributions={schedulers:{wave:{create:()=>({admit:async()=>true})}}};',
  'node_modules/cart/package.json':'{"name":"cart","version":"1.0.0","type":"module","exports":"./main.js"}',
  'node_modules/cart/main.js':'export const total=()=>42;',
};
for(const [name,text] of Object.entries(files)){
  mkdirSync(dirname(join(dir,name)),{recursive:true});
  writeFileSync(join(dir,name),text);
}
writeFileSync(join(root,'outside.mjs'),'export const price=()=>1;');

const url='https://a.test/',get={request:{url}},ai=(extra={})=>({ai:{instruction:'Buy the book',...extra}});
const top=(extra,steps=[get],row)=>({version:1,...extra,...(row&&{execution:[{scenario:'shop',...row}]}),scenarios:{shop:{steps}}});
const scenario=(extra,steps=[get],project={})=>({version:1,...project,scenarios:{shop:{...extra,steps}}});
const row=(extra,steps)=>top({},steps,extra);
const load=project=>parseProject(stringify(project),file);
const plan=project=>load(project).plans[0];
const pace=key=>project=>plan(project).pacing[key];
const resolution=key=>project=>plan(project).resolution[0][key];
const guidance=project=>plan(project).resolution[0].guidance.map(item=>item.text);
const variables=(project,profile)=>createVariables(load(project).project,dir,{profile});
const scope=project=>variables(project).user(1,plan(project).scenario)(1);
const lifetime=project=>{
  const user=variables(project).user(1,plan(project).scenario);
  assign(user(1),'cart',5);
  return user(2).cart;
};
const headers=project=>{
  const {project:all}=load(project),owners=[all,all.scenarios.shop];
  const layers=headerLayers(owners.map(owner=>owner.headers),owners.map(owner=>Object.entries(owner.headerRules??{})));
  return Object.fromEntries([...composeHeaders(layers,new URL(url+'api/1'),true).values()].map(({name,value})=>[name,value]));
};
const hooks=(pick,place)=>async project=>{
  const {project:all}=load(project),seen=[],signal=new AbortController().signal,source=pick(all);
  validateHooks(source,place);
  const events=lifecycle(all,signal,{call:async(name,args)=>{seen.push(name+' '+args.at);}},undefined,()=>({}),()=>({}));
  const work=async()=>{seen.push('work');};
  await (place==='project'?events.phase('Request',work):events.local(source,place,work));
  return seen;
};
const refs=project=>pluginRefs(load(project));
const plugged=project=>plan(project)&&validate('journey-project','1.35.0',project);
const wired=(kind,path)=>[{kind,path,ref:{plugin:'burst:wave',with:{size:2}}}],part={plugin:'burst:wave',with:{size:2}};

// The compiler answers with these actions. The result is what it was asked and what it may lock.
const compiled=(actions,read)=>async project=>{
  writeFileSync(file,stringify(project));
  rmSync(join(dir,'shop.lock.yaml'),{force:true});
  const asked=[];
  await compileJourney(file,{signal:AbortSignal.timeout(10000),provider:{async compile(instruction,_access,_page,sequence){
    asked.push({instruction,sequence});
    return structuredClone(actions);
  }}});
  return read(asked[0],parse(readFileSync(join(dir,'shop.lock.yaml'),'utf8')).scenarios.shop.steps[0].actions);
};
const typed=(css,value)=>({type:{css,value}}),asks=pattern=>({instruction})=>pattern.exec(instruction)?.[0];

const call=(name,args={},context={})=>async project=>{
  const tools=createTools(load(project).project,dir,new AbortController().signal);
  try{return await tools.call(name,args,context);}finally{await tools.close();}
};
const tool=(spec,more={})=>top({tools:{shop:spec},...more},[{call:'shop.price'}]);
const listed=key=>project=>toolCatalog(stringify(project)).tools[0][key];
const pinned=project=>Object.keys(toolPins(dir,load(project).project,{},plan(project).steps)).filter(name=>!name.startsWith('@tool/'));
const described=project=>createTools(load(project).project,dir,new AbortController().signal).aiAccess(['shop.price'],{phase:'compile'}).describe();

const recorded=[{method:'GET',url,status:200,headers:{},body:''}],sha256=createHash('sha256').update(JSON.stringify(recorded)).digest('hex');
writeFileSync(join(dir,'shop.recordedResponses.json'),JSON.stringify(recorded));
const pay=files['flows/pay.yaml'];
const pins={'flows/pay.yaml':{sha256:hashBytes(pay),content:pay}},{snapshot}=describePins(pins);
await saveSnapshot(dir,pins);
// The reviewed copy counts, not the file that changed after the review.
const frozen=project=>{
  writeFileSync(join(dir,'flows/pay.yaml'),pay.replace('/pay','/changed'));
  try{return plan(project).steps[0].request.url;}finally{writeFileSync(join(dir,'flows/pay.yaml'),pay);}
};
const native=extra=>({version:1,...extra,execution:[{scenario:'shop',executor:'http',iterations:1}],scenarios:{shop:{steps:[{id:'a',request:{url,status:200}}]}}});

const projectKeys={
  ai:[resolution('mode'),top({ai:{mode:'runtime'}},[ai()]),'runtime',top({ai:{mode:'often'}},[ai()]),/mode/],
  baseURL:[p=>plan(p).steps[0].request.url,top({baseURL:'https://b.test'},[{request:'/cart'}]),'https://b.test/cart',
    top({baseURL:'https://b.test/shop'}),/baseURL must not have a path/],
  browser:[p=>plan(p).browsers,top({browser:'firefox'}),['firefox'],top({browser:'phantom'}),/browser/i],
  config:[p=>variables(p).config,top({config:{host:'a',url:'https://${config.host}'}}),{host:'a',url:'https://a'},top({config:['a']}),/config must be a mapping/],
  datasets:[p=>scope(p).data.books,top({datasets:{books:{rows:[{id:7}]}}}),{id:7},
    top({datasets:{books:{rows:[{id:7}],generate:{id:1}}}}),/Invalid dataset declaration: books/],
  directives:[guidance,top({directives:['Prefer the main menu']},[ai()]),['Prefer the main menu'],top({directives:[{file:'gone.md'}]},[ai()]),/gone\.md/],
  driverVersion:[p=>apiNativePlan(stringify(p)).driverVersion,native({driverVersion:'1.2.3'}),'1.2.3',native({driverVersion:'latest'}),/driverVersion must be an exact version/],
  execution:[p=>load(p).plans.map(({name,concurrency})=>[name,concurrency]),{...top({}),execution:[{scenario:'shop',concurrency:2},{scenario:'shop'}]},
    [['shop',2],['shop',1]],{...top({}),execution:{scenario:'shop'}},/execution must be a list/],
  headerRules:[headers,top({headerRules:{'https://a.test/api':{'x-key':'1'},'https://b.test':{'x-key':'2'}}}),{'x-key':'1'},
    top({headerRules:{'a.test':{'x-key':'1'}}}),/headerRules keys must be an HTTP\(S\) origin/],
  headers:[headers,top({headers:{'X-Shop':'1'}}),{'x-shop':'1'},top({headers:{'X-Shop':['1']}}),/Expected a string header/],
  hooks:[hooks(all=>all.hooks,'project'),top({hooks:{beforeRequest:[{call:'log.add',with:{at:'${hook.event}'}}],afterRequest:[{call:'log.add',with:{at:'end'}}]}}),
    ['log.add beforeRequest','work','log.add end'],top({hooks:{beforeSale:[]}}),/unsupported option beforeSale/],
  instructions:[guidance,top({instructions:['guide.md']},[ai()]),['Use the green theme.'],top({instructions:['gone.md']},[ai()]),/gone\.md/],
  mcp:[listed('source'),tool({mcp:'store'},{mcp:{servers:{store:{command:'node'}}}}),'mcp-stdio',tool({mcp:'store'},{mcp:{servers:{}}}),/Cannot inspect tools/],
  monitors:[p=>resolveMonitors(load(p).monitors,{}).command[0].metric,top({monitors:{command:[{label:'queue',metric:'depth',command:['true']}]}}),'depth',
    top({monitors:{module:'monitoring'}}),/monitors: unsupported option module/],
  name:[p=>[load(p).project.name,...plugged(p)],top({name:'Book shop'}),['Book shop'],top({name:''}),undefined,'/name must NOT have fewer than 1 characters'],
  outputs:[refs,top({outputs:[part]}),wired('listeners','outputs[0]'),top({outputs:[{plugin:'burst'}]}),/outputs\[0\].*expected \{plugin: "id:name"/],
  pages:[p=>plan(p).steps[0].click,top({pages:{shop:'pages.yaml'}},[{click:'shop.buy'}]),{css:'#buy'},top({pages:{shop:'gone.yaml'}},[{click:'shop.buy'}]),/gone\.yaml|page/i],
  plugins:[async p=>[...(await loadPlugins({projectDir:dir,packages:[],files:load(p).project.plugins.map(name=>
    ({name,load:async()=>{const {contributions}=await import(join(dir,name));
      return {manifest:{id:'burst',packageVersion:'0.0.0',sdkVersion:'^0.1.0',configSchema:{type:'object'},hooks:[],sampleKinds:[],controls:[],capabilities:[]},contributions};}}))})).registry.schedulers.keys()].filter(name=>name.startsWith('burst')),
    top({plugins:['./plugins/burst.mjs']}),['burst:wave'],top({plugins:'./plugins/burst.mjs'}),/plugins.*expected a list/],
  profiles:[p=>variables(p,'eu').config,top({config:{region:'us',port:1},profiles:{eu:{region:'eu'}}}),{region:'eu',port:1},
    top({profiles:{us:{region:'us'}}}),/Unknown profile: eu/],
  reporting:[p=>load(p).criteria.map(({subject,condition,threshold})=>[subject,condition,threshold]),
    top({reporting:[{module:'passfail',criteria:['hits<3']}]}),[['hits','<','3']],top({reporting:[{module:'passfail',criteria:['hits near 3']}]}),/Journey criterion 1: invalid criterion/],
  scenarios:[p=>load(p).plans.map(({name})=>name),{scenarios:{a:{steps:[get]},b:{steps:[get]}}},['a','b'],{scenarios:[]},/scenarios must be a mapping/],
  tools:[call('shop.price',{sku:'a'}),tool('cost.mjs'),'a-10',tool({module:'cost.mjs',package:'cart'}),/Invalid or missing tool shop/],
  variables:[p=>scope(p).cart,top({variables:{cart:3}}),3,top({variables:{data:3}}),/Reserved scope: data/],
  variablesLifetime:[lifetime,top({variables:{cart:0},variablesLifetime:'virtualUser'}),5,top({variables:{cart:0},variablesLifetime:'forever'}),/variablesLifetime must be iteration or virtualUser/],
  version:[p=>load(p).plans.length,{...top({}),version:1},1,{...top({}),version:2},/Unsupported journey version/],
  workspace:[p=>[resolution('mode')(p),resolution('modeSource')(p)],top({workspace:{ai:{mode:'runtime'}}},[ai()]),['runtime','workspace'],top({workspace:{mode:'runtime'}}),/workspace: unsupported option mode/],
};

const executionKeys={
  arrivalRate:[pace('arrivalRate'),row({arrivalRate:0.5}),0.5,row({arrivalRate:0}),/arrivalRate must be a positive number/],
  browser:[p=>plan(p).browsers,row({browser:'webkit'}),['webkit'],row({browser:'phantom'}),/browser/i],
  concurrency:[p=>plan(p).concurrency,row({concurrency:4}),4,row({concurrency:10001}),/concurrency must be between 1 and 10000/],
  driver:[p=>plan(p).driver,row({executor:'http',driver:'k6',iterations:1}),'k6',row({driver:'curl'}),/Unsupported journey driver/],
  duration:[pace('durationMs'),row({duration:'1m30s',rampUp:'10s'}),90000,row({duration:'5s',rampUp:'10s'}),/Invalid total duration for ramp-up/],
  executor:[p=>plan(p).executor,row({executor:'http'}),'http',row({executor:'siege'}),/external executors/],
  holdFor:[pace('durationMs'),row({holdFor:'20s',rampUp:'10s'}),30000,row({holdFor:'20s',duration:'30s'}),/Choose duration \(total\) or holdFor/],
  initialConcurrency:[pace('initialConcurrency'),row({initialConcurrency:2,concurrency:5,duration:'1s'}),2,row({initialConcurrency:6,concurrency:5,duration:'1s'}),/initialConcurrency requires/],
  iterations:[pace('iterations'),row({iterations:3}),3,row({iterations:0}),/iterations must be a positive integer/],
  rampUp:[pace('rampMs'),row({rampUp:'1500ms'}),1500,row({rampUp:'soon'}),/Invalid duration for rampUp/],
  rampWorkers:[pace('rampWorkers'),row({executor:'http',concurrency:4,rampUp:'1s',rampWorkers:2}),2,row({executor:'http',concurrency:4,rampWorkers:2}),/rampWorkers requires/],
  scenario:[p=>load(p).plans.map(({name})=>name),{execution:[{scenario:'b'}],scenarios:{a:{steps:[get]},b:{steps:[get]}}},['b'],row({scenario:'gone'}),/execution uses 'gone'/],
  scheduler:[refs,row({duration:'1s',scheduler:part}),wired('schedulers','execution[0].scheduler'),row({scheduler:part}),/A scheduler needs a duration/],
};

const scenarioKeys={
  ai:[p=>[resolution('mode')(p),resolution('modeSource')(p)],scenario({ai:{mode:'compiled'}},[ai()],{ai:{mode:'runtime'}}),['compiled','scenario'],scenario({ai:{mode:'often'}},[ai()]),/mode/],
  browser:[p=>browserConfiguration(p,plan(p).scenario),scenario({browser:{name:'webkit',timeout:'2s'}},[get],{browser:{name:'firefox',locale:'de'}}),{name:'webkit',options:{timeout:'2s',locale:'de'}},
    scenario({browser:'phantom'}),/browser/i],
  browsers:[p=>plan(p).browsers,scenario({browsers:['chrome','firefox']}),['chrome','firefox'],scenario({browsers:['edge','msedge']}),/Expected distinct browser names/],
  directives:[guidance,scenario({directives:['Then this']},[ai()],{directives:['First this']}),['First this','Then this'],scenario({directives:[{file:'gone.md'}]},[ai()]),/gone\.md/],
  flowSnapshot:[frozen,scenario({flowSnapshot:snapshot},[{use:'pay'}]),'https://a.test/pay',scenario({flowSnapshot:'0'.repeat(64)},[{use:'pay'}]),/snapshot/i],
  headerRules:[headers,scenario({headerRules:{'https://a.test/api':{'x-key':'3'}}},[get],{headerRules:{'https://a.test':{'x-key':'1','x-all':'2'}}}),{'x-key':'3','x-all':'2'},
    scenario({headerRules:{'https://a.test/?q':{'x-key':'1'}}}),/headerRules keys must be an HTTP\(S\) origin/],
  headers:[headers,scenario({headers:{'x-shop':'2'}},[get],{headers:{'X-Shop':'1','x-all':'1'}}),{'x-shop':'2','x-all':'1'},scenario({headers:{'x-shop':{a:1}}}),/Expected a string header/],
  hooks:[hooks(all=>all.scenarios.shop.hooks,'scenario'),scenario({hooks:{before:[{call:'log.add',with:{at:'${hook.scope}'}}],after:[{call:'log.add',with:{at:'end'}}]}}),
    ['log.add scenario','work','log.add end'],scenario({hooks:{beforeEach:[]}}),/unsupported option beforeEach/],
  instructions:[guidance,scenario({instructions:['guide.md']},[ai()]),['Use the green theme.'],scenario({instructions:['../outside.mjs']},[ai()]),/outside|workspace|project/i],
  load:[p=>load(p).plans.map(({executor,mixed,concurrency})=>[executor,mixed,concurrency]),scenario({load:{protocolVus:3,browserVus:1}}),[['http','protocol',3],['journey','browser',1]],
    scenario({load:{protocolVus:0}}),/load needs protocolVus or browserVus above 0/],
  recordedResponses:[p=>load(p)&&loadRecordedResponses(file,stringify(p)),scenario({recordedResponses:{sha256,count:1}}),recorded,
    scenario({recordedResponses:{sha256:'0'.repeat(64),count:1}}),/do not match the project/],
  requestHooks:[refs,scenario({requestHooks:[part]}),wired('requestHooks','scenarios.shop.requestHooks[0]'),scenario({requestHooks:part}),/requestHooks.*expected a list/],
  runtimeAi:[p=>{const gate=runtimeGate(plan(p).scenario.runtimeAi);return [1,2,3].map(user=>gate.sampled(user,1)).concat(plugged(p));},
    scenario({runtimeAi:{sampling:{strategy:'cohort',users:2}}}),[true,true,false],scenario({runtimeAi:{sampling:{strategy:'some'}}}),undefined,/strategy/],
  steps:[p=>plan(p).steps.map(step=>step.id),scenario({},[{id:'a',...get},{id:'b',...get}]),['a','b'],{scenarios:{shop:{}}},/shop\.steps must be a list/],
  thinkTime:[p=>parseThinkTime(plan(p).scenario,'shop'),scenario({thinkTime:'250ms'}),250,scenario({thinkTime:'soon'}),/think/i],
  transport:[refs,scenario({transport:part}),wired('transports','scenarios.shop.transport'),scenario({transport:{plugin:'burst:wave',size:2}}),/unsupported option size/],
  variables:[p=>scope(p).cart,scenario({variables:{cart:4}},[get],{variables:{cart:3}}),4,scenario({variables:{shared:{a:1}}}),/Declare shared variables at project level/],
  variablesLifetime:[lifetime,scenario({variables:{cart:0},variablesLifetime:'iteration'},[get],{variablesLifetime:'virtualUser'}),0,
    scenario({variablesLifetime:'forever'}),/variablesLifetime must be iteration or virtualUser/],
};

const click={click:{css:'#buy'}},check={assertText:{css:'#sum',expected:'1'}};
const inline=p=>compiledTwin(plan(p).steps[0].ai,undefined,undefined,'shop')?.map(({action})=>action);
const step=(extra,more)=>top(more,[ai(extra)]);
const aiKeys={
  action:[compiled([click,check],({sequence})=>sequence),step({instruction:'Buy and see 1 in #sum',action:['click','assertText']}),['click','assertText'],
    step({instruction:'Buy and see 1 in #sum',action:['assertText','click']}),/action sequence|order|invalid/i],
  ai_fallback:[resolution('aiFallback'),step({ai_fallback:false}),false,step({ai_fallback:'no'}),/Invalid ai_fallback/],
  allow:[resolution('allow'),row({executor:'http'},[ai({allow:{origins:['https://a.test'],methods:['GET']}})]),{origins:['https://a.test'],methods:['GET']},
    row({executor:'http'},[ai({allow:{origins:['*'],methods:['GET']}})]),undefined,/allow\/origins/],
  compiled:[inline,step({compiled:[click,check]}),[click,check],step({compiled:{explode:'#buy'}}),/expected one supported browser action/],
  data:[compiled([typed('#name','Grace')],asks(/synthetic public test data/)),step({data:'synthetic'}),'synthetic public test data',
    step({data:'real'}),/ai\.data must be synthetic/],
  directives:[compiled([click],asks(/Use the menu/)),step({directives:['Use the menu']}),'Use the menu',step({directives:['']}),/directive|guidance/i],
  formInputs:[compiled([typed('#name','__MINIPERF_LOCAL_INPUT__')],({instruction},actions)=>[actions,instruction.includes('Ada')]),step({formInputs:{'#name':'Ada'}}),[[typed('#name','Ada')],false],
    step({formInputs:{'#name':'Ada','#city':'Rome'}}),/formInputs pair must be typed exactly once/],
  heal:[resolution('heal'),step({heal:{max_attempts:2,confidence:0.9,review_diff:false}}),{maxAttempts:2,confidence:0.9,reviewDiff:false},step({heal:'sometimes'}),/Invalid heal/],
  input:[inline,step({action:'type',input:'Ada',compiled:typed('#name','Ada')}),[typed('#name','Ada')],step({action:'type',input:'Bob',compiled:typed('#name','Ada')}),/must type the same input/],
  instruction:[compiled([click],asks(/Reserve it$/)),step({instruction:'Reserve it'}),'Reserve it',step({instruction:' '}),/instruction/],
  instructions:[compiled([click],asks(/Use the green theme\./)),step({instructions:['guide.md']}),'Use the green theme.',step({instructions:['gone.md']}),/gone\.md/],
  mode:[p=>[resolution('mode')(p),resolution('modeSource')(p)],step({mode:'runtime'}),['runtime','ai'],step({mode:'often'}),/mode/],
  tools:[p=>runtimeTools(plan(p).steps[0].ai.tools),step({mode:'runtime',tools:['shop.price',{call:'shop.stock',with:{id:1}}]}),
    {optional:['shop.price'],required:[{call:'shop.stock',with:{id:1}}],names:['shop.price','shop.stock']},step({mode:'runtime',tools:[{call:'stock'}]}),/Invalid runtime lookup/],
};

const toolKeys={
  args:[pinned,tool({command:'node',args:['stock.mjs']}),['stock.mjs'],tool({command:'node',args:['../outside.mjs']}),/Cannot pin tool shop/],
  class:[call('shop.count',{},{page:{items:3}}),tool({module:'cost.mjs',class:'Cart',inject:['page']}),3,tool({module:'cost.mjs',class:'Basket',inject:['page']}),/Missing page class/],
  command:[pinned,tool({command:'./stock.mjs'}),['stock.mjs'],tool({command:'../outside.mjs'}),/Cannot pin tool shop/],
  description:[described,tool({module:'cost.mjs',description:'Prices',functions:{price:{ai:true}}}),[{name:'shop.price',description:'Prices'}],tool({module:'cost.mjs',description:7,functions:{price:{ai:true}}}),/AI tool access denied/],
  functions:[call('shop.price',{sku:'b'}),tool({module:'cost.mjs',functions:{price:{}}}),'b-10',tool({module:'cost.mjs',functions:{slow:{}}}),/Undeclared tool shop\.price/],
  headers:[listed('effects'),tool({http:url,headers:{'x-key':'1'}}),['http-request','configured-headers'],tool({module:'cost.mjs',headers:{'x-key':'1'}}),/Cannot inspect tools/],
  http:[listed('source'),tool({http:url}),'http',tool({http:'a.test'}),/Cannot inspect tools/],
  inject:[call('shop.count',{},{page:{items:5}}),tool({module:'cost.mjs',class:'Cart',inject:['page']}),5,tool({module:'cost.mjs',class:'Cart',inject:['browser']}),/Invalid or missing tool shop/],
  interpreter:[pinned,tool({python:'stock.py',interpreter:'./bin/python'}),['bin/python','stock.py'],tool({python:'stock.py',interpreter:'../outside.mjs'}),/Cannot pin tool shop/],
  mcp:[listed('effects'),tool({mcp:'store'},{mcp:{servers:{store:{url,headers:{'x-key':'1'}}}}}),['http-request','configured-headers'],tool({mcp:'other'},{mcp:{servers:{store:{url}}}}),/Cannot inspect tools/],
  module:[call('shop.price',{sku:'c'}),tool({module:'cost.mjs'}),'c-10',tool({module:'../outside.mjs'}),/outside workspace/],
  package:[call('shop.total'),tool({package:'cart'}),42,tool({package:'basket'}),/basket|package/],
  python:[pinned,tool({python:'stock.py'}),['stock.py'],tool({python:'../outside.mjs'}),/Cannot pin tool shop/],
  timeoutMs:[p=>call('shop.slow')(p).catch(error=>error.code),tool({module:'cost.mjs',timeoutMs:30}),'timeout',tool({module:'cost.mjs',timeoutMs:0}),undefined,/timeoutMs/],
};

const verify=([read,good,expected,bad,refused,schema])=>async()=>{
  assert.deepEqual(await read(good),expected);
  if(refused)await assert.rejects(async()=>read(bad),refused);
  // These keys are typed by the project schema alone. The parser hands them on.
  else assert.match(validate('journey-project','1.35.0',bad).join('\n'),schema instanceof RegExp?schema:new RegExp(schema));
};
// feature: projectKeys/ai projectKeys/baseURL projectKeys/browser projectKeys/config projectKeys/datasets projectKeys/directives projectKeys/driverVersion projectKeys/execution
// feature: projectKeys/headerRules projectKeys/headers projectKeys/hooks projectKeys/instructions projectKeys/mcp projectKeys/monitors projectKeys/name projectKeys/outputs
// feature: projectKeys/pages projectKeys/plugins projectKeys/profiles projectKeys/reporting projectKeys/scenarios projectKeys/tools projectKeys/variables projectKeys/variablesLifetime
// feature: projectKeys/version projectKeys/workspace
// feature: executionKeys/arrivalRate executionKeys/browser executionKeys/concurrency executionKeys/driver executionKeys/duration executionKeys/executor executionKeys/holdFor executionKeys/initialConcurrency
// feature: executionKeys/iterations executionKeys/rampUp executionKeys/rampWorkers executionKeys/scenario executionKeys/scheduler
// feature: scenarioKeys/ai scenarioKeys/browser scenarioKeys/browsers scenarioKeys/directives scenarioKeys/flowSnapshot scenarioKeys/headerRules scenarioKeys/headers scenarioKeys/hooks
// feature: scenarioKeys/instructions scenarioKeys/load scenarioKeys/recordedResponses scenarioKeys/requestHooks scenarioKeys/runtimeAi scenarioKeys/steps scenarioKeys/thinkTime scenarioKeys/transport
// feature: scenarioKeys/variables scenarioKeys/variablesLifetime
// feature: aiKeys/action aiKeys/ai_fallback aiKeys/allow aiKeys/compiled aiKeys/data aiKeys/directives aiKeys/formInputs aiKeys/heal
// feature: aiKeys/input aiKeys/instruction aiKeys/instructions aiKeys/mode aiKeys/tools
// feature: toolKeys/args toolKeys/class toolKeys/command toolKeys/description toolKeys/functions toolKeys/headers toolKeys/http toolKeys/inject
// feature: toolKeys/interpreter toolKeys/mcp toolKeys/module toolKeys/package toolKeys/python toolKeys/timeoutMs
for(const [area,rows] of Object.entries({projectKeys,executionKeys,scenarioKeys,aiKeys,toolKeys}))
  for(const [key,entry] of Object.entries(rows))test(area+'/'+key,verify(entry));
