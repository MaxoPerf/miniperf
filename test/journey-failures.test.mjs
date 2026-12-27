// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {AssertionError} from 'node:assert';
import {inspect} from 'node:util';
import {interpolate} from '../dist/journey/variables.js';
import {closingLines,collectFailures,failureBlocks,failureOf,formatMeasured,locateFailure,masker,networkReason,noteFailure,rowMessage,shellQuote} from '../dist/journey/failures.js';

const where=()=>({path:'scenarios.a.steps[0]',file:'a.yaml',line:3});
const step={request:{url:'http://x/${id}','assert-jsonpath':[{jsonpath:'$.state','expected-value':'ok'}]}};
const event=(error,{label='Get',secrets=[]}={})=>({error,scenario:'a',step,label,elapsedMs:5,secrets:()=>secrets});
const failed=actual=>noteFailure(new AssertionError({message:'x'}),{reason:'JSON value differs',field:'jsonpath',check:0,expected:'ok',actual});

test('the same failure is counted once and keeps the first value',()=>{
  const failures=collectFailures();
  for(const value of ['first','second','third'])failures.add(event(failed(value)));
  const [only,...more]=failures.list(where);
  assert.equal(more.length,0);
  assert.equal(only.failure.count,3);
  assert.equal(only.actual,'"first"');
  assert.doesNotMatch(JSON.stringify(only.failure),/first/);
});

test('steps whose label changes with each sample stay bounded in memory',()=>{
  const failures=collectFailures();
  for(let id=0;id<1200;id++)failures.add(event(failed(id),{label:'Get '+id}));
  failures.add(event(failed(0),{label:'Get 0'}));
  const all=failures.list(where);
  assert.equal(all.length,1000);
  assert.equal(all[0].failure.count,2);
});

test('a value is masked before it is cut to 200 characters',()=>{
  const failures=collectFailures(),secret='S'.repeat(40);
  failures.add(event(failed('a'.repeat(180)+secret+'b'.repeat(300)),{secrets:[secret]}));
  const [{actual}]=failures.list(where);
  assert.equal(actual.length,201);
  assert.doesNotMatch(actual,/SS/);
});

test('a saved address keeps parameter names and references, not values',()=>{
  const failures=collectFailures();
  failures.add({...event(failed(1)),step:{request:{url:'http://x/o?ref=abc&id=${id}&flag'}}});
  assert.equal(failures.list(where)[0].failure.action,'GET http://x/o?ref=********&id=${id}&flag');
});

test('ten blocks, then a count',()=>{
  const failures=collectFailures();
  for(let i=0;i<14;i++)failures.add(event(failed(i),{label:'Step '+i}));
  const text=failureBlocks(failures.list(where),{values:true,inspect:'miniperf inspect'});
  assert.equal(text.match(/^✗ /gm).length,10);
  assert.match(text,/\n4 more failed steps: miniperf inspect\n$/);
});

test('an error without details is never quoted, and details stay out of its printed form',()=>{
  const failures=collectFailures();
  failures.add(event(new AssertionError({message:'the model says the response holds token abc'})));
  const [{failure}]=failures.list(where);
  assert.equal(failure.reason,'step failed');
  assert.doesNotMatch(JSON.stringify(failure),/abc|model/);
  const error=failed('hidden-value');
  assert.equal(failureOf(error).actual,'hidden-value');
  assert.doesNotMatch(inspect(error)+JSON.stringify(error),/hidden-value/);
});

test('measured values, quoting and the report name',()=>{
  assert.deepEqual([formatMeasured(.012,'s'),formatMeasured(1.5,'s'),formatMeasured(4.2,'%'),formatMeasured(null,'count')],
    ['12 ms','1.5 s','4.2 %','no data']);
  assert.equal(shellQuote("it's here"),"'it'\\''s here'");
  const lines=startedAt=>closingLines({directory:'/r/2026-12-22_10-00-00',startedAt,inspect:'miniperf inspect',end:'passed',samples:1,compare:false});
  assert.notEqual(lines('2026-12-22T10:00:00Z'),lines('2026-12-22T10:00:01Z'));
});

