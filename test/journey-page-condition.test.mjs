// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {anyPredicateSchema,predicateSchema,validatePredicate,evaluatePredicate,evaluatePage,describeTest} from '../dist/journey/predicate.js';
import {readCondition,unknownElement,simplest} from '../dist/journey/page-condition.js';
import {publishedPredicate,publishedAnyPredicate} from '../dist/schemas/journey-rule.js';

const signal=new AbortController().signal;
const request={domain:'browser',question:'Is it so?',guidance:[],mode:'compiled',signal};
const rule=(...tests)=>({version:2,domain:'browser',cases:tests.map(test=>({test,value:true}))});
const page={url:'https://shop.example/cart?x=1',title:'Your cart',elements:[
  '[1] button "Accept all cookies"','[2] button "Reject non-essential"','[3] textbox "Email" in "Sign in"','[4] checkbox "Remember me" checked','[5] button "Pay now" disabled']};
const nodes=[
  {role:'button',name:'Accept all cookies',shown:true},{role:'button',name:'Pay now',shown:true,disabled:true},
  {role:'checkbox',name:'Remember me',shown:true,checked:true},{role:'textbox',name:'Email',shown:true,value:'ada@example.com'},
  {role:'button',name:'Close promo',shown:false},{role:'heading',name:'Cart',shown:true,text:'Cart 3 items'},
  {role:'link',name:'Home',shown:true},{role:'link',name:'Help',shown:true},{role:'link',name:'Terms',shown:true}];
const evidence=(more={})=>({domain:'browser',observationId:'1',fresh:true,complete:true,redacted:false,body:'Cart 3 items Order q7',elements:nodes.filter(n=>n.shown),nodes,url:'https://shop.example/cart?x=1',title:'Your cart',...more});
const holds=(...tests)=>evaluatePredicate(rule(...tests),evidence(),'1');

test('a saved predicate of version 1 keeps its meaning and version 2 adds tests; neither reads as the other',()=>{
  const old={version:1,domain:'browser',cases:[{test:{kind:'element',role:'button',name:'Accept all cookies'},value:true}]};
  assert.ok(anyPredicateSchema.safeParse(old).success);
  assert.ok(predicateSchema.safeParse(old).success);
  assert.equal(predicateSchema.safeParse(rule({kind:'element',role:'button',name:'x',not:true})).success,false,'an old reader refuses version 2');
  assert.equal(anyPredicateSchema.safeParse({...old,cases:[{test:{kind:'element',role:'button',name:'x',not:true},value:true}]}).success,false,'version 1 has no negation');
  assert.equal(anyPredicateSchema.safeParse(rule({kind:'count',role:'button',op:'>',n:-1})).success,false);
  assert.equal(anyPredicateSchema.safeParse({...rule({kind:'text',contains:'a'}),domain:'http'}).success,false);
  assert.equal(validatePredicate(rule({kind:'page',field:'url',op:'contains',text:'/cart'}),request).version,2);
  assert.throws(()=>validatePredicate(rule({kind:'page',field:'url',op:'contains',text:'/cart'}),{...request,domain:'http'}));
  assert.equal(publishedPredicate.safeParse(rule({kind:'count',role:'link',op:'>=',n:2})).success,false,'lock 1.5.0 and older refuse version 2');
  assert.ok(publishedAnyPredicate.safeParse(rule({kind:'count',role:'link',op:'>=',n:2})).success,'lock 1.6.0 reads version 2');
  assert.ok(publishedAnyPredicate.safeParse({version:1,domain:'browser',cases:[{test:{kind:'text',contains:'a'},value:true}]}).success);
});

