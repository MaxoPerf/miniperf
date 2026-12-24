// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseProject,countSteps} from '../dist/journey/project.js';
import {checkProject} from '../dist/journey/engine.js';
import {protocolRequest} from '../dist/journey/protocols.js';

const parse=step=>parseProject(JSON.stringify({baseURL:'https://shop.test',tools:{shop:'./shop.mjs'},execution:[{scenario:'shop'}],
  scenarios:{shop:{steps:[step]}}}),'shop.yaml');
const kinds=plan=>{
  const found=[];
  countSteps(plan.steps,(_row,kind)=>found.push(kind));
  return found;
};
// Parsing reports a problem or throws, and the check before a run throws for the rest.
const refusal=step=>{
  try{
    const bundle=parse(step);
    if(bundle.problems.length)return bundle.problems.map(problem=>problem.message??problem).join('\n');
    checkProject(bundle,{workers:1,trustTools:true});
  }catch(error){return error.message;}
  return 'accepted';
};

const open=[{go:'/a'}],opened=[{go:'https://shop.test/a'}];
const target={css:'#a',timeout:'1s'};
// name: value written in the project. Every one of these keeps its value.
const browser={
  go:{url:'/a'},reload:true,back:true,forward:true,openWindow:'/b',closeWindow:true,switchWindow:1,switchFrame:'#frame',maximizeWindow:true,resizeWindow:{width:640,height:480},
  click:target,doubleClick:target,contextClick:target,mouseDown:target,mouseUp:target,mouseOver:target,mouseOut:target,hover:target,
  check:target,uncheck:target,submit:target,scroll:target,type:{css:'#a',value:'x'},typeSecret:{css:'#a',value:'x'},keys:{css:'#a',key:'Enter'},press:{css:'#a',key:'Enter'},
  select:{css:'#a',option:['s','l']},upload:{css:'#a',files:['a.txt','b.txt']},drag:{source:'#a',target:'#b'},editContent:{css:'#a',value:'x'},
  dialog:{mode:'accept',prompt:'Ada'},download:{css:'#a',file:'a.txt'},screenshot:{path:'a.png',fullPage:true},wait:{css:'#a',condition:'present'},
  waitFor:{css:'#a',condition:'clickable'},pauseFor:'1s',read:target,assertText:{css:'#a',expected:'x'},assertValue:{css:'#a',expected:'x'},
  assertTitle:{expected:'x',match:'contains'},assertPageContains:{text:'x',negate:true},assertEval:{expression:'1'},scriptEval:{code:'1'},storeText:target,
  storeValue:target,storeAttribute:{css:'#a',attribute:'href'},storeTitle:true,storeUrl:true,storeEval:{expression:'1'},storeString:{value:'x'},
  echoString:'x',storeCookie:{name:'c'},setCookie:{name:'c',value:'1'},clearCookies:true,storeStorage:{area:'local',key:'c'},
};
const argumentless=new Set(['reload','back','forward','closeWindow','switchWindow','maximizeWindow','screenshot','clearCookies','storeUrl','storeTitle']);
const kebab=name=>name.replace(/[A-Z]/g,letter=>'-'+letter.toLowerCase());

// feature: stepActions/go stepActions/reload stepActions/back stepActions/forward stepActions/openWindow stepActions/closeWindow
// feature: stepActions/switchWindow stepActions/switchFrame stepActions/maximizeWindow stepActions/resizeWindow stepActions/click stepActions/doubleClick
// feature: stepActions/contextClick stepActions/mouseDown stepActions/mouseUp stepActions/mouseOver stepActions/mouseOut stepActions/hover
// feature: stepActions/check stepActions/uncheck stepActions/submit stepActions/scroll stepActions/type stepActions/typeSecret stepActions/keys
// feature: stepActions/press stepActions/select stepActions/upload stepActions/drag stepActions/editContent stepActions/dialog stepActions/download
// feature: stepActions/screenshot stepActions/wait stepActions/waitFor stepActions/pauseFor stepActions/read stepActions/assertText
// feature: stepActions/assertValue stepActions/assertTitle stepActions/assertPageContains stepActions/assertEval stepActions/scriptEval
// feature: stepActions/storeText stepActions/storeValue stepActions/storeAttribute stepActions/storeTitle stepActions/storeUrl stepActions/storeEval
// feature: stepActions/storeString stepActions/echoString stepActions/storeCookie stepActions/setCookie stepActions/clearCookies
// feature: stepActions/storeStorage
test('every browser action takes both spellings, keeps its arguments and refuses a misspelt or missing one',async t=>{
  for(const [name,value] of Object.entries(browser))await t.test(name,()=>{
    for(const written of new Set([name,kebab(name)])){
      const {plans:[plan],problems}=parse({[written]:value,label:'Step'});
      assert.deepEqual([problems,kinds(plan)],[[],['browser']]);
      assert.deepEqual(plan.steps,[{[name]:name==='go'?{url:'https://shop.test/a'}:value,label:'Step'}]);
    }
    assert.match(refusal({[name]:{selektor:'#a'}}),new RegExp('^Unknown key selektor in '+name+'\\.'));
    if(!argumentless.has(name))assert.match(refusal({[name]:{}}),new RegExp('^'+name+' requires arguments in shop\\.steps\\[0\\]$'));
  });
});

