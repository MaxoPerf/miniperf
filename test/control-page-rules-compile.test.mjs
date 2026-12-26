// tier: integration
import assert from 'node:assert/strict';
import test from 'node:test';
import {createServer} from 'node:http';
import {launchBrowser} from '../dist/journey/browser.js';
import {compileLines} from '../dist/compiler/server.js';
import {simplest} from '../dist/journey/page-condition.js';

const html='<title>Cart shop</title><h1>Cart</h1><p>Order q7 is ready</p><button id="go" onclick="window.clicks=(window.clicks||0)+1">Sign in</button>'+
  '<button id="off" disabled>Pay now</button><label><input id="rem" type="checkbox" checked> Remember me</label><input id="email" type="text" aria-label="Email" value="ada@example.com">'+
  '<button style="display:none">Close promo</button><a href="/a">Home</a><a href="/b">Help</a><a href="/c">Terms</a>';
async function shop(t){
  const server=createServer((request,response)=>{response.setHeader('content-type','text/html');response.end(html);}).listen(0,'127.0.0.1');
  await new Promise(done=>server.once('listening',done));
  const base='http://127.0.0.1:'+server.address().port;
  const control=new AbortController();
  const browser=await launchBrowser('chromium',{},control.signal);
  t.after(async()=>{await browser.close();server.closeAllConnections?.();server.close();});
  return {base,page:browser.page,signal:control.signal};
}
const line=(lineId,text,more={})=>({lineId,text,...more});
const rule=test=>({version:2,domain:'browser',cases:[{test,value:true}]});
const provider=(base,answer)=>({
  compile:async(...args)=>{
    const text=String(args[0]).split('\n').at(-1);
    if(/^Go to/.test(text))return [{go:/Go to (\S+)/.exec(text)[1]},{done:true}];
    return [{click:{role:'button',name:'Sign in'}},{done:true}];
  },
  compilePredicate:answer});
// Each case: the rule, and what the page now says about it.
const cases=[
  [{kind:'element',role:'button',name:'Sign in'},true],
  [{kind:'element',role:'button',name:'Sign in',not:true},false],
  [{kind:'element',role:'button',name:'Close promo',is:'visible'},false],
  [{kind:'element',role:'button',name:'Close promo',is:'present'},true],
  [{kind:'element',role:'button',name:'Pay now',is:'enabled'},false],
  [{kind:'element',role:'button',name:'Sign in',is:'enabled'},true],
  [{kind:'element',role:'checkbox',name:'Remember me',is:'checked'},true],
  [{kind:'says',role:'heading',name:'Cart',contains:'Cart'},true],
  [{kind:'value',role:'textbox',name:'Email',op:'equals',text:'ada@example.com'},true],
  [{kind:'value',role:'textbox',name:'Email',op:'contains',text:'bob'},false],
  [{kind:'text',contains:'Order q7'},true],[{kind:'text',contains:'Order z9',not:true},true],
  [{kind:'page',field:'title',op:'equals',text:'Cart shop'},true],[{kind:'page',field:'url',op:'endsWith',text:'/nowhere'},false],
  [{kind:'count',role:'link',op:'==',n:3},true],[{kind:'count',role:'link',op:'>',n:3},false],
];
test('a compiled If reads each new kind of test on a real page: the branch that the page says runs, the other does not',{timeout:120_000},async t=>{
  const w=await shop(t);
  for(const [test,expected] of cases){
    const lines=[line('a','Go to '+w.base+'/'),line('i','If Close promo means we are ready:'),line('t','Click Sign in',{depth:1}),line('o','Otherwise:'),line('e','Click Sign in',{depth:1})];
    const out=await compileLines({lines,page:w.page,runtime:{allowed:false},secrets:[],references:[],flows:[],pages:{},signal:w.signal,onEvent:()=>{},
      provider:provider(w.base,async()=>({kind:'compiled',predicate:rule(test)}))});
    const by=id=>out.lines.find(l=>l.lineId===id);
    const label=JSON.stringify(test);
    assert.equal(by('i').status,'compiled',label+' '+JSON.stringify(out.lines.map(l=>l.error)));
    assert.deepEqual(by('i').condition,simplest(rule(test)),label);
    assert.equal(by('t').notRun,expected?undefined:true,label+' then');
    assert.equal(by('e').notRun,expected?true:undefined,label+' else');
  }
});

test('a condition that no fixed rule can say fails in plain words when nobody may decide it at run time',{timeout:120_000},async t=>{
  const w=await shop(t);
  const lines=[line('a','Go to '+w.base+'/'),line('i','If the mood of the page is festive:'),line('t','Click Sign in',{depth:1})];
  const out=await compileLines({lines,page:w.page,runtime:{allowed:false},secrets:[],references:[],flows:[],pages:{},signal:w.signal,onEvent:()=>{},
    provider:provider(w.base,async()=>({kind:'needs-runtime'}))});
  const header=out.lines.find(l=>l.lineId==='i');
  assert.equal(header.status,'failed');
  assert.match(header.error,/cannot be written as a fixed rule/);
  assert.match(header.error,/the page contains/);
  assert.doesNotMatch(header.error,/predicate/);
});

test('a condition with one clear reading compiles without the provider, and a rule that names nothing on the page is refused',{timeout:120_000},async t=>{
  const w=await shop(t);
  const asked=[];
  const run=(text,answer)=>compileLines({lines:[line('a','Go to '+w.base+'/'),line('i',text),line('t','Click Sign in',{depth:1})],page:w.page,runtime:{allowed:false},
    secrets:[],references:[],flows:[],pages:{},signal:w.signal,onEvent:()=>{},provider:provider(w.base,async request=>{asked.push(request.question);return answer(request);})});
  const url=await run('If the URL contains /nowhere:',async()=>{throw Error('the provider must not be asked');});
  assert.deepEqual(url.lines.find(l=>l.lineId==='i').condition.cases[0].test,{kind:'page',field:'url',op:'contains',text:'/nowhere'});
  assert.equal(url.lines.find(l=>l.lineId==='t').notRun,true);
  const named=await run('If the Sign in button is visible:',async()=>{throw Error('the provider must not be asked');});
  assert.equal(named.lines.find(l=>l.lineId==='t').notRun,undefined);
  const count=await run('If there are more than 2 links on the page:',async()=>{throw Error('the provider must not be asked');});
  assert.equal(count.lines.find(l=>l.lineId==='t').notRun,undefined);
  assert.deepEqual(asked,[]);
  // The provider saw the page, with the lines of the block, and answered with a name that does not exist.
  const seen=[];
  const guess=await run('If the banner is shown:',async request=>{seen.push(request);return {kind:'compiled',predicate:rule({kind:'element',role:'button',name:'Invented name',is:'present'})};});
  assert.equal(seen[0].page.title,'Cart shop');
  assert.ok(seen[0].page.elements.some(row=>/button "Sign in"/.test(row)));
  assert.deepEqual(seen[0].body,['Click Sign in']);
  assert.equal(guess.lines.find(l=>l.lineId==='i').status,'failed');
  assert.match(guess.lines.find(l=>l.lineId==='i').error,/Invented name/);
});