test('actual values are kept only for the groups that are printed',()=>{
  const failures=collectFailures();
  for(let n=0;n<12;n++)failures.add(event(failed('x'.repeat(1000)),{label:'Get '+n}));
  const list=failures.list(where);
  assert.equal(list.length,12);
  assert.ok(list.slice(0,10).every(item=>item.actual));
  assert.ok(list.slice(10).every(item=>item.actual===undefined&&item.failure.count===1));
});

test('a step that times out while compiling names its place, although a DOMException has a read-only message',()=>{
  const error=new DOMException('The operation was aborted due to timeout','TimeoutError');
  assert.equal(locateFailure(error,'shop.yaml:8',{go:'https://shop.example/'}),error);
  assert.match(error.message,/^shop\.yaml:8: go .*failed$/);
});

test('a page that does not open names the network error, whatever its code',()=>{
  assert.equal(networkReason('page.goto: net::ERR_CONNECTION_RESET at https://shop.example.com/?t=abc'),'network error ERR_CONNECTION_RESET');
  assert.equal(networkReason('page.goto: NS_ERROR_NET_RESET'),'network error NS_ERROR_NET_RESET');
  assert.equal(networkReason('page.goto: net::ERR_CONNECTION_REFUSED at http://x/'),'connection refused');
  assert.equal(networkReason('locator.click: something else'),undefined);
});

test('a missing text of a page is named as the file has it, never with a value that a step read',()=>{
  const missed=reason=>noteFailure(new AssertionError({message:'x'}),{reason,field:'browser',expected:'typed-value-4711'});
  const text=(reason,spec)=>rowMessage(missed(reason),masker([]),{assertPageContains:spec});
  assert.equal(text('expected text not found','${code}'),'Text "${code}" not found');
  assert.equal(text('unwanted text found',{text:'${code}',negate:true}),'Text "${code}" found');
  assert.equal(text('expected text not found','Welcome back'),'Text "Welcome back" not found');
  assert.equal(rowMessage(missed('expected text not found'),masker([])),'Expected text not found');
});

test('a variable that no step has set is named, and nothing else about it',()=>{
  const missing=(text,scope={})=>{try{interpolate(text,scope);}catch(error){return error;}};
  assert.equal(rowMessage(missing('/orders?id=${order}'),masker([]),{go:'/orders?id=${order}'}),'Unknown variable: order');
  assert.equal(rowMessage(missing('${user.token}',{user:{name:'ann-7781'}}),masker(['ann-7781'])),'Unknown variable: user.token');
  assert.equal(rowMessage(missing('${note}',{note:undefined}),masker([])),'Missing variable: note');
  // Any other error stays without its text, which can hold a value.
  assert.equal(rowMessage(Error('Unknown variable: s3cret-value'),masker([])),'Step failed');
});
test('a text that differs names what was expected and never what was found',()=>{
  const differs=extra=>noteFailure(new AssertionError({message:'x'}),{reason:'text differs',field:'browser',expected:'Cart',actual:'FOUND-ON-PAGE',...extra});
  const mask=value=>value.replaceAll('hidden','[redacted]');
  assert.equal(rowMessage(differs(),mask,{assertTitle:{expected:'Cart'}}),'Title differs, expected "Cart"');
  assert.equal(rowMessage(differs(),mask,{assertText:{css:'#total',expected:'hidden 5'}}),'Text differs, expected "[redacted] 5"');
  // The value of a field that holds a credential stays unsaid.
  assert.equal(rowMessage(differs({sensitive:true}),mask,{assertValue:{css:'#a',expected:'pw-1'}}),'Text differs');
  assert.equal(rowMessage(differs(),mask,{assertValue:{css:'#password',expected:'pw-1'}}),'Text differs');
});