test('every test kind reads the page, with negation',()=>{
  const cases=[
    [{kind:'element',role:'button',name:'Accept all cookies'},true],
    [{kind:'element',role:'button',name:'Accept all cookies',is:'visible',not:true},false],
    [{kind:'element',role:'button',name:'Close promo',is:'visible'},false],
    [{kind:'element',role:'button',name:'Close promo',is:'visible',not:true},true],
    [{kind:'element',role:'button',name:'Close promo',is:'present'},true],
    [{kind:'element',role:'button',name:'Pay now',is:'enabled'},false],
    [{kind:'element',role:'button',name:'Accept all cookies',is:'enabled'},true],
    [{kind:'element',role:'checkbox',name:'Remember me',is:'checked'},true],
    [{kind:'says',role:'heading',name:'Cart',contains:'3 items'},true],
    [{kind:'says',role:'heading',name:'Cart',contains:'9 items',not:true},true],
    [{kind:'value',role:'textbox',name:'Email',op:'equals',text:'ada@example.com'},true],
    [{kind:'value',role:'textbox',name:'Email',op:'startsWith',text:'bob'},false],
    [{kind:'text',contains:'Order q7'},true],[{kind:'text',contains:'Order z9'},false],[{kind:'text',contains:'Order z9',not:true},true],
    [{kind:'page',field:'url',op:'contains',text:'/cart'},true],[{kind:'page',field:'url',op:'contains',text:'/cart',not:true},false],
    [{kind:'page',field:'url',op:'endsWith',text:'x=1'},true],[{kind:'page',field:'title',op:'equals',text:'Your cart'},true],[{kind:'page',field:'title',op:'startsWith',text:'My'},false],
    [{kind:'count',role:'link',op:'>',n:2},true],[{kind:'count',role:'link',op:'==',n:3},true],[{kind:'count',role:'link',op:'<=',n:2},false],
    [{kind:'count',role:'link',name:'Home',op:'==',n:1},true],[{kind:'count',role:'button',op:'==',n:2},true],
  ];
  for(const [item,want] of cases)assert.equal(holds(item),want,JSON.stringify(item));
  assert.match(describeTest({kind:'page',field:'url',op:'contains',text:'/cart',not:true}),/does not contain/);
});

test('a thing that is not there is no answer from evidence that is not complete, and a missing fact is no answer',()=>{
  const open=evidence({complete:false});
  assert.throws(()=>evaluatePredicate(rule({kind:'text',contains:'zzz'}),open,'1'));
  assert.throws(()=>evaluatePredicate(rule({kind:'text',contains:'zzz',not:true}),open,'1'));
  assert.equal(evaluatePredicate(rule({kind:'text',contains:'Order q7',not:true}),open,'1'),false,'what is found stays found');
  assert.throws(()=>evaluatePredicate(rule({kind:'count',role:'link',op:'>',n:1}),open,'1'));
  assert.throws(()=>evaluatePredicate(rule({kind:'page',field:'url',op:'contains',text:'a'}),{...evidence(),url:undefined},'1'));
  assert.throws(()=>evaluatePredicate(rule({kind:'element',role:'button',name:'x',is:'enabled'}),{...evidence(),nodes:undefined},'1'));
  // Version 1 rules read the plain list of visible elements as before.
  assert.equal(evaluatePage({version:1,domain:'browser',cases:[{test:{kind:'element',role:'button',name:'Accept all cookies'},value:true}]},
    {text:'',elements:[{role:'button',name:'Accept all cookies'}],complete:true},'1'),true);
});