// name: [written step, the step that runs, the kinds of all steps in it, a wrong step, its message]
const ask={maxAttempts:2,timeout:'1s',interval:'1ms'};
const control={
  request:[{request:'/a'},{request:{url:'https://shop.test/a'}},['request'],{request:{url:'/a',metod:'POST'}},/Unknown key metod in request\. Did you mean method/],
  websocket:[{websocket:{url:'/live',send:'x'}},{websocket:{url:'wss://shop.test/live',send:'x'}},['websocket'],{websocket:{url:'wss://shop.test/live',sent:'x'}},/^Invalid websocket step at : Unrecognized key: "sent"$/],
  grpc:[{grpc:{url:'grpc://a:1',proto:'a.proto',method:'a.B/C',message:{}}},,['grpc'],{grpc:{url:'grpc://a:1',proto:'a.proto',method:'Get'}},/^Invalid grpc step at method: Expected package\.Service\/Method$/],
  transaction:[{transaction:'Pay',steps:open},{transaction:'Pay',steps:opened},['transaction','browser'],{transaction:'Pay'},/^steps must be a list$/],
  if:[{if:'1 == 1',then:open,else:[{click:'#a'}]},{if:'1 == 1',then:opened,else:[{click:'#a'}]},['branch','browser','browser'],{if:'1 ==',then:open},/Missing condition operand/],
  repeat:[{repeat:2,steps:open},{repeat:2,steps:opened},['loop','browser'],{repeat:-1,steps:open},/^repeat requires a nonnegative integer$/],
  'for-each':[{'for-each':['a'],as:'x',steps:open},{'for-each':['a'],as:'x',steps:opened},['loop','browser'],{'for-each':['a'],as:'x y',steps:open},/^Invalid loop binding$/],
  while:[{while:{ai:'More?'},...ask,steps:open},{while:{ai:'More?'},...ask,steps:opened},['loop','browser'],{while:{ai:'More?'},steps:open},/integer attempt bound from 1 to 30/],
  switch:[{switch:{ai:'Size?'},cases:{s:open,l:open}},{switch:{ai:'Size?'},cases:{s:opened,l:opened}},['choice','browser','browser'],
    {switch:{ai:'Size?'},cases:{s:open}},/2 to 100 unique safe labels/],
  decide:[{decide:{ai:'Size?',choices:['s','l']},save:'size'},,['decision'],{decide:{ai:'Size?',choices:['s','l']}},/valid save destination/],
  call:[{call:'shop.price',with:{a:1},save:'b'},,['call'],{call:''},/call requires a namespace\.method in shop\.steps\[0\]/],
  plugin:[{plugin:'store:publish',with:{a:1}},,['plugin'],{plugin:5},/plugin requires a PLUGIN_ID:NAME/],
  ai:[{ai:'The cart is empty'},,['ai'],{ai:{mode:'runtime',action:'fly',instruction:'x'}},/Expected runtime action act, assert, type or read/],
  assert:[{assert:'${stock} > 2'},,['assert'],{assert:'${stock} >'},/Missing condition operand/],
  resetVariables:[{'reset-variables':['a']},{resetVariables:['a']},['resetVariables'],{resetVariables:['a b']},/list of plain variable names/],
};

// feature: stepActions/request stepActions/websocket stepActions/grpc stepActions/transaction stepActions/if stepActions/repeat stepActions/for-each
// feature: stepActions/while stepActions/switch stepActions/decide stepActions/call stepActions/plugin stepActions/ai stepActions/assert stepActions/resetVariables
test('every control, protocol and AI step parses to the step that runs and refuses a wrong one',async t=>{
  for(const [name,[written,expected=written,kind,wrong,message]] of Object.entries(control))await t.test(name,async()=>{
    const {plans:[plan],problems}=parse(written);
    assert.deepEqual([problems,plan.steps,kinds(plan)],[[],[expected],kind]);
    // Protocol fields are first checked when the step runs, before it connects.
    if(wrong[name]?.url&&name!=='request')await assert.rejects(protocolRequest(name,wrong[name],{signal:t.signal}),{message});
    else assert.match(refusal(wrong),message);
  });
});

test('a step has exactly one known action',()=>{
  assert.match(refusal({clik:'#a'}),/^Expected exactly one step action in shop\.steps\[0\]$/);
  assert.match(refusal({click:'#a',type:{css:'#a',value:'x'}}),/type conflicts with click/);
});
