// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runJourney} from '@maxoperf/miniperf';
import {launchBrowser} from '../dist/journey/browser.js';
import {createVariables} from '../dist/journey/variables.js';

const browserName=process.env.MINIPERF_WAIT_BROWSER;
const executablePath=browserName?undefined:process.env.MINIPERF_TEST_CHROME;
const native={skip:!browserName && !executablePath && 'Set MINIPERF_TEST_CHROME to a Chrome executable',timeout:60000};

async function fixture(t,body='',{timeout='10s',files=false}={}) {
  const root=await mkdtemp(join(tmpdir(),'saved-values-'));
  let session;
  t.after(async()=>{try{await session?.close();}finally{await rm(root,{recursive:true,force:true});}});
  session=await launchBrowser(browserName??'chrome',{executablePath,timeout},new AbortController().signal,files?join(root,'files'):undefined);
  await session.page.setContent('<body>'+body);
  const timed=async step=>{const start=Date.now();await session.execute(step);return Date.now()-start;};
  return {root,session,timed,read:code=>session.page.evaluate(code)};
}

async function eventsFile(t) {
  const dir=await mkdtemp(join(tmpdir(),'saved-values-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'events');
  return {file,read:async()=>(await readFile(file,'utf8')).trim().split('\n').map(line=>JSON.parse(line))};
}

async function serve(t,handler) {
  const server=createServer(handler);
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>{server.closeAllConnections();server.close();});
  return 'http://127.0.0.1:'+server.address().port;
}
const html=(res,body)=>res.writeHead(200,{'content-type':'text/html'}).end('<!doctype html>'+body);

test('submit waits for a button that is hidden or disabled, and acts at once on a form or a hidden input',native,async t=>{
  const {session,timed,read}=await fixture(t,`<form id="f"><input type="hidden" id="token"><button id="hidden" style="display:none">Send</button>
    <button id="off" disabled>Send</button></form><div style="position:fixed;inset:0;background:#eee"></div>`);
  await read(()=>{window.sent=0;document.querySelector('#f').onsubmit=event=>{event.preventDefault();window.sent++;};});
  for(const target of ['#f','#token']) assert.ok(await timed({submit:target})<2000,target);
  await read(()=>document.querySelector('div').remove());
  for(const [target,release] of [['#hidden',"document.querySelector('#hidden').style.display=''"],['#off',"document.querySelector('#off').disabled=false"]]) {
    await session.page.evaluate(code=>{setTimeout(code,700);},release);
    assert.ok(await timed({submit:target})>=600,target);
  }
  assert.equal(await read(()=>window.sent),4);
});

test('keys and press wait while their control is hidden or disabled, but not for a file input',native,async t=>{
  const {session,timed,read}=await fixture(t,'<input id="hidden" style="display:none"><input id="off" disabled><input type="file" id="file" style="display:none">');
  for(const [step,release] of [[{keys:{target:'#hidden',text:'a'}},"document.querySelector('#hidden').style.display=''"],
    [{press:{target:'#off',key:'b'}},"document.querySelector('#off').disabled=false"]]) {
    await session.page.evaluate(code=>{setTimeout(code,700);},release);
    assert.ok(await timed(step)>=600,release);
  }
  assert.deepEqual(await read(()=>[document.querySelector('#hidden').value,document.querySelector('#off').value]),['a','b']);
  // A hidden file input stays hidden: waiting for it would only cost time.
  await session.page.evaluate(()=>{document.querySelector('#file').addEventListener('keydown',()=>{});});
  const took=await timed({press:{target:'#file',key:'Tab'}}).catch(()=>0);
  assert.ok(took<3000,String(took));
});

// The same way as `miniperf run --trust-tools`, which hands every browser step its healing options.
async function run(t,body,steps,extra={},options={}) {
  const origin=await serve(t,(req,res)=>html(res,body));
  const dir=await mkdtemp(join(process.cwd(),'.saved-values-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'a.txt'),'one');
  const file=join(dir,'miniperf.yaml');
  await writeFile(file,JSON.stringify({scenarios:{s:{browser:{executablePath,timeout:'5s'},steps:[{go:origin},...steps(dir)]}},...extra}));
  return runJourney(file,{signal:t.signal,trustTools:true,directory:join(dir,'out'),...options});
}

test('a trusted run gives a file input the file that type names',native,async t=>{
  const result=await run(t,'<input type="file" onchange="document.title=this.files[0].name+\' \'+this.files[0].size">',
    dir=>[{type:{target:'input',value:join(dir,'a.txt')}},{assertTitle:'a.txt 3'}]);
  assert.equal(result.failed,0);
  const relative=await run(t,'<input type="file" onchange="document.title=this.files[0].name">',
    ()=>[{type:{css:'input',value:'a.txt'}},{assertTitle:'a.txt'}]);
  assert.equal(relative.failed,0);
});

test('a page cannot choose the file that a file input gets',native,async t=>{
  const events=await eventsFile(t);
  await assert.rejects(run(t,'<b>a.txt</b><input type="file" onchange="document.title=this.files[0].name">',
    ()=>[{storeText:{css:'b'},save:'path'},{type:{css:'input',value:'${path}'}}],{},{stepEvents:events.file}),
  /write the name of a project file in the step itself/);
  assert.deepEqual((await events.read()).filter(event=>event.state!=='started').map(event=>event.state),['passed','passed','failed']);
});

test('a file input takes no file outside the project and no folder, an empty value clears it, and /dev/null is an empty file',native,async t=>{
  for(const [body,value] of [['<input type="file">','/etc/hostname'],['<input type="file">','../package.json'],['<input type="file" webkitdirectory>','.'],['<input type="file">','missing.txt']])
    await assert.rejects(run(t,body,()=>[{type:{css:'input',value}}]),/write the name of a project file/,value);
  const cleared=await run(t,'<input type="file" onchange="document.title=\'files \'+this.files.length">',
    ()=>[{type:{css:'input',value:'a.txt'}},{assertTitle:'files 1'},{type:{css:'input',value:''}},{assertTitle:'files 0'},{type:{css:'input',value:'/dev/null'}},{assertTitle:'files 1'}]);
  assert.equal(cleared.failed,0);
});

test('the address of a go step holds no user name and password',native,async t=>{
  const events=await eventsFile(t);
  const result=await run(t,'<h1>In</h1>',()=>[],{},{stepEvents:events.file});
  assert.equal(result.failed,0);
  const origin=(await events.read()).find(event=>event.url).url;
  const second=await eventsFile(t);
  await run(t,'',()=>[{go:origin.replace('//','//admin:p@ss@')+'/x?a=1@2'}],{},{stepEvents:second.file}).catch(()=>{});
  assert.equal((await second.read()).filter(event=>event.url).at(-1).url,origin+'/x?a=1@2');
});

test('a repeated check goes on while the page is replaced',native,async t=>{
  const origin=await serve(t,(req,res)=>html(res,req.url==='/done' ? '<h1>Done</h1>' : '<script>setTimeout(()=>location.href="/"+(+location.pathname.slice(1)+1>30?"done":+location.pathname.slice(1)+1),20)</script>'));
  const {session}=await fixture(t);
  await session.execute({go:origin});
  await session.execute({assertEval:{expression:'new Promise(done=>setTimeout(()=>done(location.pathname==="/done"),30))',timeout:'9s'}});
});

test('submit does not wait for a hidden text field',native,async t=>{
  const {timed,read}=await fixture(t,'<form onsubmit="event.preventDefault();window.sent=1"><input id="q" style="display:none"></form>');
  assert.ok(await timed({submit:'#q'})<3000);
  assert.equal(await read(()=>window.sent),1);
});

test('a page that never finishes loading does not slow down every check',native,async t=>{
  const origin=await serve(t,(req,res)=>{
    if(req.url==='/never.png')return;
    html(res,req.url==='/' ? '<a href="/next">Next</a>' : '<h1>Next</h1><img src="/never.png">');
  });
  const {session,timed}=await fixture(t,'',{timeout:'2s'});
  await session.execute({go:origin});
  await session.execute({click:'a'});
  await session.execute({assertText:{css:'h1',expected:'Next'}});
  assert.ok(await timed({assertText:{css:'h1',expected:'Next'}})<1500);
});

test('a page script waits for a page that another script just opened',native,async t=>{
  const origin=await serve(t,(req,res)=>{
    if(req.url==='/next')return void setTimeout(()=>html(res,'<h1>Next</h1>'),300);
    html(res,'<button onclick="setTimeout(()=>{location.href=\'/next\'},5)">Next</button>');
  });
  const {session,read}=await fixture(t);
  await session.execute({go:origin});
  await session.execute({click:'button'});
  await session.execute({scriptEval:{code:'document.title=document.querySelector("h1").textContent'}});
  assert.equal(await read(()=>document.title),'Next');
});

test('a value that a step makes of a secret is hidden as a whole, also by code that the process preloads',native,async t=>{
  const kept=[],hook=Symbol.for('miniperf.hides');
  globalThis[hook]=value=>kept.push(value);
  t.after(()=>{delete globalThis[hook];});
  const events=await eventsFile(t);
  const origin=await serve(t,(req,res)=>html(res,'<h1>Shop</h1>'));
  const result=await run(t,'<h1>Shop</h1>',()=>[
    {storeString:'copy:${secret.TOKEN}',save:'copied'},
    {storeEval:{expression:"vars.token.split('').reverse().join('')",vars:{read:['token']}},save:'turned'},
    {storeEval:"'${token}'.toUpperCase()",save:'plain'},
    {storeEval:{expression:"vars.token.startsWith('hunter')",vars:{read:['token']}},save:'answer'},
    {storeEval:{expression:"'plain-value'",vars:{read:['open']}},save:'open2'},
    {go:origin+'/?a=${copied}&b=${turned}'},{go:origin+'/?c=open'}],
    {variables:{token:'${secret.TOKEN}',open:'shown'}},{secrets:{TOKEN:'hunter2secret'},platformRun:true,stepEvents:events.file});
  assert.equal(result.failed,0);
  assert.deepEqual(kept.sort(),['HUNTER2SECRET','copy:hunter2secret','terces2retnuh']);
  const urls=(await events.read()).filter(event=>event.state==='passed'&&event.url).map(event=>event.url);
  assert.equal(urls.at(-1),origin+'/?c=open');
  assert.doesNotMatch(urls.at(-2),/copy|hunter|terces/);
});

test('after a test closes its last window, the next iteration starts in an empty one',native,async t=>{
  const result=await run(t,'<h1>Shop</h1>',()=>[{assertText:{css:'h1',expected:'Shop'}},{closeWindow:true}],
    {execution:[{scenario:'s',concurrency:1,iterations:2}]});
  assert.deepEqual([result.completed,result.failed],[2,0]);
});

test('submit on an element inside a form sends that form',native,async t=>{
  const {session,read}=await fixture(t,'<form><span id="word">Send</span></form>');
  await read(()=>{document.forms[0].onsubmit=event=>{event.preventDefault();window.sent=true;};});
  await session.execute({submit:'#word'});
  assert.equal(await read(()=>window.sent),true);
});

test('an action that opens a page ends when that page has loaded',native,async t=>{
  const origin=await serve(t,(req,res)=>{
    if(req.url==='/next') return void setTimeout(()=>html(res,'<h1>Next</h1><img src="/image">'),300);
    if(req.url==='/image') return void setTimeout(()=>res.end(),700);
    if(req.url==='/never') return html(res,'<h1>Never done</h1><img src="/hangs">');
    if(req.url==='/hangs') return;
    if(req.url==='/empty') return res.writeHead(204).end();
    if(req.url==='/file') return res.writeHead(200,{'content-disposition':'attachment; filename="a.txt"'}).end('a');
    html(res,['next','never','empty','file'].map(name=>`<a href="/${name}">${name}</a>`).join(' '));
  });
  const {session,timed,read}=await fixture(t);
  await session.execute({go:origin});
  await session.execute({click:{linktext:'next'}});
  assert.deepEqual(await read(()=>[location.pathname,document.readyState]),['/next','complete']);
  await session.execute({go:origin});
  for(const name of ['empty','file']) {
    const took=await timed({click:{linktext:name}});
    assert.ok(took<3000,name+' took '+took);
  }
  // It waits as long as the step may, and neither this step nor the next one fails.
  const took=await timed({click:{linktext:'never',timeout:'2s'}});
  assert.ok(took>=1500&&took<6000,String(took));
  await session.execute({assertText:{css:'h1',expected:'Never done',timeout:'2s'}});
});

test('type with keystrokes presses each key, and sets fields that have an editor of their own',native,async t=>{
  const {session,read}=await fixture(t,`<form><input id="name" value="old"><textarea id="note"></textarea></form>
    <input type="date" id="day"><input type="time" id="hour"><input type="color" id="ink"><input type="range" id="level">`);
  await read(()=>{window.pressed=[];document.addEventListener('keydown',event=>window.pressed.push(event.key));});
  const type=(css,value)=>session.execute({type:{target:css,value,keystrokes:true}});
  await type('#note','a\nb');
  assert.deepEqual(await read(()=>window.pressed.splice(0)),['a','Enter','b']);
  await type('#name','Ada');
  assert.equal(await read(()=>document.querySelector('#name').value),'Ada');
  assert.deepEqual((await read(()=>window.pressed.splice(0))).slice(-3),['A','d','a']);
  await session.execute({typeSecret:{target:'#name',value:'pw',keystrokes:true}});
  assert.deepEqual((await read(()=>window.pressed.splice(0))).slice(-2),['p','w']);
  for(const [css,value] of [['#day','2026-03-04'],['#hour','09:30'],['#ink','#ff0000'],['#level','7']]) {
    await type(css,value);
    assert.equal(await session.page.locator(css).inputValue(),value,css);
  }
});

test('keys and press type a text at the end of a field, and take a key or a text',native,async t=>{
  const {session,read}=await fixture(t,'<input id="name" value="Ada"><div id="rich" contenteditable="true">one</div><input id="other" value="ab">');
  await session.execute({keys:{target:'#name',text:' L'}});
  await session.execute({press:{target:'#rich',text:' two'}});
  await session.execute({press:{target:'#other',key:'c'}});
  // `text` beside a selector is what the step types, not a second selector.
  await session.execute({keys:{css:'#other',text:'d'}});
  assert.deepEqual(await read(()=>[document.querySelector('#name').value,document.querySelector('#rich').textContent,document.querySelector('#other').value]),
    ['Ada L','one two','abcd']);
  for(const step of [{keys:{target:'#name'}},{press:{target:'#name',key:'a',text:'a'}}])
    await assert.rejects(session.execute(step),/expected a key or a text/);
});

test('type into a file input gives it the file, only where the run allows it',native,async t=>{
  const {root,session,read}=await fixture(t,'<input type="file" id="f" style="display:none">',{files:true,timeout:'3s'});
  const file=join(root,'a.txt');
  await writeFile(file,'one');
  await session.execute({type:{target:'#f',value:file}},{},{typedFile:file});
  assert.equal(await read(()=>document.querySelector('#f').files[0].name),'a.txt');
  const untrusted=await fixture(t,'<input type="file" id="f">',{timeout:'2s'});
  await assert.rejects(untrusted.session.execute({type:{target:'#f',value:file}}));
  assert.equal(await untrusted.read(()=>document.querySelector('#f').files.length),0);
});

test('windows are found by name, and closing the last one leaves an empty one',native,async t=>{
  const origin=await serve(t,(req,res)=>html(res,req.url==='/'?'<button onclick="window.open(\'/receipt\',\'receipt\')">Open</button>':'<h1>Receipt</h1>'));
  const {session}=await fixture(t);
  await session.execute({go:origin});
  await session.execute({click:'button'});
  await session.execute({switchWindow:'receipt'});
  await session.execute({assertText:{css:'h1',expected:'Receipt'}});
  await session.execute({switchWindow:0});
  await session.execute({closeWindow:'receipt'});
  assert.equal(session.page.context().pages().length,1);
  await assert.rejects(session.execute({switchWindow:{target:'receipt',timeout:'200ms'}}),/window not found/);
  await session.execute({closeWindow:true});
  assert.equal(await session.execute({storeUrl:true}),'about:blank');
  await session.execute({go:origin});
});

test('a named screenshot that is taken again is saved under the next number',native,async t=>{
  const {root,session}=await fixture(t,'<p>Shop</p>',{files:true});
  for(let i=0;i<3;i++) await session.execute({screenshot:'shop.png'});
  const names=(await readdir(join(root,'files'),{recursive:true})).filter(name=>name.endsWith('.png')).map(name=>name.split('/').at(-1));
  assert.deepEqual(names.sort(),['shop-2.png','shop-3.png','shop.png']);
});

test('select with one word prefers the visible text over a value',native,async t=>{
  const {session,read}=await fixture(t,'<select><option value="Blue">Sky</option><option value="b">Blue</option><option value="r">Red</option></select>');
  const chosen=async option=>{await session.execute({select:{css:'select',option}});return read(()=>document.querySelector('select').value);};
  assert.equal(await chosen('Blue'),'b');
  assert.equal(await chosen('r'),'r');
});

test('storeValue and assertValue read the value of buttons, options and outputs',native,async t=>{
  const {session}=await fixture(t,'<button value="buy">Buy</button><select><option id="o" value="l">Large</option></select><output>42</output>');
  for(const [css,expected] of [['button','buy'],['#o','l'],['output','42']]) {
    assert.equal(await session.execute({storeValue:css}),expected);
    await session.execute({assertValue:{css,expected}});
  }
});

test('assertEval with a timeout repeats until it holds, with and without vars',native,async t=>{
  const {session,read}=await fixture(t);
  const later=()=>read(()=>{window.done=false;setTimeout(()=>{window.done=true;},500);});
  const scope=createVariables({variables:{want:'true'}},process.cwd()).user(1)(1);
  for(const vars of [undefined,{read:['want']}]) {
    const step={expression:vars?'String(window.done)===vars.want':'window.done',...(vars&&{vars})};
    await later();
    await assert.rejects(session.execute({assertEval:step},scope),/did not match/);
    await session.execute({assertEval:{...step,timeout:'3s'}},scope);
  }
  const start=Date.now();
  await assert.rejects(session.execute({assertEval:{expression:'vars.nothing==1',vars:{read:['nothing']},timeout:'5s'}},scope));
  assert.ok(Date.now()-start<2000);
});

test('an object that holds itself, a very deep one and a very long list are hidden like any other', () => {
  const vars=createVariables({},'.',{secrets:{PIN:'Tr0ub4dor'}});
  const own={token:'a token/77'};own.own=own;
  let deep={token:'deep-value'};
  for(let i=0;i<50_000;i++)deep={deep};
  vars.mark('deep-value');
  assert.deepEqual(vars.marksIn(own),[]);
  assert.deepEqual(vars.marksIn(deep),['deep-value']);
  for(const [value,text] of [[own,'a token/77'],[Array.from({length:100_000},(_,i)=>'entry-'+i),'entry-99999']]) {
    assert.equal(vars.contains(value),false);
    vars.mark(value);
    assert.equal(vars.contains(value),true);
    assert.ok(vars.marksIn(text).includes(text));
    assert.equal(vars.redact('seen '+text),'seen [REDACTED]');
  }
  const start=performance.now();
  for(let i=0;i<20;i++)vars.redact('Browser click: timed out after 5000ms waiting for the target');
  assert.ok(performance.now()-start<5000,'masking a line must stay fast after many values');
});

test('a link in a locator list is found by the text people see',native,async t=>{
  const {session,read}=await fixture(t,`<h2>Hello Bob</h2><a href="#a" aria-label="Account">Hello  <b>Bob</b></a>
    <a href="#b" style="text-transform:uppercase">Your orders (2)</a><a href="#c">15" screen</a>`);
  for(const [value,hash] of [['Hello Bob','#a'],['YOUR ORDERS (2)','#b'],['15" screen','#c']]) {
    await session.execute({click:{locators:[{by:'linktext',value}]}});
    assert.equal(await read(()=>location.hash),hash);
  }
});

test('frames of a frameset are found by name and by number',native,async t=>{
  const origin=await serve(t,(req,res)=>html(res,req.url==='/'?'<frameset cols="50%,50%"><frame name="menu" src="/menu"><frame name="main" src="/main"></frameset>':'<title>x</title><p id="here">'+req.url));
  const {session}=await fixture(t);
  await session.execute({go:origin});
  for(const [frame,text] of [['name=main','/main'],['index=0','/menu']]) {
    await session.execute({switchFrame:frame});
    await session.execute({assertText:{target:'#here',expected:text}});
    await session.execute({switchFrame:'default'});
  }
});