test('a condition with one clear reading is a fixed rule without a model',()=>{
  const read=text=>{const found=readCondition(text,page);return found&&found.cases[0].test;};
  assert.deepEqual(read('the URL contains /checkout'),{kind:'page',field:'url',op:'contains',text:'/checkout'});
  assert.deepEqual(read('the address does not contain /cart'),{kind:'page',field:'url',op:'contains',text:'/cart',not:true});
  assert.deepEqual(read('the URL is not "https://a.b/"'),{kind:'page',field:'url',op:'equals',text:'https://a.b/',not:true});
  assert.deepEqual(read('the page title is Home?'),{kind:'page',field:'title',op:'equals',text:'Home'});
  assert.deepEqual(read('the title starts with Shop'),{kind:'page',field:'title',op:'startsWith',text:'Shop'});
  assert.deepEqual(read('the page contains "Load more comments"'),{kind:'text',contains:'Load more comments'});
  assert.deepEqual(read('the page does not contain Out of stock'),{kind:'text',contains:'Out of stock',not:true});
  assert.deepEqual(read('the page shows Welcome back'),{kind:'text',contains:'Welcome back'});
  assert.deepEqual(read('there are more than 3 links on the page'),{kind:'count',role:'link',op:'>',n:3});
  assert.deepEqual(read('there are at least 2 buttons'),{kind:'count',role:'button',op:'>=',n:2});
  assert.deepEqual(read('the Accept all cookies button is visible'),{kind:'element',role:'button',name:'Accept all cookies'});
  assert.deepEqual(read('Reject non-essential is shown'),{kind:'element',role:'button',name:'Reject non-essential'});
  assert.deepEqual(read('the Pay now button is not enabled'),{kind:'element',role:'button',name:'Pay now',is:'enabled',not:true});
  assert.deepEqual(read('the Pay now button is disabled'),{kind:'element',role:'button',name:'Pay now',is:'enabled',not:true});
  assert.deepEqual(read('the Remember me checkbox is checked'),{kind:'element',role:'checkbox',name:'Remember me',is:'checked'});
  assert.deepEqual(read('the Remember me checkbox is unchecked'),{kind:'element',role:'checkbox',name:'Remember me',is:'checked',not:true});
  // Two new sentences of the same kinds.
  assert.deepEqual(read('the Email field is visible'),{kind:'element',role:'textbox',name:'Email'});
  assert.deepEqual(read('the Reject non-essential button is hidden'),{kind:'element',role:'button',name:'Reject non-essential',is:'visible',not:true});
  assert.equal(readCondition('the Accept all cookies button is visible',page).version,1,'the oldest version that can hold it');
  assert.equal(readCondition('the Pay now button is not enabled',page).version,2);
  // The page "shows" a name that one control of the view has: the control. "Contains" and quotes ask about text.
  assert.deepEqual(read('the page shows Reject non-essential'),{kind:'element',role:'button',name:'Reject non-essential'});
  assert.deepEqual(read('the page shows no Pay now'),{kind:'element',role:'button',name:'Pay now',not:true});
  assert.deepEqual(read('the page contains Reject non-essential'),{kind:'text',contains:'Reject non-essential'});
  assert.deepEqual(read('the page shows "Reject non-essential"'),{kind:'text',contains:'Reject non-essential'});
  // Doubt is no answer.
  assert.equal(read('the cookie banner is visible'),undefined,'no element of that name');
  assert.equal(read('the Login button is visible'),undefined);
  assert.equal(readCondition('the Accept all cookies button is visible'),undefined,'an element needs the page');
  assert.equal(read('is the order confirmed'),undefined);
  assert.equal(read('the page contains'),undefined);
  assert.equal(read('the page says so'),undefined,'so is no text');
  assert.equal(read('the page has a cart'),undefined);
  assert.deepEqual(read('the page says "Thank you"'),{kind:'text',contains:'Thank you'});
  assert.equal(simplest(rule({kind:'text',contains:'a'})).version,1);
});

test('a rule that names an element that nothing shows is refused',()=>{
  const named=name=>rule({kind:'element',role:'button',name,is:'present'});
  assert.equal(unknownElement(named('Accept all cookies'),page,['If the banner is visible']),undefined);
  assert.equal(unknownElement(named('Close promo'),page,['Click Close promo']),undefined,'the lines name it');
  assert.match(unknownElement(named('Totally invented'),page,['If the banner is visible']),/Totally invented/);
  assert.equal(unknownElement(named('Totally invented'),undefined,[]),undefined,'without a page there is nothing to check against');
});
