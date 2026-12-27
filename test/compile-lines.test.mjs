// tier: integration
import assert from 'node:assert/strict';
import test from 'node:test';
import {launchBrowser} from '../dist/journey/browser.js';
import {playwrightPageSession} from '../dist/journey/page-session.js';
import {createServer} from 'node:http';
import {mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stringify} from 'yaml';
import {compileLines,directiveStep} from '../dist/compiler/server.js';
import {AI_DIRECTIVES} from '../dist/compiler/directive-catalog.js';
import {compileJourney} from '../dist/journey/api.js';
import {importAIEditorLines} from '../dist/journey/import-ai.js';

const html='<title>Shop</title><h1>Welcome</h1><button id="go">Sign in</button><a href="#x">Help</a>'+
  '<input id="user" name="user" value="alice-secret-value"><input id="pw" type="password">';

// Every call crosses JSON, as it would over a network.
const json=value=>value===undefined?undefined:JSON.parse(JSON.stringify(value));
function remote(session){
  return {snapshot:async o=>json(await session.snapshot(json(o))),execute:async(s,o)=>json(await session.execute(json(s),json(o))),
    count:async l=>json(await session.count(json(l))),findText:async t=>json(await session.findText(t))};
}

test('a page session that only speaks JSON passes the conformance checks',{timeout:60_000},async t=>{
  const browser=await launchBrowser('chromium',{},AbortSignal.timeout(50_000));
  t.after(()=>browser.close());
  await browser.page.goto('data:text/html,'+encodeURIComponent(html));
  const page=remote(playwrightPageSession(browser.page,step=>browser.execute(step)));

  const snap=await page.snapshot();
  assert.equal(snap.title,'Shop');
  assert.equal(snap.truncated,false);
  const button=snap.elements.find(e=>e.element.tag==='button');
  assert.deepEqual([button.role,button.visible,button.element.accessibleName],['button',true,'Sign in']);
  assert.ok(button.element.locators.some(l=>l.css==='#go'));
  assert.ok(!JSON.stringify(snap.elements).includes('alice-secret-value'),'field values stay on the page');

  assert.deepEqual(await page.count([{css:'#go'},{role:'button',name:'Sign in'},{css:'#none'}]),[1,1,0]);
  assert.deepEqual(await page.findText('Welcome'),[{text:'Welcome'}]);
  assert.deepEqual(await page.findText('Nothing here'),[]);

  assert.deepEqual(await page.execute({click:{css:'#go'}},{timeoutMs:5000}),{ok:true});
  const failed=await page.execute({click:{css:'#none'}},{timeoutMs:1500});
  assert.equal(failed.ok,false);
  assert.equal(typeof failed.error,'string');
});

// A shop on a local port. Its counters tell what the page really did.
async function shop(t){
  const seen=[];
  const server=createServer((request,response)=>{
    seen.push(request.url);
    response.setHeader('content-type','text/html');
    response.end('<title>Shop</title><h1>Welcome</h1><a href="/cart">Cart</a><p>Order q7 is ready</p>'+
      '<button id="go" onclick="window.clicks=(window.clicks||0)+1;document.body.append(\'Signed \')">Sign in</button>'+
      '<button id="b1">Buy</button><button id="b2">Buy</button><label>User <input id="user" type="text"></label>');
  }).listen(0,'127.0.0.1');
  await new Promise(done=>server.once('listening',done));
  const base='http://127.0.0.1:'+server.address().port;
  const control=new AbortController();
  const browser=await launchBrowser('chromium',{},control.signal);
  t.after(async()=>{await browser.close();server.close();});
  return {seen,base,page:browser.page,execute:step=>browser.execute(step),signal:control.signal,control};
}
// A provider that answers by the words of the line and writes down everything it was sent.
function provider(base,log=[]){
  const rules=[[/Go to/,()=>[{go:base+'/'},{done:true}]],[/Verify/,()=>[{assertText:{css:'h1',expected:'Welcome'}},{done:true}]],
    [/Press|Click/,()=>[{click:{role:'button',name:'Sign in'}}]]];
  return {log,compile:async(...args)=>{
    log.push(JSON.stringify(args));
    const text=String(args[0]).split('\n').at(-1);
    const rule=rules.find(([pattern])=>pattern.test(text));
    if(!rule)throw Error('no reply for '+text);
    return rule[1]();
  }};
}
const line=(lineId,text,more={})=>({lineId,text,...more});
async function compile(w,lines,more={}){
  const events=[];
  const out=await compileLines({lines,page:w.page,runtime:{allowed:false},secrets:[],references:[],flows:[],pages:{},
    provider:more.provider??provider(w.base),onEvent:event=>events.push(event),signal:w.signal,...more});
  return {...out,events};
}
const dbg=out=>out.lines.map(l=>l.error).filter(Boolean);
const shown=out=>out.lines.map(l=>l.lineId+':'+l.status);
const lines3=base=>[line('a','Go to '+base+'/'),line('b','Click Sign in'),line('c','Verify the Welcome heading is shown')];

