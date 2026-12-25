// tier: integration
import assert from 'node:assert/strict';
import test from 'node:test';
import {launchBrowser} from '../dist/journey/browser.js';
import {createServer} from 'node:http';
import {compileLines} from '../dist/compiler/server.js';

async function serve(body){
  const seen=[];
  const server=createServer((request,response)=>{seen.push(request.url);response.setHeader('content-type','text/html');response.end(body(request.url));}).listen(0,'127.0.0.1');
  await new Promise(done=>server.once('listening',done));
  return {server,seen,base:'http://127.0.0.1:'+server.address().port};
}
async function world(t,body){
  const other=await serve(()=>'<title>Elsewhere</title><h1>Elsewhere</h1>');
  const shop=await serve(()=>body(other.base));
  const control=new AbortController();
  const browser=await launchBrowser('chromium',{},control.signal);
  t.after(async()=>{await browser.close();shop.server.close();other.server.close();});
  await browser.page.goto(shop.base+'/');
  return {base:shop.base,other:other.base,page:browser.page,signal:control.signal};
}
const page=other=>'<title>Shop</title><h1>Welcome</h1><button id="go">Sign in</button><p>Order q7 is ready</p>'+
  '<button id="tab" onclick="window.open(\''+other+'/x\')">Help centre</button><button id="here" onclick="location.href=\''+other+'/y\'">Partner</button><div style="height:3000px"></div>';
const line=(lineId,text)=>({lineId,text});
async function compile(w,lines,reply,extra={}){
  const log=[];
  const out=await compileLines({lines,page:w.page,runtime:{allowed:false},secrets:[],references:[],flows:[],pages:{},signal:w.signal,onEvent:()=>{},...extra,
    provider:{log,compile:async(...args)=>{log.push(String(args[0]));return reply(String(args[0]).split('\n').at(-1));}}});
  return {...out,log};
}
const shown=out=>out.lines.map(l=>l.lineId+':'+l.status);

test('a sentence with one reading compiles without the provider and its script runs on the page',{timeout:90_000},async t=>{
  const w=await world(t,page);
  const out=await compile(w,[line('a','Scroll to the bottom of the page'),line('b','Check that the page title is Shop'),line('c','Wait for 2 seconds'),line('d','Check the page does not contain "Out of stock"')],()=>{throw Error('no provider call expected');});
  assert.deepEqual(shown(out),['a:compiled','b:compiled','c:compiled','d:compiled'],out.lines.map(l=>l.error).join());
  assert.equal(out.log.length,0);
  assert.deepEqual(out.lines[0].steps,[{scriptEval:{vars:{},code:'window.scrollTo(0, document.documentElement.scrollHeight);'}}]);
  assert.equal(out.lines[0].needsReview,undefined,'a script of a fixed template needs no review');
});

test('when runtime AI is not allowed, a line that the model gives to it fails',{timeout:90_000},async t=>{
  const w=await world(t,page);
  const out=await compile(w,[line('a','Verify the page looks friendly')],()=>[{runtime:'assert'}]);
  assert.equal(out.lines[0].status,'failed');
  assert.match(out.lines[0].error,/failed|runtime/i);
  assert.equal(out.lines[0].steps.length,0);
});

test('Use NAME as a sentence is no flow call unless a flow of that name is given',{timeout:90_000},async t=>{
  const w=await world(t,page);
  const out=await compile(w,[line('a','Use the variable ORDER as the discount code')],()=>[{cannot:{reason:'no field',instead:'name one'}}]);
  assert.equal(out.log.length>0,true,'the provider was asked: the line is a sentence');
  assert.doesNotMatch(String(out.lines[0].error),/flow/i);
});

test('a click that opens another origin is recorded, and the line after it tells what happened',{timeout:90_000},async t=>{
  const w=await world(t,page);
  const click=text=>/^Go to/.test(text)?[{go:w.base+'/'},{done:true}]:/Help centre/.test(text)?[{click:{role:'button',name:'Help centre'}}]:/Partner/.test(text)?[{click:{role:'button',name:'Partner'}}]:[{assertText:{css:'h1',expected:'Welcome'}},{done:true}];
  const tab=await compile(w,[line('g','Go to '+w.base+'/'),line('a','Click the Help centre link'),line('b','Verify the Welcome heading is shown')],click);
  assert.deepEqual(shown(tab),['g:compiled','a:compiled','b:compiled'],tab.lines.map(l=>l.error).join());
  assert.deepEqual(tab.lines[1].steps,[{click:{role:'button',name:'Help centre'}}]);
  await w.page.goto(w.base+'/');
  const same=await compile(w,[line('g','Go to '+w.base+'/'),line('a','Click the Partner link'),line('b','Verify the Welcome heading is shown')],click);
  assert.equal(same.lines[1].status,'compiled',same.lines[1].error);
  assert.equal(same.lines[2].status,'failed');
  assert.match(same.lines[2].error,/led to .*not name/);
});

test('with origins "*", a click that leads to another site is followed and the next lines work there',{timeout:90_000},async t=>{
  const w=await world(t,page);
  const reply=text=>/^Go to/.test(text)?[{go:w.base+'/'},{done:true}]:/Partner/.test(text)?[{click:{role:'button',name:'Partner'}}]:[{assertText:{css:'h1',expected:'Elsewhere'}},{done:true}];
  const lines=[line('g','Go to '+w.base+'/'),line('a','Click the Partner link'),line('b','Verify the Elsewhere heading is shown')];
  const any=await compile(w,lines,reply,{origins:['*']});
  assert.deepEqual(shown(any),['g:compiled','a:compiled','b:compiled'],any.lines.map(l=>l.error).join());
  await w.page.goto(w.base+'/');
  const named=await compile(w,lines,reply);
  assert.equal(named.lines[2].status,'failed','without it the compile still stops at an address that nothing names');
});
