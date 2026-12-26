// tier: integration
import assert from 'node:assert/strict';
import test from 'node:test';
import {createServer} from 'node:http';
import {launchBrowser} from '../dist/journey/browser.js';
import {playwrightPageSession} from '../dist/journey/page-session.js';
import {compileLines} from '../dist/compiler/server.js';

// A page that answers by messages never opens a window of its own: what the compile can see is the address of the page it reads.
const wire=value=>value===undefined?undefined:JSON.parse(JSON.stringify(value));
const remote=session=>({snapshot:async o=>wire(await session.snapshot(wire(o))),execute:async(s,o)=>wire(await session.execute(wire(s),wire(o))),
  count:async(l,frame)=>wire(await session.count(wire(l),wire(frame))),findText:async t=>wire(await session.findText(t))});
async function serve(html){
  const server=createServer((_,response)=>{response.setHeader('content-type','text/html');response.end(html);}).listen(0,'127.0.0.1');
  await new Promise(done=>server.once('listening',done));
  return {server,url:'http://127.0.0.1:'+server.address().port};
}
async function world(t,body){
  const other=await serve('<h1>Elsewhere</h1>');
  const shop=await serve(body(other.url));
  const control=new AbortController();
  const browser=await launchBrowser('chromium',{},control.signal);
  t.after(async()=>{await browser.close();shop.server.close();other.server.close();});
  return {base:shop.url,signal:control.signal,over:remote(playwrightPageSession(browser.page,step=>browser.execute(step)))};
}
const line=(lineId,text)=>({lineId,text});
const reply=base=>text=>/^Go to/.test(text)?[{go:base+'/'},{done:true}]:/Click/.test(text)?[{click:{role:'button',name:'Leave'}}]:[{assertText:{css:'h1',expected:'Shop'}},{done:true}];
async function compile(w,lines,origins){
  const provider={compile:async(...args)=>reply(w.base)(String(args[0]).split('\n').at(-1))};
  return compileLines({lines,page:w.over,runtime:{allowed:false},secrets:[],references:[],flows:[],pages:{},signal:w.signal,onEvent:()=>{},provider,...(origins&&{origins})}).then(
    out=>({out,error:out.lines.find(l=>l.status==='failed')?.error}),error=>({error:String(error.message)}));
}
const lines=base=>[line('g','Go to '+base+'/'),line('a','Click Leave'),line('b','Verify the Shop heading is shown')];

test('over messages, a click that leads to an address that nothing names stops the compile there',{timeout:90_000},async t=>{
  const w=await world(t,other=>'<h1>Shop</h1><button onclick="location.href=\''+other+'/away\'">Leave</button>');
  const {out,error}=await compile(w,lines(w.base));
  assert.match(error,/left the origins/);
  assert.notEqual(out?.lines.find(l=>l.lineId==='b')?.status,'compiled');
});

test('over messages, a page that leaves after the last step still stops the compile',{timeout:90_000},async t=>{
  const w=await world(t,other=>'<h1>Shop</h1><button onclick="setTimeout(()=>{location.href=\''+other+'/late\'},800)">Leave</button>');
  const {out,error}=await compile(w,lines(w.base).slice(0,2));
  assert.match(error??'',/left the origins/,JSON.stringify(out?.lines));
});

test('over messages, an error page after a click is refused, also with origins "*"',{timeout:90_000},async t=>{
  const w=await world(t,()=>'<h1>Shop</h1><button onclick="location.href=\'http://127.0.0.1:1/\'">Leave</button>');
  for(const origins of [undefined,['*']]){
    const {error}=await compile(w,lines(w.base),origins);
    assert.match(error,/left the origins/,String(origins));
  }
});