test('lines compile on the open page and come back by line id',{timeout:90_000},async t=>{
  const w=await shop(t);
  const out=await compile(w,lines3(w.base));
  assert.deepEqual(shown(out),['a:compiled','b:compiled','c:compiled'],dbg(out).join());
  assert.deepEqual(out.lines[0].steps,[{go:w.base+'/'}]);
  assert.deepEqual(out.lines[1].steps,[{click:{role:'button',name:'Sign in'}}]);
  assert.deepEqual(out.lines[2].steps,[{assertText:{css:'h1',expected:'Welcome'}}]);
  assert.equal(out.engineVersion.length>0,true);
  assert.deepEqual(out.events.map(e=>e.lineId+':'+e.type).filter(e=>/started|finished/.test(e)),
    ['a:started','a:finished','b:started','b:finished','c:started','c:finished']);
  assert.equal(await w.page.title(),'Shop','the page of the caller stays open and usable');
  assert.equal(await w.page.evaluate(()=>window.clicks),1);
});

test('the same lines give the same steps as a compile of the command',{timeout:120_000},async t=>{
  const w=await shop(t);
  const lines=lines3(w.base);
  const mine=await compile(w,lines);
  const dir=await mkdtemp(join(tmpdir(),'same-steps-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'shop.yaml');
  const {yaml}=importAIEditorLines(lines.map(l=>({...l,transaction:'Main'})));
  await writeFile(file,yaml.replace('scenarios:','execution:\n  - scenario: main\n    iterations: 1\nscenarios:'));
  await compileJourney(file,{signal:w.signal,live:true,trustTools:true,allowGenerated:true,sharePage:true,browsers:['chromium'],
    compileProvider:provider(w.base)});
  const lock=(await readFile(join(dir,'shop.lock.yaml'),'utf8'));
  for(const result of mine.lines)
    for(const step of result.steps)assert.ok(lock.includes(Object.keys(step)[0]),'the lock has '+Object.keys(step)[0]);
  const {parse}=await import('yaml');
  const saved=parse(lock).scenarios.main.steps;
  assert.deepEqual(saved.map(row=>row.id),mine.lines.map(l=>l.lineId));
  assert.deepEqual(saved.map(row=>row.actions),mine.lines.map(l=>l.steps));
});

test('a resume on the open page does not repeat applied lines',{timeout:90_000},async t=>{
  const w=await shop(t);
  const first=await compile(w,lines3(w.base).slice(0,2));
  assert.equal(await w.page.evaluate(()=>window.clicks),1);
  const entered=w.seen.length;
  const log=[];
  const base=first.lines.map(({lineId,steps})=>({lineId,steps}));
  const second=await compile(w,lines3(w.base),{only:'c',applied:['a','b'],base,provider:provider(w.base,log)});
  assert.deepEqual(shown(second),['a:reused','b:reused','c:compiled']);
  assert.equal(w.seen.length,entered,'the page was not loaded again');
  assert.equal(await w.page.evaluate(()=>window.clicks),1,'the click was not repeated');
  assert.equal(log.length,1,'only line c reached the provider');
  assert.deepEqual(second.events.filter(e=>e.type==='started').map(e=>e.lineId),['c']);
});

test('base lines are reused without the provider and run again on the page unless they are applied',{timeout:90_000},async t=>{
  const w=await shop(t);
  const first=await compile(w,lines3(w.base).slice(0,2));
  const log=[];
  const base=first.lines.map(({lineId,steps})=>({lineId,steps}));
  const second=await compile(w,lines3(w.base),{base,provider:provider(w.base,log)});
  assert.deepEqual(shown(second),['a:reused','b:reused','c:compiled']);
  assert.equal(log.length,1);
  assert.equal(await w.page.evaluate(()=>window.clicks),1,'a new page load reset it, so the click ran again once');
});

test('upTo stops at its line and only needs the steps of the lines before it',{timeout:90_000},async t=>{
  const w=await shop(t);
  const log=[];
  const out=await compile(w,lines3(w.base),{upTo:'b',provider:provider(w.base,log)});
  assert.deepEqual(shown(out),['a:compiled','b:compiled']);
  assert.equal(log.length,1,'line c was not asked for');
  await assert.rejects(compile(w,lines3(w.base),{only:'c'}),/Line a comes before the line to compile and has no saved steps/);
});

test('skipped lines are returned as skipped and run nothing',{timeout:90_000},async t=>{
  const w=await shop(t);
  const lines=lines3(w.base);
  lines[1]={...lines[1],skip:true};
  const out=await compile(w,lines);
  assert.deepEqual(shown(out),['a:compiled','b:skipped','c:compiled']);
  assert.equal(await w.page.evaluate(()=>window.clicks),undefined);
  assert.deepEqual(out.events.filter(e=>e.lineId==='b').map(e=>e.type),['finished']);
});

test('an unclear click comes back as a question and the answer in the next call decides',{timeout:90_000},async t=>{
  const w=await shop(t);
  const lines=[line('a','Go to '+w.base+'/'),line('b','Click Buy')];
  const first=await compile(w,lines);
  assert.deepEqual(shown(first),['a:compiled','b:question']);
  const {question}=first.lines[1];
  assert.deepEqual(question.choices.map(c=>c.id),['b1','b2']);
  assert.deepEqual(first.lines[1].steps,[]);
  const second=await compile(w,lines,{applied:['a'],base:[{lineId:'a',steps:first.lines[0].steps}],answers:{[question.id]:'b2'}});
  assert.deepEqual(shown(second),['a:reused','b:compiled']);
  assert.deepEqual(second.lines[1].steps,[{click:{role:'button',name:'Buy',elementId:'b2'}}]);
  assert.equal(JSON.stringify(second.lines[1].steps).includes('b2'),true,'the chosen button is the one that is clicked: '+JSON.stringify(second.lines[1]));
  const wrong=await compile(w,lines,{applied:['a'],answers:{[question.id]:'nope'}});
  assert.equal(wrong.lines.at(-1).status,'failed');
});

test('a call over its budget stops with a failed line',{timeout:90_000},async t=>{
  const w=await shop(t);
  const out=await compile(w,lines3(w.base),{budget:{calls:1}});
  assert.deepEqual(shown(out),['a:compiled','b:compiled','c:failed']);
  assert.equal(out.lines[2].reason,'budget');
  assert.equal(out.usage.calls,1);
  await assert.rejects(compile(w,lines3(w.base),{budget:{tokens:5}}),/budget\.tokens needs a provider/);
});

test('a runtime line is not compiled, or fails with the reason of the caller',{timeout:90_000},async t=>{
  const w=await shop(t);
  const lines=[line('a','Go to '+w.base+'/'),line('r','Verify the page looks right',{mode:'runtime'})];
  assert.deepEqual(shown(await compile(w,lines,{runtime:{allowed:true}})),['a:compiled','r:runtime']);
  const refused=await compile(w,lines,{runtime:{allowed:false,reason:'AI at run time is off'}});
  assert.equal(refused.lines[0].status,'failed');
  assert.equal(refused.lines[0].error,'AI at run time is off');
  assert.equal(refused.lines[0].lineId,'r');
});

test('cancel ends within two seconds, also during a provider call, and leaves nothing behind',{timeout:90_000},async t=>{
  const w=await shop(t);
  const root=await mkdtemp(join(tmpdir(),'cancel-root-'));
  const saved=process.env.TMPDIR;
  process.env.TMPDIR=root;
  t.after(async()=>{process.env.TMPDIR=saved;await rm(root,{recursive:true,force:true});});
  const stop=new AbortController();
  let waiting;
  const hung=new Promise(done=>{waiting=done;});
  const hanging={compile:()=>{waiting();return new Promise(()=>{});}};
  const run=compile(w,lines3(w.base),{provider:hanging,signal:stop.signal});
  await hung;
  assert.equal((await readdir(root)).length,1,'a private folder exists while the compile runs');
  const began=Date.now();
  stop.abort(new Error('stopped'));
  await assert.rejects(run,/stopped/);
  assert.ok(Date.now()-began<2000,'cancel took '+(Date.now()-began)+' ms');
  assert.deepEqual(await readdir(root),[],'the folder is gone after a cancel');
});

test('no folder is left after success or error, and a secret value is never in a file or a request',{timeout:90_000},async t=>{
  const w=await shop(t);
  const root=await mkdtemp(join(tmpdir(),'secret-root-'));
  const saved=process.env.TMPDIR;
  process.env.TMPDIR=root;
  t.after(async()=>{process.env.TMPDIR=saved;await rm(root,{recursive:true,force:true});});
  const found=[];
  const log=[];
  const watching=provider(w.base,log);
  const reply=watching.compile;
  watching.compile=async(...args)=>{
    for(const name of await readdir(root,{recursive:true,withFileTypes:true}))
      if(name.isFile())found.push(await readFile(join(name.parentPath,name.name),'utf8'));
    return reply(...args);
  };
  // "q7" is two characters long and the page prints it: it has to be hidden although it is short.
  const secrets=[{name:'CODE',value:'q7'},{name:'TOKEN',value:'tok-9f3a-long-value'}];
  const out=await compile(w,[...lines3(w.base),line('d','Type ${secret.TOKEN} into the code field')],{secrets,provider:watching});
  assert.ok(found.length>0,'the project file was seen by the provider call');
  for(const value of secrets.map(secret=>secret.value)){
    assert.ok(!found.some(text=>text.includes(value)),'no file holds '+value);
    assert.ok(!log.some(text=>text.includes(value)),'no provider request holds '+value);
    assert.ok(!JSON.stringify(out).includes(value),'no result holds '+value);
    assert.ok(!JSON.stringify(out.events).includes(value),'no event holds '+value);
  }
  assert.ok(found.some(text=>text.includes('${secret.TOKEN}')||!text.includes('TOKEN')),'secrets appear by name only');
  assert.deepEqual(await readdir(root),[],'no folder is left');
  const broken=await compile(w,[line('a','Go to '+w.base+'/'),line('x','Fly away')],{secrets});
  assert.equal(broken.lines[1].status,'failed');
  assert.deepEqual(await readdir(root),[],'no folder is left after an error');
});

test('references to config and a virtual service reach the page and come back as written',{timeout:90_000},async t=>{
  const w=await shop(t);
  const typing=(value)=>({compile:async(...args)=>{
    const form=args[2]?.forms?.[0]?.css;
    assert.ok(form,'the page shows a form field: '+JSON.stringify(args[2]));
    return [{type:{css:form,value}},{done:true}];
  }});
  const go=line('g','Go to '+w.base+'/');
  const out=await compile(w,[go,line('a','Type ${config.user} into the user field')],{provider:{compile:async(...args)=>
    /^Go/.test(String(args[0]).split('\n').at(-1))?[{go:w.base+'/'},{done:true}]:typing('${config.user}').compile(...args)},
    references:[{kind:'config',name:'user',value:'alice'}]});
  assert.deepEqual(out.lines[1].steps,[{type:{css:'#user',value:'${config.user}'}}],out.lines[1].error);
  assert.equal(await w.page.inputValue('#user'),'alice');
  const vs=await compile(w,[line('v','Type ${vs.shop} into the user field')],{provider:typing('${config.vs_shop}'),
    references:[{kind:'vs',name:'shop',value:'http://shop.test'}]});
  assert.deepEqual(vs.lines[0].steps,[{type:{css:'#user',value:'${vs.shop}'}}],vs.lines[0].error);
  assert.equal(await w.page.inputValue('#user'),'http://shop.test');
});

test('a page session is accepted and an object that is neither page nor session is refused',async()=>{
  await assert.rejects(compileLines({lines:[],page:{snapshot(){},execute(){}},runtime:{allowed:false},secrets:[],references:[],flows:[],pages:{},
    provider:{},onEvent(){},signal:AbortSignal.timeout(1000)}),/page must be an open Playwright page or a page session/);
});

test('cookie, storage and secret directives compile without the provider and run on the page',{timeout:90_000},async t=>{
  const w=await shop(t);
  const calls=[];
  const lines=[line('a','Go to '+w.base+'/'),line('c','Set cookie theme to dark'),line('s','Remember the cookie theme as @mine'),
    line('k','Remember localStorage token as @t'),line('x','Clear the cookies'),
    line('u','Type the user using the secret CODE')];
  const typing={compile:async(...args)=>{
    calls.push(String(args[0]).split('\n').at(-1));
    return /^Go/.test(calls.at(-1))?[{go:w.base+'/'},{done:true}]:[{type:{css:'#user',value:'${secret.CODE}'}},{done:true}];
  }};
  await w.page.addInitScript(()=>localStorage.setItem('token','tok-in-storage'));
  const out=await compile(w,lines,{provider:typing,secrets:[{name:'CODE',value:'zz-91'}]});
  assert.deepEqual(shown(out),['a:compiled','c:compiled','s:compiled','k:compiled','x:compiled','u:compiled'],dbg(out).join());
  assert.deepEqual(out.lines.slice(1,5).map(l=>l.steps),[[{setCookie:{cookie:'theme',value:'dark'}}],[{storeCookie:'theme',save:'mine'}],
    [{storeStorage:{area:'local',key:'token'},save:'t'}],[{clearCookies:true}]]);
  assert.deepEqual(out.lines[5].steps,[{type:{css:'#user',value:'${secret.CODE}'}}]);
  assert.deepEqual(calls.map(call=>/Go to/.test(call)),[true,false],'only the first and the last line reached the provider');
  assert.equal(calls[1],'Type ${secret.CODE} into the user field');
  assert.equal(await w.page.inputValue('#user'),'zz-91');
  assert.deepEqual(await w.page.context().cookies(),[],'the cookies were cleared by line x');
  const nope=await compile(w,[line('a','Go to '+w.base+'/'),line('u','Type the user using the secret NOPE')]);
  assert.deepEqual(shown(nope),['a:compiled','u:failed']);
  assert.match(nope.lines[1].error,/secret NOPE/);
});

test('a Use line returns the steps of its flow, and page maps are written for the compile',{timeout:90_000},async t=>{
  const w=await shop(t);
  const flows=[{name:'login',lines:[line('f1','Go to '+w.base+'/'),line('f2','Verify the Welcome heading is shown')]}];
  const out=await compile(w,[line('u','Use login'),line('c','Click Sign in')],{flows});
  assert.deepEqual(shown(out),['u:compiled','c:compiled'],dbg(out).join());
  assert.deepEqual(out.lines[0].steps,[{go:w.base+'/'},{assertText:{css:'h1',expected:'Welcome'}}]);
  const pages={shop:{match:{url:w.base+'/'},elements:{signin:{css:'#go'}}}};
  assert.deepEqual(shown(await compile(w,[line('a','Go to '+w.base+'/')],{pages})),['a:compiled']);
  const bad=await compile(w,[line('u','Use login'),line('c','Click Sign in')],{flows,
    provider:{compile:async()=>{throw Error('no')}}});
  assert.equal(bad.lines[0].status,'failed');
  assert.equal(bad.lines[0].lineId,'u');
  assert.match(bad.lines[0].error,/line u/);
  assert.ok(!/journey/i.test(JSON.stringify(bad)));
});

test('every directive of the editor catalog that a local compile could not honour has a sentence form',()=>{
  for(const id of ['clearCookies','storeCookie','storeStorage','setCookie'])
    assert.ok(directiveStep(AI_DIRECTIVES[id].example),id+' compiles without a provider');
  assert.equal(directiveStep('Click the Sign in button'),undefined);
  assert.deepEqual(directiveStep('Set cookie session_id to @mycookie'),{setCookie:{cookie:'session_id',value:'${mycookie}'}});
});

// ---- data columns, frames, uploads, windows, page scripts and page maps ----

test('a data column in a sentence becomes a reference, and the value reaches only the page',{timeout:90_000},async t=>{
  const w=await shop(t);
  const root=await mkdtemp(join(tmpdir(),'data-root-'));
  const saved=process.env.TMPDIR;
  process.env.TMPDIR=root;
  t.after(async()=>{process.env.TMPDIR=saved;await rm(root,{recursive:true,force:true});});
  const value='ada.lovelace@example.com',log=[],files=[];
  const typing={compile:async(...args)=>{
    log.push(JSON.stringify(args));
    for(const name of await readdir(root,{recursive:true,withFileTypes:true}))
      if(name.isFile())files.push(await readFile(join(name.parentPath,name.name),'utf8'));
    return /Go to/.test(String(args[0]).split('\n').at(-1))?[{go:w.base+'/'},{done:true}]:[{type:{css:args[2].forms[0].css,value:'${data.users.email}'}},{done:true}];
  }};
  const references=[{kind:'data',name:'users.email',value}];
  const lines=[line('a','Go to '+w.base+'/'),line('b','Type ${email} into the user field')];
  const out=await compile(w,lines,{references,provider:typing});
  assert.deepEqual(shown(out),['a:compiled','b:compiled'],dbg(out).join());
  assert.deepEqual(out.lines[1].steps,[{type:{css:'#user',value:'${data.users.email}'}}]);
  assert.equal(await w.page.inputValue('#user'),value,'the page got the value of the first row');
  assert.ok(log.some(text=>text.includes('${data.users.email}')),'the provider sees the name of the column');
  for(const [what,text] of [['a result',JSON.stringify(out)],['an event',JSON.stringify(out.events)],['a request',log.join()],['a file',files.join()]])
    assert.ok(!text.includes(value),what+' holds the value');
  assert.ok(files.length>0);
  // The same line written with the whole name is the same step.
  const named=await compile(w,[lines[0],line('b','Type ${data.users.email} into the user field')],{references,provider:typing});
  assert.deepEqual(named.lines[1].steps,out.lines[1].steps);
  await assert.rejects(compile(w,lines,{references:[{kind:'data',name:'email',value}]}),/set and a column/);
  await assert.rejects(compile(w,lines,{references:[{kind:'data',name:'users.email'}]}),/value of the first row/);
});

// Two sites, so that a frame can be on another origin. `pages` maps a path to the html of the site, by host name.
async function sites(t,pages){
  const servers=[],bases=[];
  for(const name of ['one','two']){
    const server=createServer((request,response)=>{
      response.setHeader('content-type','text/html');
      response.end(pages[name]?.[request.url]?.(bases)??'<p>none</p>');
    }).listen(0,'127.0.0.1');
    await new Promise(done=>server.once('listening',done));
    servers.push(server);
    bases.push('http://127.0.0.1:'+server.address().port);
  }
  const control=new AbortController();
  const browser=await launchBrowser('chromium',{},control.signal);
  t.after(async()=>{await browser.close();for(const server of servers)server.closeAllConnections?.(),server.close();});
  return {base:bases[0],other:bases[1],page:browser.page,browser,signal:control.signal,seen:[]};
}
const refOf=(elements,pattern)=>{
  const row=elements.find(item=>pattern.test(item));
  assert.ok(row,'no element '+pattern+' in\n'+elements.join('\n'));
  return Number(/^\[(\d+)\]/.exec(row)[1]);
};
// A provider that looks at the page: it names elements by their number, as the AI of the compiler does.
function looking(base,rules,log=[]){
  return {replies:2,log,compile:async(...args)=>{
    log.push(JSON.stringify(args));
    const text=String(args[0]).split('\n').at(-1);
    if(/Go to/.test(text))return [{go:/Go to (\S+)/.exec(text)[1]},{done:true,left:[]}];
    const rule=rules.find(([pattern])=>pattern.test(text));
    if(!rule)throw Error('no reply for '+text);
    return [...rule[1](args[2]?.view?.elements??[]),{done:true,left:[]}];
  }};
}
const framed={
  one:{'/':([,other])=>'<title>Pay</title><h1>Checkout</h1><iframe id="pay" src="'+other+'/pay"></iframe>',
    '/near':()=>'<h1>Near</h1><iframe id="a" src="/a"></iframe>','/a':()=>'<label>Name <input id="name"></label><iframe id="deep" src="/deep"></iframe>',
    '/deep':()=>'<label>Code <input id="code"></label><button id="ok">Confirm</button>'},
  two:{'/pay':([base,other])=>'<label>Card <input id="card"></label><iframe id="deep" src="'+other+'/deep"></iframe>',
    '/deep':()=>'<label>Code <input id="code"></label><button id="ok">Confirm</button>'},
};
const playBack=async(w,steps)=>{
  // The steps run on a fresh page, as a run would do.
  const fresh=await launchBrowser('chromium',{},w.signal);
  try{for(const step of steps)await fresh.execute(step);return fresh;}catch(error){await fresh.close();throw error;}
};

test('a line inside a frame in a frame compiles on the page, and its steps run again from the top',{timeout:120_000},async t=>{
  const w=await sites(t,framed);
  const lines=[line('a','Go to '+w.base+'/near'),line('b','Type Ada into the Name field'),line('c','Type 42 into the Code field'),line('d','Click Confirm')];
  const log=[];
  const rules=[[/Name field/,els=>[{type:{ref:refOf(els,/"Name"/),value:'Ada'}}]],[/Code field/,els=>[{type:{ref:refOf(els,/"Code"/),value:'42'}}]],
    [/Click Confirm/,els=>[{click:{ref:refOf(els,/button "Confirm"/)}}]]];
  const out=await compileLines({lines,page:w.page,runtime:{allowed:false},secrets:[],references:[],flows:[],pages:{},provider:looking(w.base,rules,log),onEvent(){},signal:w.signal});
  assert.deepEqual(shown(out),['a:compiled','b:compiled','c:compiled','d:compiled'],dbg(out).join());
  assert.deepEqual(out.lines[1].steps,[{switchFrame:{css:'#a'}},{type:{css:'#name',value:'Ada'}},{switchFrame:'default'}]);
  assert.deepEqual(out.lines[2].steps,[{switchFrame:{css:'#a'}},{switchFrame:{css:'#deep'}},{type:{css:'#code',value:'42'}},{switchFrame:'default'}]);
  assert.equal(out.lines[3].steps.length,4);
  const steps=out.lines.flatMap(item=>item.steps);
  const fresh=await playBack(w,steps);
  t.after(()=>fresh.close());
  const deep=fresh.page.frames().find(frame=>frame.url().endsWith('/deep'));
  assert.equal(await deep.inputValue('#code'),'42','the steps find the field in the inner frame');
});

test('a frame of another origin is read when its origin is named, and never when it is not',{timeout:120_000},async t=>{
  const w=await sites(t,framed);
  const rules=[[/Code field/,els=>[{type:{ref:refOf(els,/"Code"/),value:'7'}}]],[/Card field/,els=>[{type:{ref:refOf(els,/"Card"/),value:'4242'}}]]];
  const lines=[line('a','Go to '+w.base+'/'),line('b','Type 4242 into the Card field'),line('c','Type 7 into the Code field')];
  const log=[];
  const out=await compileLines({lines,page:w.page,runtime:{allowed:false},secrets:[],references:[],flows:[],pages:{},origins:[w.other],
    provider:looking(w.base,rules,log),onEvent(){},signal:w.signal});
  assert.deepEqual(shown(out),['a:compiled','b:compiled','c:compiled'],dbg(out).join());
  assert.deepEqual(out.lines[1].steps,[{switchFrame:{css:'#pay'}},{type:{css:'#card',value:'4242'}},{switchFrame:'default'}]);
  assert.deepEqual(out.lines[2].steps,[{switchFrame:{css:'#pay'}},{switchFrame:{css:'#deep'}},{type:{css:'#code',value:'7'}},{switchFrame:'default'}]);
  const fresh=await playBack(w,out.lines.flatMap(item=>item.steps));
  t.after(()=>fresh.close());
  assert.equal(await fresh.page.frames().find(frame=>frame.url().endsWith('/pay')).inputValue('#card'),'4242');
  // Without the origin the frame is not shown to the provider, and the line says why it has nothing to use.
  const secret=[];
  const closed=await compileLines({lines:lines.slice(0,2),page:w.page,runtime:{allowed:false},secrets:[],references:[],flows:[],pages:{},
    provider:looking(w.base,rules,secret),onEvent(){},signal:w.signal});
  assert.equal(closed.lines[1].status,'failed');
  assert.ok(!/\] \w+ \\"Card\\"/.test(secret.join()),'the frame of another origin was not sent to the provider');
});

test('a file that the caller gives is uploaded on the page, and no copy is left',{timeout:90_000},async t=>{
  const w=await sites(t,{one:{'/':()=>'<input type="file" id="f" onchange="document.getElementById(\'n\').textContent=this.files[0].name"><p id="n">none</p>'},two:{}});
  const root=await mkdtemp(join(tmpdir(),'upload-root-'));
  const saved=process.env.TMPDIR;
  process.env.TMPDIR=root;
  t.after(async()=>{process.env.TMPDIR=saved;await rm(root,{recursive:true,force:true});});
  const source=join(root,'picture.bin');
  await writeFile(source,'not really a picture');
  const lines=[line('a','Go to '+w.base+'/'),line('b','Upload avatar.png to the file field')];
  const upload={replies:2,compile:async(...args)=>/Go to/.test(String(args[0]).split('\n').at(-1))?[{go:w.base+'/'},{done:true,left:[]}]:
    [{upload:{ref:refOf(args[2].view.elements,/file|choose|upload/i),file:'avatar.png'}},{done:true,left:[]}]};
  const out=await compileLines({lines,page:w.page,runtime:{allowed:false},secrets:[],references:[],flows:[],pages:{},files:[{name:'avatar.png',path:source}],
    provider:upload,onEvent(){},signal:w.signal});
  assert.deepEqual(shown(out),['a:compiled','b:compiled'],dbg(out).join());
  assert.deepEqual(out.lines[1].steps,[{upload:{css:'#f',file:'avatar.png'}}],dbg(out).join());
  assert.equal(await w.page.textContent('#n'),'avatar.png');
  assert.deepEqual(await readdir(root),['picture.bin'],'the copy in the private folder is gone');
  const without=await compileLines({lines,page:w.page,runtime:{allowed:false},secrets:[],references:[],flows:[],pages:{},
    provider:upload,onEvent(){},signal:w.signal});
  assert.equal(without.lines[1].status,'failed');
  assert.match(without.lines[1].error,/no file avatar\.png among the files of this compile/);
  await assert.rejects(compileLines({lines,page:w.page,runtime:{allowed:false},secrets:[],references:[],flows:[],pages:{},files:[{name:'../x',path:source}],
    provider:upload,onEvent(){},signal:w.signal}),/plain name/);
});

test('a link that opens a tab, then a line on that tab',{timeout:90_000},async t=>{
  const w=await sites(t,{one:{'/':()=>'<a id="help" href="/help" target="_blank">Help</a>','/help':()=>'<h1>Help centre</h1>'},two:{}});
  const lines=[line('a','Go to '+w.base+'/'),line('b','Click the Help link')];
  const windows={replies:2,compile:async(...args)=>{
    const text=String(args[0]).split('\n').at(-1),els=args[2]?.view?.elements??[];
    if(/Go to/.test(text))return [{go:w.base+'/'},{done:true,left:[]}];
    if(/Click the Help/.test(text))return [{click:{ref:refOf(els,/"Help"/)}},{done:true,left:[]}];
    return [{assertText:{ref:refOf(els,/Help centre/),expected:'Help centre'}},{done:true,left:[]}];
  }};
  const out=await compileLines({lines,page:w.page,runtime:{allowed:false},secrets:[],references:[],flows:[],pages:{},provider:windows,onEvent(){},signal:w.signal});
  assert.deepEqual(shown(out),['a:compiled','b:compiled'],dbg(out).join());
  assert.equal(w.page.context().pages().length,2,'the tab that the compile opened stays in the context of the caller');
  assert.equal(w.page.url(),w.base+'/','the compile stays on the page it was given');
  // The caller continues on the new tab by giving it as the page of the next call.
  const tab=w.page.context().pages().find(item=>item!==w.page);
  await tab.waitForLoadState();
  const next=await compileLines({lines:[line('d','Verify the Help centre heading is shown')],page:tab,runtime:{allowed:false},secrets:[],references:[],flows:[],pages:{},
    provider:windows,onEvent(){},signal:w.signal});
  assert.deepEqual(shown(next),['d:compiled'],dbg(next).join());
});

test('a page script that the provider writes is returned for review and does not run until the caller sends it back',{timeout:90_000},async t=>{
  const w=await shop(t);
  const calls=[];
  const scripting={compile:async(...args)=>{
    const text=String(args[0]);
    calls.push(text.split('\n').at(0));
    if(/JavaScript block/.test(text))return [{scriptEval:{vars:{},code:'window.scripted=(window.scripted||0)+1'}}];
    return provider(w.base).compile(...args);
  }};
  const lines=[line('a','Go to '+w.base+'/'),line('s','Add every product to the cart:'),line('s1','Click Add',{depth:1}),line('c','Click Sign in')];
  const first=await compile(w,lines,{provider:scripting});
  const script=first.lines.find(item=>item.needsReview);
  assert.ok(script,'a line is marked for review: '+JSON.stringify(first.lines));
  assert.equal(script.status,'compiled');
  assert.ok(JSON.stringify(script.steps).includes('scriptEval'));
  assert.equal(await w.page.evaluate(()=>window.scripted),undefined,'the script did not run');
  assert.ok(!first.lines.some(item=>item.lineId==='c'),'the lines after it are not compiled on a page without its effect');
  // The caller reviews the steps and sends the line back: now it runs, and the lines after it follow.
  const second=await compile(w,lines,{provider:scripting,applied:['a'],base:first.lines.filter(item=>['a','s','s1'].includes(item.lineId)).map(({lineId,steps})=>({lineId,steps}))});
  assert.equal(second.lines.find(item=>item.lineId==='c').status,'compiled',dbg(second).join());
  assert.equal(second.lines.some(item=>item.needsReview),false);
  assert.equal(await w.page.evaluate(()=>window.scripted),1,'the script ran once, on the review of the caller');
});

test('a line that uses an element of a page map says which one',{timeout:90_000},async t=>{
  const w=await shop(t);
  const lines=[line('a','Go to '+w.base+'/'),line('b','Click Sign in')];
  const pages={shop:{match:{url:w.base+'/',title:''},elements:{signin:{role:'button',name:'Sign in'},cart:{css:'#nope'}}}};
  const out=await compile(w,lines,{pages});
  assert.deepEqual(shown(out),['a:compiled','b:compiled'],dbg(out).join());
  assert.deepEqual(out.lines[1].pageElements,['shop.signin']);
  assert.equal(out.lines[0].pageElements,undefined);
  const none=await compile(w,lines,{pages:{shop:{match:{url:w.base+'/',title:''},elements:{cart:{css:'#nope'}}}}});
  assert.equal(none.lines[1].pageElements,undefined);
});

for(const over of ['a page','messages'])test('the check of the caller is awaited before each model call and each action, and its refusal ends the compile, over '+over,{timeout:90_000},async t=>{
  const w=await shop(t);
  const log=[],ai=provider(w.base),session=remote(playwrightPageSession(w.page,w.execute));
  const act=session.execute;
  session.execute=(...args)=>{log.push('action');return act(...args);};
  const run=beforeStep=>compile(w,lines3(w.base),{beforeStep,page:over==='a page'?w.page:session,origins:[w.base],
    provider:{compile:(...args)=>{log.push('model');return ai.compile(...args);}}});

  // Slow on purpose: a check that is not awaited lets the model or the page go first.
  let checks=0;
  const out=await run(async()=>{checks++;await new Promise(next=>setTimeout(next,20));log.push('check');});
  assert.deepEqual(shown(out),['a:compiled','b:compiled','c:compiled'],dbg(out).join());
  assert.ok(log.every((entry,i)=>entry==='check'||log[i-1]==='check'),log.join());
  assert.ok(checks>=log.filter(entry=>entry==='model').length+3,'the three actions are checked too: '+log.join());

  // Refuse each check in turn: the call ends with that very error, and nothing follows it.
  for(let stop=1;stop<=checks;stop++){
    const denied=new Error('no longer allowed');
    let count=0;
    log.length=0;
    await assert.rejects(run(async()=>{if(++count>=stop)throw denied;log.push('check');}),error=>error===denied);
    assert.equal(count,stop,'no other check follows a refusal');
    assert.equal(log.filter(entry=>entry==='check').length,stop-1);
    assert.ok(log.length<=2*(stop-1),log.join());
  }
});

test('a check that needs no provider waits for the page, and says what was not there',{timeout:120_000},async t=>{
  const w=await shop(t);
  const press={compile:async()=>[{click:{role:'button',name:'Sign in'}}]};
  const open=late=>w.page.setContent('<title>In</title><button onclick="'+(late?
    'setTimeout(()=>{document.title=\'Reports\';document.body.append(\'Welcome back\')},2500)':'')+'">Sign in</button>');
  const lines=[line('a','Click Sign in'),line('b','Ensure the page says Welcome back'),line('c','Check the page title is Reports')];
  await open(true);
  const slow=await compile(w,lines,{provider:press});
  assert.deepEqual(shown(slow),['a:compiled','b:compiled','c:compiled'],dbg(slow).join());
  await open(false);
  const never=await compile(w,lines,{provider:press});
  assert.deepEqual(shown(never),['a:compiled','b:failed']);
  assert.deepEqual([never.lines[1].reason,never.lines[1].error],['assertion','Text "Welcome back" not found']);
  const title=await compile(w,[lines[2]],{provider:press});
  assert.deepEqual([title.lines[0].reason,title.lines[0].error],['assertion','Title differs, expected "Reports"']);
  // The words of the customer stay as they are.
  const own=await compile(w,[line('d','Ensure the page says Plan your journey')],{provider:press});
  assert.equal(own.lines[0].error,'Text "Plan your journey" not found');
});
