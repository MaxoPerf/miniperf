// tier: integration
// What a line may ask for in its own words: made-up test values, a JavaScript block with a condition, and guidance that corrects the line.
import assert from 'node:assert/strict';
import test from 'node:test';
import {createServer} from 'node:http';
import {launchBrowser} from '../dist/journey/browser.js';
import {playwrightPageSession} from '../dist/journey/page-session.js';
import {compileLines} from '../dist/compiler/server.js';

async function world(t){
  const server=createServer((request,response)=>{response.setHeader('content-type','text/html');
    response.end('<title>Shop</title><h1>Shipping</h1><form><label>Full name <input id="full-name"></label><label>City <input id="city"></label><label>Password <input id="password" type="password"></label></form><form><input name="zip" aria-label="Postal code"><input id="card" aria-label="Card number"><input class="x" type="password" aria-label="Code word"></form><button id="add">Add to cart</button>');}).listen(0,'127.0.0.1');
  await new Promise(done=>server.once('listening',done));
  const control=new AbortController();
  const browser=await launchBrowser('chromium',{},control.signal);
  t.after(async()=>{await browser.close();server.closeAllConnections?.();server.close();});
  await browser.page.goto('http://127.0.0.1:'+server.address().port+'/');
  const session=playwrightPageSession(browser.page,step=>browser.execute(step)),wire=value=>value===undefined?undefined:JSON.parse(JSON.stringify(value));
  // The same page behind messages, as the Chrome of a customer is.
  const over={snapshot:async o=>wire(await session.snapshot(wire(o))),execute:async(s,o)=>wire(await session.execute(wire(s),wire(o))),count:async(l,frame)=>wire(await session.count(wire(l),wire(frame))),findText:async t=>wire(await session.findText(t))};
  return {page:browser.page,over,signal:control.signal};
}
const compile=(w,lines,reply,rest={})=>compileLines({lines,page:w.page,runtime:{allowed:false},secrets:[],references:[],flows:[],pages:{},signal:w.signal,onEvent(){},
  provider:{replies:2,compile:async(...args)=>reply(String(args[0]),args[2]?.view??args[2]),compilePredicate:async()=>({kind:'needs-runtime'})},providerId:'test',...rest});

const refOf=(page,name)=>({ref:Number(new RegExp('\\[(\\d+)\\] textbox[ ()a-z]* "'+name+'"').exec(JSON.stringify(page.elements).replaceAll('\\"','"'))[1])});
const secretFieldError=/a made-up value never goes into a field for a password, a code or a key/;

test('a line that asks for test values gets public made-up values, any other line none',{timeout:90_000},async t=>{
  const w=await world(t);
  const typed=(css,value)=>()=>[{type:{css,value}},{done:true,left:[]}];
  const run=(text,css,value)=>compile(w,[{lineId:'a',text}],typed(css,value));
  const asked=await run('fill in the full name with test values','#full-name','Test User');
  assert.equal(asked.lines[0].status,'compiled',asked.lines[0].error);
  assert.equal(await w.page.inputValue('#full-name'),'Test User');
  const plain=await run('fill in the city','#city','Testville');
  assert.equal(plain.lines[0].status,'failed');
  assert.match(plain.lines[0].error,/Write the text to type in the line/);
  const ref=async(text,name,value)=>compile(w,[{lineId:'a',text}],(_,page)=>[{type:{...refOf(page,name),value}},{done:true,left:[]}]);
  assert.equal((await ref('fill in the address with sample data','Postal code','10115')).lines[0].status,'compiled');
  assert.equal((await ref('fill in the payment details with test values','Card number','DEMO-1234')).lines[0].status,'compiled');
  const card=await ref('fill in the payment details with test values','Card number','4242 4242 4242 4242');
  assert.equal(card.lines[0].status,'failed');
  assert.match(card.lines[0].error,/For a card use DEMO-1234/);
  const hidden=await ref('fill in the form with test values','Code word','blue sky');
  assert.equal(hidden.lines[0].status,'failed');
  assert.match(hidden.lines[0].error,secretFieldError);
  assert.equal(await w.page.inputValue('[aria-label="Code word"]'),'');
  const secret=await run('fill in the form with test values','#password','hunter2-secret');
  assert.equal(secret.lines[0].status,'failed');
  assert.equal(await w.page.inputValue('#password'),'');
});

