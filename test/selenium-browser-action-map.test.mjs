// tier: unit
import assert from 'node:assert/strict';
import test from 'node:test';
import {seleniumScenario,seleniumNativeAction} from '../dist/executors/functional/selenium-actions.js';
import {browserActions} from '../dist/journey/declarations.js';

// Action-by-action parity between the legacy Selenium/WebDriver adapter (TASK-1910) and the native
// browser journey actions (TASK-1936). Every Selenium kind names its native counterpart or a reason.
const q=[{id:'q'}];
const el=type=>({type,locators:q});
const param=(type,p)=>({type,locators:q,param:p});
const cases={
  click:[el('click'),'click'],submit:[el('submit'),'submit'],doubleclick:[el('doubleClick'),'doubleClick'],
  contextclick:[el('contextClick'),'contextClick'],mousedown:[el('mouseDown'),'mouseDown'],mouseup:[el('mouseUp'),'mouseUp'],
  mousemove:[el('mouseMove'),'hover'],mouseover:[el('mouseOver'),'mouseOver'],mouseout:[el('mouseOut'),'mouseOut'],
  go:[{type:'go',param:'http://x/'},'go'],openWindow:[{type:'openWindow',param:'http://x/'},'openWindow'],
  assertTitle:[{type:'assertTitle',param:'T'},'assertTitle'],storeTitle:[{type:'storeTitle',param:'t'},'storeTitle'],
  storeString:[{type:'storeString',param:'s',value:'v'},'storeString'],
  storeText:[param('storeText','t'),'storeText'],storeValue:[param('storeValue','t'),'storeValue'],
  pauseFor:[{type:'pauseFor',param:'1s'},'pauseFor'],type:[param('type','a'),'type'],
  keys:[param('keys','a'),'keys'],select:[param('select','a'),'select'],assertText:[param('assertText','a'),'assertText'],
  assertValue:[param('assertValue','a'),'assertValue'],waitFor:[param('waitFor','visible'),'waitFor'],
  scriptEval:[{type:'scriptEval',param:'1'},'scriptEval'],assertEval:[{type:'assertEval',param:'1'},'assertEval'],
  storeEval:[{type:'storeEval',param:'v',value:'1'},'storeEval'],editContent:[{type:'editContent',param:'x',locators:q},'editContent'],
  drag:[{type:'drag',source:q,target:q},'drag'],switchFrame:[{type:'switchFrame',param:'f'},'switchFrame'],
  switchWindow:[{type:'switchWindow',param:'1'},'switchWindow'],closeWindow:[{type:'closeWindow',param:'1'},'closeWindow'],
  maximizeWindow:[{type:'maximizeWindow'},'maximizeWindow'],resizeWindow:[{type:'resizeWindow',param:'800,600'},'resizeWindow'],
  clearCookies:[{type:'clearCookies'},'clearCookies'],echoString:[{type:'echoString',param:'x'},'echoString'],
  screenshot:[{type:'screenshot'},'screenshot'],
  storeCookie:[{type:'maxoperfVar',param:{op:'storeCookie',cookie:'c',variable:'v'},value:null},'storeCookie'],
  setCookie:[{type:'maxoperfVar',param:{op:'setCookie',cookie:'c',value:'x'},value:null},'setCookie'],
  storeStorage:[{type:'maxoperfVar',param:{op:'storeStorage',area:'local',key:'k',variable:'v'},value:null},'storeStorage'],
  storeUrl:[{type:'maxoperfVar',param:{op:'storeUrl',variable:'v'},value:null},'storeUrl'],
  storeAttribute:[{type:'maxoperfVar',param:{op:'storeAttribute',attribute:'href',locators:q,variable:'v'},value:null},'storeAttribute'],
  assertDialog:[{type:'assertDialog',param:'alert',value:'x'},'dialog'],answerDialog:[{type:'answerDialog',param:'confirm',value:'#Ok'},'dialog'],
  alert:[{type:'alert',param:'OK'},'dialog'],
};
// Selenium-only: host, data and control-flow kinds with no single native browser action.
const seleniumOnly={testData:'native flows own data feeders',hostAssertion:'runtime AI host assertion',reset:'native variable scopes',
  if:'native control actions',loop:'native control actions',foreach:'native eachElement'};
// Native-only browser actions with no WebDriver command in the adapter, and why.
const nativeOnly={press:'Playwright key press (WebDriver keys covers it)',assertPageContains:'native assertion',read:'native snapshot',
  upload:'Playwright file chooser',download:'Playwright download events',check:'checkbox helper',uncheck:'checkbox helper',
  scroll:'Playwright scroll',back:'history navigation',forward:'history navigation',
  reload:'history navigation',wait:'native auto-wait; Selenium uses waitFor'};

test('typeSecret compiles to a native type action flagged secret',()=>{
  const compiled=seleniumScenario({requests:[{actions:[param('typeSecret','pw')]}]}).transactions[0].actions[0];
  assert.equal(compiled.kind,'type');
  assert.equal(compiled.secret,true);
});

test('every Selenium action kind compiles to a kind the production table maps to a native browser action',()=>{
  const native=new Set(browserActions);
  for(const [kind,[action,target]] of Object.entries(cases)){
    const compiled=seleniumScenario({requests:[{actions:[action]}]}).transactions[0].actions[0];
    const mapped=seleniumNativeAction[compiled.kind.toLowerCase()];
    assert.equal(mapped,target,kind+' compiled to '+compiled.kind);
    assert.ok(native.has(mapped),kind+' -> '+mapped);
  }
});

test('the production Selenium-to-native table has no stale or unknown targets',()=>{
  const native=new Set(browserActions);
  for(const [kind,target] of Object.entries(seleniumNativeAction)) assert.ok(native.has(target),kind+' -> '+target);
});

test('every native browser action is either mapped from Selenium or documented as native-only',()=>{
  const mapped=new Set([...Object.values(cases).map(([,target])=>target),'typeSecret']);
  const missing=browserActions.filter(name=>!mapped.has(name)&&!nativeOnly[name]);
  assert.deepEqual(missing,[],'undocumented native actions: add a Selenium mapping or a nativeOnly reason');
  assert.deepEqual(Object.keys(nativeOnly).filter(name=>!browserActions.includes(name)),[],'stale nativeOnly entries');
  assert.ok(Object.keys(seleniumOnly).length>0);
});
