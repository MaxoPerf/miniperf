// tier: integration
import assert from 'node:assert/strict';
import test from 'node:test';
import {createServer} from 'node:http';
import {mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {inspect} from 'node:util';
import {join} from 'node:path';
import {chromium} from 'playwright-core';
import {launchBrowser} from '../dist/journey/browser.js';
import {compileLines} from '../dist/compiler/server.js';
import {collectFailures,masker,rowMessage,thrownMasker} from '../dist/journey/failures.js';
import {scriptThrew} from '../dist/journey/script-vars.js';
import {secretForms} from '../dist/journey/http-evidence.js';
import {redactEvidenceText} from '../dist/evidence.js';
import {holdsSecret} from '../dist/journey/page-look.js';
import {playwrightPageSession} from '../dist/journey/page-session.js';

// A shop on a local port. Its pages hold what the saved steps below act on.
const pages={
  '/':'<title>Shop</title><h1>Welcome</h1><p id="note">Order q7 is ready</p>'+
    '<button id="go" onclick="window.clicks=(window.clicks||0)+1">Sign in</button><a id="help" href="/help" target="_blank">Help</a>'+
    '<input id="user" type="text"><iframe id="fr" src="/inner"></iframe>'+
    '<input id="f" type="file" onchange="document.getElementById(\'n\').textContent=this.files[0].name"><p id="n">none</p>',
  '/shop':'<title>Shop</title><h1>Welcome</h1><p id="note">Order q7 is ready</p><button id="go" onclick="window.clicks=(window.clicks||0)+1">Sign in</button>',
  '/inner':'<button id="in" onclick="parent.inner=(parent.inner||0)+1">Inside</button>',
  '/help':'<title>Help</title><h1>Help centre</h1>',
  '/api':'{"ok":true}',
  '/static':'<title>Static</title><h1>Plain page</h1><a id="next" href="/static2">Next</a><label>Name <input id="name" type="text"></label>'+
    '<select id="size"><option>small</option><option>large</option></select><form action="/static2"><button id="send">Send</button></form>',
  '/static2':'<title>Second</title><h1>Second page</h1><p>Thanks</p>',
};
async function shop(t,{javaScriptEnabled=true}={}){
  const server=createServer((request,response)=>{
    const path=request.url.split('?')[0];
    response.setHeader('content-type',path==='/api'?'application/json':'text/html');
    response.end(pages[path]??'<p>none</p>');
  }).listen(0,'127.0.0.1');
  await new Promise(done=>server.once('listening',done));
  const base='http://127.0.0.1:'+server.address().port;
  const control=new AbortController();
  let page,close,execute;
  if(javaScriptEnabled){
    const browser=await launchBrowser('chromium',{},control.signal);
    page=browser.page;close=()=>browser.close();execute=step=>browser.execute(step);
  }else{
    const browser=await chromium.launch({executablePath:process.env.MINIPERF_TEST_CHROME});
    page=await (await browser.newContext({javaScriptEnabled:false})).newPage();close=()=>browser.close();
  }
  t.after(async()=>{await close();server.closeAllConnections?.();server.close();});
  return {base,page,execute,signal:control.signal};
}
const line=(lineId,text,more={})=>({lineId,text,...more});
// A scripted provider: it answers by the words of the sentence, and writes down every call.
function provider(base,rules=[],log=[]){
  const all=[...rules,[/^Go to/,text=>[{go:/Go to (\S+)/.exec(text)[1]},{done:true}]],[/^Verify/,()=>[{assertText:{css:'h1',expected:'Welcome'}},{done:true}]],
    [/^(?:Click|Hit) Sign in/,()=>[{click:{role:'button',name:'Sign in'}},{done:true}]]];
  return {log,compile:async(...args)=>{
    const text=String(args[0]).split('\n').at(-1);
    log.push(text);
    const rule=all.find(([pattern])=>pattern.test(text));
    if(!rule)throw Error('no reply for '+text);
    return rule[1](text);
  }};
}
async function compile(w,lines,more={}){
  const events=[];
  const out=await compileLines({lines,page:w.page,runtime:{allowed:false},secrets:[],references:[],flows:[],pages:{},
    provider:provider(w.base),onEvent:event=>events.push(event),signal:w.signal,...more});
  return {...out,events};
}
const shown=out=>out.lines.map(l=>l.lineId+':'+l.status);
const errors=out=>out.lines.map(l=>l.error).filter(Boolean);

test('saved steps of every kind come back as reused and run on the page, without the provider and without the sentence',{timeout:120_000},async t=>{
  const w=await shop(t);
  const root=await mkdtemp(join(tmpdir(),'saved-files-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(join(root,'avatar.png'),'not really a picture');
  const base=[
    {lineId:'a',steps:[{go:'${config.BASE}'}]},
    {lineId:'b',steps:[{mouseDown:{css:'#go'}},{mouseUp:{css:'#go'}}]},
    {lineId:'c',steps:[{resizeWindow:{width:900,height:700}},{maximizeWindow:true}]},
    {lineId:'d',steps:[{switchFrame:{css:'#fr'}},{click:{css:'#in'}},{switchFrame:'default'}]},
    {lineId:'e',steps:[{storeAttribute:{css:'#go',attribute:'id'},save:'idv'},{storeString:{value:'x'},save:'s'},{storeText:{css:'h1'},save:'t'},
      {storeTitle:true,save:'ti'},{storeUrl:true,save:'u'},{assertPageContains:{text:'Welcome'}},{assertTitle:'Shop'},{echoString:'hello'},{screenshot:true}]},
    {lineId:'f',steps:[{request:{url:'${config.BASE}api',status:200}}]},
    {lineId:'g',steps:[{upload:{css:'#f',file:'avatar.png'}}]},
    {lineId:'h',steps:[{dialog:'accept'},{openWindow:'${config.BASE}help'},{assertPageContains:{text:'Help centre'}},{closeWindow:true},{switchWindow:0}]},
  ];
  // None of the sentences holds the words of its steps.
  const lines=[line('a','go to ${BASE}'),line('b','Press the sign in button down and up'),line('c','Make the window big'),line('d','Click inside the card form'),
    line('e','Read a few things'),line('f','Ask the api'),line('g','Upload avatar.png to the file field'),line('h','Look at the help centre')];
  const log=[];
  const out=await compile(w,lines,{base,provider:provider(w.base,[],log),references:[{kind:'config',name:'BASE',value:w.base+'/'}],
    files:[{name:'avatar.png',path:join(root,'avatar.png')}]});
  assert.deepEqual(shown(out),lines.map(l=>l.lineId+':reused'),errors(out).join());
  assert.deepEqual(out.lines.map(l=>l.steps),base.map(row=>row.steps),'the rows come back as they were given');
  assert.deepEqual(log,[],'the provider was not asked');
  assert.equal(out.usage.calls,0);
  assert.equal(await w.page.evaluate(()=>window.clicks),1,'mouseDown and mouseUp made one click');
  assert.equal(await w.page.evaluate(()=>window.inner),1,'the click in the frame happened');
  assert.equal(await w.page.textContent('#n'),'avatar.png','the file was uploaded');
});

test('a saved line can hold several rows, and nested blocks as rows',{timeout:120_000},async t=>{
  const w=await shop(t);
  const base=[
    {lineId:'a',steps:[{go:w.base+'/'},{click:{css:'#go'}},{click:{css:'#go'}}]},
    {lineId:'b',steps:[{if:'1 == 1',then:[{click:{css:'#go'}},{repeat:2,steps:[{click:{css:'#go'}}]}],else:[{click:{css:'#nope'}}]}]},
    {lineId:'c',steps:[{repeat:2,steps:[{click:{css:'#go'}},{if:'1 == 2',then:[{click:{css:'#nope'}}]}]}]},
    {lineId:'d',steps:[{'for-each':['x','y'],as:'item',steps:[{assertText:{css:'#note',expected:'Order q7 is ready'}}]},
      {'for-each':[],as:'item',steps:[{click:{css:'#nope'}}]}]},
  ];
  const lines=[line('a','Use shop login'),line('b','Do the rest'),line('c','Twice'),line('d','Check every button')];
  const log=[];
  const out=await compile(w,lines,{base,origins:[w.base],provider:provider(w.base,[],log)});
  assert.deepEqual(shown(out),['a:reused','b:reused','c:reused','d:reused'],errors(out).join());
  assert.deepEqual(out.lines.map(l=>l.steps),base.map(row=>row.steps));
  assert.deepEqual(log,[]);
  assert.equal(await w.page.evaluate(()=>window.clicks),2+1+2+2,'every branch that holds ran, and the others did not');
});

test('a saved step that fails on the page fails its line with its own error, and the provider is not asked',{timeout:90_000},async t=>{
  const w=await shop(t);
  const log=[];
  const lines=[line('a','Go to '+w.base+'/'),line('b','Click the missing thing'),line('c','Verify the Welcome heading is shown')];
  const base=[{lineId:'a',steps:[{go:w.base+'/'}]},{lineId:'b',steps:[{click:{css:'#gone',timeout:'1s'}}]}];
  const out=await compile(w,lines,{base,provider:provider(w.base,[],log),beforeStep:undefined});
  assert.equal(out.lines.find(l=>l.lineId==='b').status,'failed');
  assert.match(out.lines.find(l=>l.lineId==='b').error,/gone|target|timed out/i);
  assert.equal(out.lines.find(l=>l.lineId==='a').status,'reused');
  assert.deepEqual(log,[],'the caller decides what comes next, not the provider');
  assert.ok(!out.lines.some(l=>l.lineId==='c'&&l.status==='compiled'),'nothing after the failed line is compiled');
});

test('saved steps keep the origin rules, the secrets by name and the masking',{timeout:90_000},async t=>{
  const w=await shop(t);
  const secrets=[{name:'CODE',value:'zz-91'}];
  const base=[{lineId:'a',steps:[{go:w.base+'/'}]},{lineId:'b',steps:[{type:{css:'#user',value:'${secret.CODE}'}}]}];
  const out=await compile(w,[line('a','Open the shop'),line('b','Type the code')],{base,secrets,origins:[w.base]});
  assert.deepEqual(shown(out),['a:reused','b:reused'],errors(out).join());
  assert.deepEqual(out.lines[1].steps,[{type:{css:'#user',value:'${secret.CODE}'}}]);
  assert.equal(await w.page.inputValue('#user'),'zz-91');
  assert.ok(!JSON.stringify(out).includes('zz-91')&&!JSON.stringify(out.events).includes('zz-91'));
  // A step that goes to an origin that nobody named is refused, as before.
  const away=await compile(w,[line('a','Open the shop'),line('x','Open the other place')],{base:[base[0],{lineId:'x',steps:[{go:'http://127.0.0.1:1/'}]}],origins:[w.base]});
  assert.equal(away.lines.find(l=>l.lineId==='x').status,'failed');
  assert.match(away.lines.find(l=>l.lineId==='x').error,/origin/);
  // A secret that the caller did not give is still refused.
  const unknown=await compile(w,[line('a','Open the shop'),line('b','Type the code')],{base,secrets:[],origins:[w.base]});
  assert.equal(unknown.lines.find(l=>l.lineId==='b').status,'failed');
});

// ---- a branch that does not run ----

test('lines in a branch that does not run keep their saved steps or compile without being run, and do not fail the compile',{timeout:120_000},async t=>{
  const w=await shop(t);
  const log=[];
  const lines=[line('a','Go to '+w.base+'/'),line('i','If 1 == 2:'),line('t1','Click Sign in',{depth:1}),line('t2','Verify the Welcome heading is shown',{depth:1}),
    line('o','Otherwise:'),line('e1','Verify the Welcome heading is shown',{depth:1}),line('z','Click Sign in')];
  const out=await compile(w,lines,{provider:provider(w.base,[],log)});
  assert.deepEqual(shown(out),['a:compiled','i:compiled','t1:compiled','t2:compiled','o:compiled','e1:compiled','z:compiled'],errors(out).join());
  assert.deepEqual(out.lines.find(l=>l.lineId==='t1').steps,[{click:{role:'button',name:'Sign in'}}]);
  assert.equal(out.lines.find(l=>l.lineId==='t1').notRun,true,'the line says that its steps did not run in this compile');
  assert.equal(out.lines.find(l=>l.lineId==='e1').notRun,undefined);
  assert.equal(await w.page.evaluate(()=>window.clicks),1,'only the click of line z ran');
  // Saved steps of an untaken branch come back as they were, and the provider is not asked for them.
  const log2=[];
  const saved=[{lineId:'t1',steps:[{click:{css:'#saved'}}]}];
  const again=await compile(w,lines,{base:saved,provider:provider(w.base,[],log2)});
  assert.deepEqual(again.lines.find(l=>l.lineId==='t1').steps,[{click:{css:'#saved'}}],errors(again).join());
  assert.ok(!log2.some(text=>/saved/.test(text)),'the saved line did not reach the provider');
  // A line of an untaken branch that cannot be compiled does not fail the compile.
  const odd=lines.map(l=>l.lineId==='t2'?{...l,text:'Verify the heading says Welcome'}:l);
  const broken=await compile(w,odd,{provider:provider(w.base,[[/heading says/,()=>{throw Error('no reply')}]])});
  assert.equal(broken.lines.find(l=>l.lineId==='t2').status,'skipped');
  assert.match(broken.lines.find(l=>l.lineId==='t2').error,/not verified/);
  assert.equal(broken.lines.find(l=>l.lineId==='z').status,'compiled');
});

// ---- a condition that the AI decides ----

const browserPredicate=contains=>({version:1,domain:'browser',cases:[{test:{kind:'text',contains},value:true}]});
test('an If that the AI decides is decided in the compile, after lines that were compiled or reused in the same call',{timeout:120_000},async t=>{
  const w=await shop(t);
  const lines=[line('a','Go to '+w.base+'/shop'),line('i','If Does the page contain Order q7?:'),line('t','Click Sign in',{depth:1}),
    line('o','Otherwise:'),line('e','Verify the Welcome heading is shown',{depth:1}),line('z','Verify the Welcome heading is shown')];
  const asked=[];
  const ai=contains=>({...provider(w.base),compilePredicate:async request=>{asked.push(request.question);return {kind:'compiled',predicate:browserPredicate(contains)};}});
  const yes=await compile(w,lines,{provider:ai('Order q7')});
  assert.deepEqual(shown(yes),['a:compiled','i:compiled','t:compiled','o:compiled','e:compiled','z:compiled'],errors(yes).join());
  assert.equal(await w.page.evaluate(()=>window.clicks),1,'the then branch ran');
  assert.equal(yes.lines.find(l=>l.lineId==='t').notRun,undefined);
  assert.equal(yes.lines.find(l=>l.lineId==='e').notRun,true);
  assert.deepEqual(asked,['Does the page contain Order q7?']);
  // The AI says no: the else branch runs.
  await w.page.evaluate(()=>{window.clicks=0;});
  const no=await compile(w,lines,{provider:ai('Order z9')});
  assert.deepEqual(shown(no),['a:compiled','i:compiled','t:compiled','o:compiled','e:compiled','z:compiled'],errors(no).join());
  assert.equal(await w.page.evaluate(()=>window.clicks||0),0,'the then branch did not run');
  assert.equal(no.lines.find(l=>l.lineId==='t').notRun,true);
  // The same, with a decision at the page itself, and with the lines before it reused from base.
  const decided=[];
  const deciding={...provider(w.base),decideControl:async(question,evidence)=>{decided.push(question);return {schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:true};}};
  const base=[{lineId:'a',steps:[{go:w.base+'/shop'}]}];
  const third=await compile(w,lines,{provider:deciding,base,origins:[w.base]});
  assert.deepEqual(shown(third),['a:reused','i:compiled','t:compiled','o:compiled','e:compiled','z:compiled'],errors(third).join());
  assert.deepEqual(decided,['Does the page contain Order q7?']);
});

// ---- a line inside a block, alone ----

test('a line inside a block compiles alone with only, and upTo may end inside a block',{timeout:120_000},async t=>{
  const w=await shop(t);
  const lines=[line('a','Go to '+w.base+'/'),line('i','If 1 == 1:'),line('t','Click Sign in',{depth:1}),line('u','Verify the Welcome heading is shown',{depth:1}),
    line('z','Verify the Welcome heading is shown')];
  const base=[{lineId:'a',steps:[{go:w.base+'/'}]},{lineId:'i',steps:[]},{lineId:'t',steps:[{click:{role:'button',name:'Sign in'}}]}];
  const log=[];
  await w.page.goto(w.base+'/');
  const only=await compile(w,lines,{only:'u',base,applied:['a','i','t'],provider:provider(w.base,[],log)});
  assert.deepEqual(shown(only),['a:reused','i:reused','t:reused','u:compiled'],errors(only).join());
  assert.equal(log.length,1);
  const alone=await compile(w,lines,{only:'t',base:[base[0],base[1]],provider:provider(w.base,[],log)});
  assert.equal(alone.lines.find(l=>l.lineId==='t').status,'compiled',errors(alone).join());
  assert.equal(alone.lines.some(l=>l.lineId==='u'),false,'nothing after the line is returned');
  const upTo=await compile(w,lines,{upTo:'u',provider:provider(w.base)});
  assert.deepEqual(shown(upTo),['a:compiled','i:compiled','t:compiled','u:compiled'],errors(upTo).join());
  // The depth rules hold for the whole text, also when only one line is compiled.
  await assert.rejects(compile(w,[line('a','Go to '+w.base+'/'),line('b','Click Sign in',{depth:1})],{only:'a',provider:provider(w.base)}),/Indent only under a block/);
  await assert.rejects(compile(w,[line('a','Go to '+w.base+'/'),line('b','Click Sign in'),line('c','Click Sign in',{depth:2})],{upTo:'a',provider:provider(w.base)}),/Indent only under a block/);
});

// ---- a page without JavaScript ----

test('a page whose context has JavaScript turned off compiles go, click, type and checks, and saved rows also select',{timeout:120_000},async t=>{
  const w=await shop(t,{javaScriptEnabled:false});
  const lines=[line('a','Go to '+w.base+'/static'),line('b','Verify the Plain page heading is shown'),line('c','Type Ada into the Name field'),
    line('e','Click Next'),line('f','Verify the Second page heading is shown')];
  const ai=provider(w.base,[[/^Go to/,()=>[{go:w.base+'/static'},{done:true}]],[/Plain page/,()=>[{assertText:{css:'h1',expected:'Plain page'}},{done:true}]],
    [/^Type/,()=>[{type:{css:'#name',value:'Ada'}},{done:true}]],
    [/^Click Next/,()=>[{click:{css:'#next'}},{done:true}]],[/Second page/,()=>[{assertText:{css:'h1',expected:'Second page'}},{done:true}]]]);
  const out=await compile(w,lines,{provider:ai});
  assert.deepEqual(shown(out),lines.map(l=>l.lineId+':compiled'),errors(out).join());
  assert.equal(w.page.url(),w.base+'/static2');
  // A saved step of the same kinds runs there too.
  const again=await compile(w,[line('a','Go to the static page'),line('b','Fill the form')],{base:[{lineId:'a',steps:[{go:w.base+'/static'}]},
    {lineId:'b',steps:[{type:{css:'#name',value:'Ada'}},{select:{css:'#size',option:'large'}},{assertText:{css:'h1',expected:'Plain page'}}]}],origins:[w.base]});
  assert.deepEqual(shown(again),['a:reused','b:reused'],errors(again).join());
});

// ---- compile on run ----

test('compile on run: a runtime line with saved steps keeps them, and a saved step that failed is tried once more from its sentence',{timeout:120_000},async t=>{
  const w=await shop(t);
  const log=[];
  const lines=[line('a','Go to '+w.base+'/'),line('r','Verify the page looks right',{mode:'runtime'}),line('b','Hit Sign in'),line('c','Verify the Welcome heading is shown')];
  const saved=[{lineId:'a',steps:[{go:w.base+'/'}]},{lineId:'r',steps:[{assertText:{css:'h1',expected:'Welcome'}}]},{lineId:'b',steps:[{click:{css:'#gone',timeout:'1s'}}]}];
  const run=(more={})=>compile(w,lines,{base:saved,runtime:{allowed:true},provider:provider(w.base,[],log),...more});
  const plain=await run();
  assert.equal(plain.lines.find(l=>l.lineId==='b').status,'failed','without compile on run the line fails with its own error');
  assert.deepEqual(log,[]);
  const out=await run({onRun:true});
  assert.deepEqual(shown(out),['a:reused','r:runtime','b:compiled','c:compiled'],errors(out).join());
  assert.deepEqual(out.lines[1].steps,saved[1].steps,'the runtime line keeps its saved steps');
  assert.deepEqual(out.lines[2].steps,[{click:{role:'button',name:'Sign in'}}]);
  assert.deepEqual(log,['Hit Sign in','Verify the Welcome heading is shown'],'the failed step was tried once from its sentence');
  // A second failure is the end: the sentence is not tried again.
  log.length=0;
  const twice=await run({onRun:true,provider:provider(w.base,[[/^Hit Sign in/,()=>[{click:{css:'#gone2',timeout:'1s'}},{done:true}]]],log)});
  assert.equal(twice.lines.find(l=>l.lineId==='b').status,'failed');
  assert.deepEqual(log,['Hit Sign in']);
  assert.equal(twice.lines.some(l=>l.lineId==='c'&&l.status==='compiled'),false);
});

test('compile on run: a base entry with keep is never tried again from its sentence',{timeout:120_000},async t=>{
  const w=await shop(t);
  const log=[];
  const lines=[line('a','Go to '+w.base+'/'),line('b','Hit Sign in'),line('c','Verify the Welcome heading is shown')];
  const saved=keep=>[{lineId:'a',steps:[{go:w.base+'/'}]},{lineId:'b',steps:[{click:{css:'#gone',timeout:'1s'}}],...(keep?{keep:true}:{})}];
  const run=keep=>compile(w,lines,{base:saved(keep),onRun:true,provider:provider(w.base,[],log)});
  const kept=await run(true);
  assert.equal(kept.lines.find(l=>l.lineId==='b').status,'failed','the edited line fails with its own error');
  assert.deepEqual(log,[],'the sentence was not given to the provider');
  const plain=await run(false);
  assert.equal(plain.lines.find(l=>l.lineId==='b').status,'compiled','without keep the line is tried from its sentence');
  assert.deepEqual(log.slice(0,1),['Hit Sign in']);
});

test('compile on run: one budget of calls covers every pass of the retry',{timeout:120_000},async t=>{
  const w=await shop(t);
  const log=[];
  const lines=[line('a','Go to '+w.base+'/'),line('b','Hit Sign in'),line('c','Verify the Welcome heading is shown')];
  const saved=[{lineId:'a',steps:[{go:w.base+'/'}]},{lineId:'b',steps:[{click:{css:'#gone',timeout:'1s'}}]},{lineId:'c',steps:[{assertText:{css:'#gone',expected:'x',timeout:'1s'}}]}];
  const out=await compile(w,lines,{base:saved,onRun:true,budget:{calls:1},provider:provider(w.base,[],log)});
  assert.equal(log.length,1,'only one call was made in all passes: '+log.join());
  assert.equal(out.lines.find(l=>l.lineId==='b').status,'compiled');
  const second=out.lines.find(l=>l.lineId==='c');
  assert.equal(second.status,'failed');
  assert.equal(second.reason,'budget');
});

test('compile on run: a value that an earlier line stored is known when a later saved line is compiled again',{timeout:120_000},async t=>{
  const w=await shop(t);
  const lines=[line('a','Go to '+w.base+'/'),line('s','Remember the heading as @t'),line('b','Type @t into the user field')];
  const saved=[{lineId:'a',steps:[{go:w.base+'/'}]},{lineId:'s',steps:[{storeText:{css:'h1'},save:'t'}]},{lineId:'b',steps:[{type:{css:'#nope',value:'${t}'}}]}];
  const out=await compile(w,lines,{base:saved,onRun:true,provider:provider(w.base,[[/^Type @t/,()=>[{type:{css:'#user',value:'${t}'}},{done:true}]]])});
  assert.deepEqual(shown(out),['a:reused','s:reused','b:compiled'],errors(out).join());
  assert.equal(await w.page.inputValue('#user'),'Welcome');
});

// Every call crosses JSON, as it would over a network.
const json=value=>value===undefined?undefined:JSON.parse(JSON.stringify(value));
test('compile on run over messages: a value that an earlier line stored is known when a later saved line is compiled again',{timeout:120_000},async t=>{
  const w=await shop(t);
  const session=playwrightPageSession(w.page,w.execute);
  const page={snapshot:async o=>json(await session.snapshot(json(o))),execute:async(s,o)=>json(await session.execute(json(s),json(o))),
    count:async l=>json(await session.count(json(l))),findText:async text=>json(await session.findText(text))};
  const lines=[line('a','Go to '+w.base+'/'),line('s','Remember the heading as @t'),line('b','Type @t into the user field')];
  const saved=[{lineId:'a',steps:[{go:w.base+'/'}]},{lineId:'s',steps:[{storeText:{css:'h1'},save:'t'}]},{lineId:'b',steps:[{type:{css:'#nope',value:'${t}'}}]}];
  const out=await compile(w,lines,{page,origins:[w.base],base:saved,onRun:true,provider:provider(w.base,[[/^Type @t/,()=>[{type:{css:'#user',value:'${t}'}},{done:true}]]])});
  assert.deepEqual(shown(out),['a:reused','s:reused','b:compiled'],errors(out).join());
  assert.equal(await w.page.inputValue('#user'),'Welcome');
});

test('compile on run: one budget of tokens covers every pass of the retry',{timeout:120_000},async t=>{
  const w=await shop(t);
  const lines=[line('a','Go to '+w.base+'/'),line('b','Hit Sign in'),line('c','Verify the Welcome heading is shown')];
  const saved=[{lineId:'a',steps:[{go:w.base+'/'}]},{lineId:'b',steps:[{click:{css:'#gone',timeout:'1s'}}]},{lineId:'c',steps:[{assertText:{css:'#gone',expected:'x',timeout:'1s'}}]}];
  // Each call costs 10 tokens, and tokens() counts all passes, as the contract says.
  const ai=provider(w.base),ask=ai.compile;
  let used=0;
  ai.tokens=()=>used;
  ai.compile=async(...args)=>{used+=10;return ask(...args);};
  const out=await compile(w,lines,{base:saved,onRun:true,budget:{tokens:10},provider:ai});
  assert.equal(used,10,'a second call would be over the budget');
  assert.equal(out.lines.find(l=>l.lineId==='c').reason,'budget');
});

test('a masked config or virtual service value is never written to a file, and the compile still uses it',{timeout:120_000},async t=>{
  const w=await shop(t);
  const root=await mkdtemp(join(tmpdir(),'masked-root-'));
  const saved=process.env.TMPDIR;
  process.env.TMPDIR=root;
  t.after(async()=>{process.env.TMPDIR=saved;await rm(root,{recursive:true,force:true});});
  const found=[];
  const watching=provider(w.base,[[/^Type /,text=>[{type:{css:'#user',value:/\$\{[\w.]+\}/.exec(text)[0]}},{done:true}]]]);
  const reply=watching.compile;
  watching.compile=async(...args)=>{
    for(const name of await readdir(root,{recursive:true,withFileTypes:true}))
      if(name.isFile())found.push(await readFile(join(name.parentPath,name.name),'utf8'));
    return reply(...args);
  };
  const references=[{kind:'config',name:'CODE',value:'config-hidden-4711',masked:true},{kind:'vs',name:'SVC',value:'vs-hidden-4712',masked:true}];
  for(const [reference,value] of [['${config.CODE}','config-hidden-4711'],['${vs.SVC}','vs-hidden-4712']]){
    const out=await compile(w,[line('a','Go to '+w.base+'/'),line('b','Type '+reference+' into the user field')],{references,provider:watching});
    assert.deepEqual(out.lines.map(row=>row.status),['compiled','compiled'],out.lines.map(row=>row.error).join());
    assert.equal(await w.page.inputValue('#user'),value,'the compile used the value');
  }
  assert.ok(found.length>0);
  for(const value of ['config-hidden-4711','vs-hidden-4712'])assert.ok(!found.some(text=>text.includes(value)),'no file holds '+value);
});

test('a later call knows what the lines before it stored, when the host hands `stored` back, and a masked value is not serialized',{timeout:120_000},async t=>{
  const w=await shop(t);
  const base=[{lineId:'a',steps:[{go:w.base+'/'},{storeTitle:true,save:'title'},{storeText:{css:'#note'},save:'copy'}]},
    {lineId:'b',steps:[{click:{css:'#gone',timeout:'1s'}}],keep:true}];
  // The page shows a text that is a secret of the caller, and a step stores it.
  const secrets=[{name:'password',value:'Order q7 is ready'}];
  const first=await compile(w,[line('a','Open the shop'),line('b','Press the button')],{base,secrets,onRun:true,origins:[w.base]});
  assert.deepEqual(shown(first),['a:reused','b:failed']);
  assert.deepEqual(first.stored.map(row=>[row.kind,row.name,row.masked,row.value]),
    [['variable','title',false,'Shop'],['variable','copy',true,'Order q7 is ready']]);
  assert.ok(!JSON.stringify(first).includes('Order q7'),'a result that is saved holds no masked value');
  assert.ok(!inspect(first,{depth:9}).includes('Order q7'),'nor does one that is logged');
  const next=await compile(w,[line('a','Open the shop'),line('c','Type both into the field')],{secrets,applied:['a'],references:first.stored,origins:[w.base],
    base:[base[0],{lineId:'c',steps:[{type:{css:'#user',value:'${title}|${copy}'}}]}]});
  assert.deepEqual(errors(next),[]);
  assert.equal(await w.page.inputValue('#user'),'Shop|Order q7 is ready');
  assert.ok(!JSON.stringify([next.lines,next.events]).includes('Order q7'));
});

// Bug: an address, a header or a token that the general redaction already hides did not count as masked.
test('a stored value counts as masked when it holds a secret in any form',()=>{
  const token='eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl';
  for(const value of ['hunter2pass','https://x.test/reset?token=hunter2pass','password=hunter2pass','https://u:hunter2pass@x.test/','Bearer hunter2pass','{"access_token":"hunter2pass"}','a '+Buffer.from('hunter2pass').toString('base64'),token])
    assert.equal(holdsSecret(value,secretForms(['hunter2pass',token])),true,value);
  for(const value of ['','Shop','Order 17 is ready','  two  spaces\n','https://x.test/orders/17?page=2'])
    assert.equal(holdsSecret(value,secretForms(['hunter2pass',token])),false,value);
  // Bug: a secret with a character that nobody sees was not found in itself.
  for(const secret of ['ab\u200dcdEF12','\u0001abcdef','Aa1!\u200bzz'])assert.equal(holdsSecret(secret,secretForms([secret])),true,JSON.stringify(secret));
});

test('what a page script threw is hidden and read in the same way in the message and in the failure list',()=>{
  const texts=(thrown,secret='hunter2pass')=>{
    const failures=collectFailures(),error=scriptThrew(thrown);
    failures.add({scenario:'main',step:{scriptEval:{code:'x()'}},label:'b',elapsedMs:1,secrets:()=>[secret],error});
    return [failures.list(()=>({path:'steps[0]'}))[0].failure.reason,rowMessage(error,masker([secret]),undefined,thrownMasker([secret]))];
  };
  // A general pattern must not take a part of a known secret and leave the rest of it.
  for(const secret of ['Zq9!x sam@shop.test #TAILPART','Kp!token=abc TAILPART','eyJab.cd!TAILPART','https://a:b@h TAILPART','Bearer abc TAILPART','<token>a</token> TAILPART'])
    for(const text of [...texts('refused '+secret+' here',secret),...texts('refused '+secret.toUpperCase()+' here',secret)])
      assert.match(text,/^the page script threw: refused \[redacted\] here$/i);
  // The page cuts a long text, and joined spaces bring the end where it cut into view.
  for(const end of ['hunter2pass','jane.doe@corp.test','https://bob:Pa55word@shop.test/','Bearer A1b2C3d4E5'])for(const left of [4,8,end.length-1])
    for(const text of texts('x'+' '.repeat(9_999-left)+end.slice(0,left)))assert.match(text,/^the page script threw: …$/i);
  // Bug: the failure list, which is saved, kept the values of an address.
  for(const text of texts('bad redirect https://shop.test/cb?code=SplxlOBeZQQYbYS6&sid=abc123def'))
    assert.match(text,/^the page script threw: bad redirect https:\/\/shop\.test\/cb\?code=\*+&sid=\*+$/i);
  // Bug: the page decides how long the text is, and one of the patterns took half a minute for this one.
  const started=performance.now();
  for(const text of texts('token.'.repeat(1666)))assert.match(text,/^the page script threw: token\./i);
  assert.ok(performance.now()-started<5000,'took '+Math.round(performance.now()-started)+' ms');
  // The text is hidden before it is cut: a token that is longer than the message has its end behind the cut.
  const long='A1b2C3d4'.repeat(1500);
  for(const thrown of ['rejected eyJhbGci.'+long.slice(0,1200)+'.sig','rejected eyJhbGci.'+long,'login failed: {"access_token":"'+long.slice(0,1200)+'","x":1}',
    'login failed: {"access_token":"'+long,'z'.repeat(150)+' '+'hunter2pass '.repeat(60)+'end'])
    for(const text of texts(thrown.slice(0,10_000)))assert.doesNotMatch(text,/A1b2|hunt/,text);
});

// Bug: a long word without a sign took seconds in three of the patterns.
test('the general patterns hide what they name and stay fast on one long word',()=>{
  for(const [text,shown] of [['at -jane.doe@corp.test now','at [REDACTED] now'],['1http://bob:pw@shop.test/a','1http://[REDACTED]@shop.test/a'],['.x-eyJab.cd.ef end','.x-[REDACTED] end'],['a@b eyJab http://shop.test/a@b','a@b eyJab http://shop.test/a@b']])
    assert.equal(redactEvidenceText(text),shown);
  const started=performance.now();
  for(const part of ['a.','a+','eyJ-','eyJ-a.','a@b.','token.'])redactEvidenceText(part.repeat(20_000));
  assert.ok(performance.now()-started<5000,'took '+Math.round(performance.now()-started)+' ms');
});

test('a page script that throws says what it threw, masked and cut, and other browser errors stay general',{timeout:120_000},async t=>{
  const w=await shop(t);
  const secrets=[{name:'password',value:'pw-7311'}];
  const thrown="throw new Error('no basket for pw-7311 '+'x'.repeat(900))";
  const out0=await compile(w,[line('a','Open the shop'),line('b','Fill the basket')],{secrets,origins:[w.base],
    base:[{lineId:'a',steps:[{go:w.base+'/'}]},{lineId:'b',steps:[{scriptEval:{vars:{},code:thrown}}]}]});
  const [error]=errors(out0);
  assert.match(error,/^The page script threw: no basket for \S+ x+…$/);
  assert.ok(error.length<=500&&!error.includes('pw-7311'),error);
  // Bug: the text was cut before the spaces of a page text were joined, which brought the first half of a secret into view.
  const wide=await compile(w,[line('a','Open the shop'),line('b','Fill the basket')],{secrets,origins:[w.base],
    base:[{lineId:'a',steps:[{go:w.base+'/'}]},{lineId:'b',steps:[{scriptEval:{vars:{},code:"throw new Error('x'+' '.repeat(993)+'PW-7311')"}}]}]});
  assert.doesNotMatch(errors(wide)[0],/PW-/i);
  // A script without `vars` is executed in another way.
  await assert.rejects(w.execute({scriptEval:{code:thrown}}),failed=>{
    assert.equal(failed.message,'Browser scriptEval: failed, check the page and selector','the thrown text is not part of the message, which the AI reads');
    assert.match(rowMessage(failed,masker(['pw-7311'])),/^The page script threw: no basket for \[redacted\] x+…$/);
    const failures=collectFailures();
    failures.add({scenario:'main',step:{scriptEval:{code:'x()'}},label:'b',elapsedMs:1,secrets:()=>['pw-7311'],error:failed});
    const [row]=failures.list(()=>({path:'steps[0]'}));
    assert.match(row.failure.reason,/^the page script threw: no basket for \[redacted\] x+…$/);
    return true;
  });
  // Bug: only the plain spelling was hidden, and a JSON error quotes the start of the text that it could not read.
  const hidden=['p@ss w0rd','sk9Qz7LmT4-secret-part-of-a-token'];
  for(const code of ["throw new Error('bad address https://x.test/u/p%40ss%20w0rd')","JSON.parse('sk9Qz7LmT4-secret-part-of-a-token')","throw new Error('log in '+btoa('p@ss w0rd'))"])
    await assert.rejects(w.execute({scriptEval:{code}}),failed=>{
      const failures=collectFailures();
      failures.add({scenario:'main',step:{scriptEval:{code:'x()'}},label:'b',elapsedMs:1,secrets:()=>hidden,error:failed});
      const texts=[failures.list(()=>({path:'steps[0]'}))[0].failure.reason,rowMessage(failed,masker(hidden),undefined,thrownMasker(hidden))];
      for(const text of texts){
        assert.match(text,/page script threw: (bad address|Unexpected|log in)/i);
        assert.doesNotMatch(text,/p%40ss|sk9Qz|cEBzcyB3MHJk/,text);
      }
      return true;
    });
  assert.equal(await w.execute({scriptEval:{code:'return 7'}}),7);
  const out=await compile(w,[line('a','Open the shop'),line('b','Read the script')],{origins:[w.base],
    base:[{lineId:'a',steps:[{go:w.base+'/'}]},{lineId:'b',steps:[{scriptEval:{vars:{},code:'return ('}}]}]});
  assert.match(errors(out)[0],/failed, check the page and selector/);
});

// Bug: a kept step that the project cannot load was blamed on the next sentence.
test('a kept step that is refused while the project loads fails its own line',{timeout:90_000},async t=>{
  const w=await shop(t);await w.page.goto(w.base+'/');
  const click={click:{role:'button',name:'Sign in'}};
  const lines=[line('a','Click Sign in'),line('b','Verify the Welcome heading is shown'),line('c','Click Sign in')];
  for(const [bad,reason] of [
    [{click:{}},/click requires arguments/],
    [{assertEval:'document.title === "Shop"'},/does not support hooks, browser scripts/],
    [{...click,extra:1},/^Unknown key extra\./],
    [{transaction:'pay',steps:[click,{assertEval:'1'}]},/does not support hooks, browser scripts/],
  ]){
    const out=await compileLines({lines,base:[{lineId:'a',steps:[click],keep:true},{lineId:'b',steps:[bad],keep:true},{lineId:'c',steps:[click],keep:true}],
      page:w.page,runtime:{allowed:false},secrets:[],references:[],flows:[],pages:{},provider:provider(w.base),onEvent(){},signal:w.signal});
    const failed=out.lines.filter(item=>item.status==='failed');
    assert.deepEqual(failed.map(item=>item.lineId),['b'],JSON.stringify([bad,out.lines]));
    assert.match(failed[0].error,reason);
  }
});