// Bug: the check looked at the type of one element only, and not at all for a list of locators or a value that is a word of the line.
for(const side of ['page','over'])test('a made-up value goes into no field that its type, label, hint or purpose names as secret: '+side,{timeout:90_000},async t=>{
  const w=await world(t);
  const html='<form><input class="x" type="password" aria-label="Code word"><label>Password <input class="p5"></label><input class="p6" placeholder="Access token">'+
    '<input class="p7" autocomplete="current-password" aria-label="Entry"><b id="w">Secret word</b><input class="p8" aria-labelledby="w"><input class="p9" aria-label="City"></form>';
  const typed=async(field,target,value)=>{
    await w.page.setContent(html);
    const out=await compile(w,[{lineId:'a',text:'fill in the form with test values'}],(_,page)=>[{type:{...target.name?refOf(page,target.name):target,value}},{done:true,left:[]}],{page:w[side]});
    return [out.lines[0].status,await w.page.inputValue(field),out.lines[0].error];
  };
  const css=(...values)=>({locators:values.map(value=>({by:'css',value}))});
  for(const [field,target,value='blue sky'] of [['.x',css('.x','input.x')],['.x',{name:'Code word'},'test'],['.p5',{css:'.p5'}],['.p6',{css:'.p6'}],['.p7',{name:'Entry'}],['.p8',{css:'.p8'}],['.p8',{name:'Secret word'}],['.p9',css('.p9','.gone')]]){
    const [status,left,error]=await typed(field,target,value);
    assert.deepEqual([status,left],['failed',''],JSON.stringify(target));
    assert.match(error,secretFieldError);
  }
  const [other,left]=await typed('.p9',{locators:[{by:'name',value:'form'}]},'Testville');
  assert.deepEqual([other,left],['failed','']);
  if(side==='page')assert.deepEqual((await typed('.p9',css('.p9','input.p9'),'Testville')).slice(0,2),['compiled','Testville']);
  assert.deepEqual((await typed('.p9',{name:'City'},'Testville')).slice(0,2),['compiled','Testville']);
});

test('a condition inside a JavaScript block belongs to the script, and the lines after the block compile',{timeout:90_000},async t=>{
  const w=await world(t);
  const lines=[{lineId:'a',text:'Apply the following to every element matching the CSS selector "html, body":'},
    {lineId:'b',text:'If the element tag name is not HTML:',depth:1},
    {lineId:'c',text:'Set its data-loop attribute to checked',depth:2},
    {lineId:'d',text:'press the add thing in the shop'}];
  const reply=text=>/press the add thing/.test(text.split('\n').at(-1))?[{click:{css:'#add'}},{done:true,left:[]}]:
    [{scriptEval:{vars:{},code:'for (const el of document.querySelectorAll("html, body")) if (el.tagName !== "HTML") el.setAttribute("data-loop", "checked");'}}];
  const out=await compile(w,lines,reply,{scripts:'run'});
  assert.deepEqual(out.lines.map(line=>[line.lineId,line.status,line.error]),['a','b','c','d'].map(id=>[id,'compiled',undefined]));
  assert.equal(await w.page.getAttribute('body','data-loop'),'checked');
});

test('guidance that corrects a line is marked as the one to follow, other guidance is sent as written',{timeout:90_000},async t=>{
  const w=await world(t);
  const prompts=[];
  const run=guidance=>compile(w,[{lineId:'a',text:'click the purple unicorn button',guidance:[guidance]}],text=>{prompts.push(text);return [{click:{css:'#add'}},{done:true,left:[]}];});
  assert.equal((await run('click the add to cart button instead')).lines[0].status,'compiled');
  assert.equal((await run('it is next to the form')).lines[0].status,'compiled');
  assert.match(prompts[0],/^Guidance that corrects the line below and takes its place: click the add to cart button instead\nclick the purple unicorn button$/m);
  assert.match(prompts.at(-1),/^it is next to the form\nclick the purple unicorn button$/m);
});
