// tier: integration
import assert from 'node:assert/strict';
import test from 'node:test';
import {createServer} from 'node:http';
import {launchBrowser} from '../dist/journey/browser.js';
import {compileLines} from '../dist/compiler/server.js';

// A small shop on a local port. Its pages hold what the lines below act on.
let pages={};
async function shop(t,more={}){
  pages={
    '/':'<title>Shop</title><h1>Welcome</h1><input id="user" aria-label="User"><button id="add-1" class="add" onclick="window.added=(window.added||[]).concat(1)">Add to basket</button>'+
      '<button id="add-2" class="add" onclick="window.added=(window.added||[]).concat(2)">Add to basket</button>'+
      '<a id="far" href="/help">Help</a><p id="note">Order q7 is ready</p>',
    '/help':'<title>Help</title><h1>Help centre</h1>',
    '/late':'<title>Late</title><h1>Late</h1><script>setTimeout(()=>{const b=document.createElement("button");b.id="act";b.textContent="Action";b.onclick=()=>{window.acted=1};document.body.append(b);},1500)</script>',
    '/token':'<title>Token</title><h1>Signed in</h1><p id="shown"></p><input id="user" aria-label="User"><script>localStorage.setItem("session","tok-Zq81-abcdef");'+
      'document.getElementById("shown").textContent="Signed in with tok-Zq81-abcdef and cookie-Tz93-xyz and eval-Pw55-uvw";</script>',
    '/echo':'<title>Echo</title><h1>Echo</h1><input id="user" aria-label="User" oninput="document.getElementById(\'echo\').textContent=\'You typed \'+this.value+\' and \'+document.getElementById(\'nick\').value">'+
      '<input id="nick" aria-label="Nick" oninput="document.getElementById(\'echo\').textContent=\'You typed \'+document.getElementById(\'user\').value+\' and \'+this.value"><p id="echo"></p>',
    '/hidden':'<title>Hidden</title><h1>Hidden</h1><p id="slow" style="display:none">later</p>',
    ...more,
  };
  const server=createServer((request,response)=>{
    response.setHeader('content-type','text/html');
    response.setHeader('set-cookie','sid=cookie-Tz93-xyz; Path=/');
    response.end(pages[request.url.split('?')[0]]??'<p>none</p>');
  }).listen(0,'127.0.0.1');
  await new Promise(done=>server.once('listening',done));
  const control=new AbortController();
  const browser=await launchBrowser('chromium',{},control.signal);
  t.after(async()=>{await browser.close();server.closeAllConnections?.();server.close();});
  return {base:'http://127.0.0.1:'+server.address().port,page:browser.page,signal:control.signal};
}
const line=(lineId,text,more={})=>({lineId,text,...more});
// A scripted provider: it answers by the words of the sentence, and writes down every call with everything it was given.
function provider(base,rules=[],log=[]){
  const all=[...rules,[/^Go to/,text=>[{go:/Go to (\S+)/.exec(text)[1]},{done:true}]]];
  return {log,compile:async(...args)=>{
    log.push(JSON.stringify(args));
    const text=String(args[0]).split('\n').at(-1);
    const rule=all.find(([pattern])=>pattern.test(text));
    if(!rule)throw Error('no reply for '+text);
    return rule[1](text,args);
  }};
}
async function compile(w,lines,more={}){
  const events=[];
  const out=await compileLines({lines,page:w.page,runtime:{allowed:false},secrets:[],references:[],flows:[],pages:{},
    provider:provider(w.base),onEvent:event=>events.push(event),signal:w.signal,...more});
  return {...out,events};
}
const by=(out,id)=>out.lines.find(l=>l.lineId===id);
const shown=out=>out.lines.map(l=>l.lineId+':'+l.status);
const errors=out=>out.lines.map(l=>l.error).filter(Boolean);

// A provider that looks at the page: it names elements by their number, as the AI of the compiler does.
function looking(rules,log=[]){
  return {replies:2,log,compile:async(...args)=>{
    log.push(JSON.stringify(args));
    const text=String(args[0]).split('\n').at(-1);
    if(/^Go to/.test(text))return [{go:/Go to (\S+)/.exec(text)[1]},{done:true,left:[]}];
    const rule=rules.find(([pattern])=>pattern.test(text));
    if(!rule)throw Error('no reply for '+text);
    return [...rule[1](args[2]?.view?.elements??[],text,args),{done:true,left:[]}];
  }};
}

const refOf=(elements,pattern,at=0)=>{
  const rows=elements.filter(item=>pattern.test(item));
  assert.ok(rows[at],'no element '+pattern+' in\n'+elements.join('\n'));
  return Number(/^\[(\d+)\]/.exec(rows[at])[1]);
};

// ---- values read from cookies, storage and scripts ----

test('a value that a step reads from a cookie, storage or a script is hidden from the provider, the events and the results',{timeout:120_000},async t=>{
  const w=await shop(t);
  const log=[];
  const seen=looking([[/^Check/,els=>{log.push(els.join('\n'));return [{assertText:{css:'h1',expected:'Signed in'}}];}]],log);
  const lines=[line('a','Go to '+w.base+'/token'),line('b','Remember the localStorage session as @t'),line('c','Remember the cookie sid as @c'),
    line('d','Read the message'),line('e','Check the heading Signed in')];
  const base=[{lineId:'d',steps:[{storeEval:{expression:"document.getElementById('shown').textContent.split(' ').at(-1)",vars:{read:[],write:[],reset:[]}},save:'ev'}]}];
  const out=await compile(w,lines,{provider:seen,base});
  assert.deepEqual(out.lines.map(l=>l.status),['compiled','compiled','compiled','reused','compiled'],JSON.stringify(out.lines));
  const everything=JSON.stringify({log,out,events:out.events});
  for(const secret of ['tok-Zq81-abcdef','cookie-Tz93-xyz','eval-Pw55-uvw'])assert.ok(!everything.includes(secret),secret+' reached the provider, an event or a result');
  assert.ok(log.join('\n').includes('Signed in'),'the page was still shown to the provider, without the values');
  // A failing check that quotes the value does not carry it either.
  const bad=await compile(w,[line('a','Go to '+w.base+'/token'),line('b','Remember the localStorage session as @t'),line('c','Verify the token')],
    {provider:provider(w.base,[[/^Verify the token/,()=>[{assertText:{css:'#shown',expected:'tok-Zq81-abcdef'}},{done:true}]]])});
  assert.equal(by(bad,'c').status,'failed');
  assert.ok(!JSON.stringify(bad).includes('tok-Zq81-abcdef')&&!JSON.stringify(bad.events).includes('tok-Zq81-abcdef'));
});

// ---- several elements fit the target the AI chose ----

test('an ambiguous target is never acted on: a selector of the AI fails as ambiguous, and a sentence that names it asks',{timeout:120_000},async t=>{
  const w=await shop(t);
  for(const reply of [{click:{css:'.add'}},{click:{role:'button',name:'Add to basket'}}]){
    await w.page.goto(w.base+'/');
    await w.page.evaluate(()=>{window.added=[];});
    const lines=[line('a','Go to '+w.base+'/'),line('b','Put the product in the basket')];
    const out=await compile(w,lines,{provider:looking([[/^Put the product/,()=>[reply]]])});
    assert.equal(by(out,'b').status,'failed',JSON.stringify(out.lines));
    assert.equal(by(out,'b').reason,'ambiguous',JSON.stringify(by(out,'b')));
    assert.deepEqual(await w.page.evaluate(()=>window.added||[]),[],'nothing was clicked');
  }
  // A sentence that names the button: the compile asks, with the buttons as choices.
  await w.page.goto(w.base+'/');
  const asked=await compile(w,[line('a','Go to '+w.base+'/'),line('b','Click Add to basket')],{provider:looking([])});
  assert.equal(by(asked,'b').status,'question',JSON.stringify(asked.lines));
  assert.deepEqual(by(asked,'b').question.choices.map(c=>c.id).sort(),['add-1','add-2']);
  assert.deepEqual(await w.page.evaluate(()=>window.added||[]),[]);
});

// ---- a line that uses a variable that only a later line sets ----

test('only and upTo refuse a line that uses a variable that only a later line sets, and name the line and the variable',{timeout:120_000},async t=>{
  const w=await shop(t);
  const log=[];
  const lines=[line('a','Go to '+w.base+'/'),line('b','Type ${later} into the user field'),line('c','Remember the cookie sid as @later')];
  const ai=looking([[/^Type/,els=>[{type:{ref:refOf(els,/user/i),value:'${later}'}}]]],log);
  for(const more of [{upTo:'b'},{only:'b',base:[{lineId:'a',steps:[{go:w.base+'/'}]}],applied:['a']}]){
    log.length=0;
    const out=await compile(w,lines,{provider:ai,...more});
    const b=by(out,'b');
    assert.equal(b.status,'failed',JSON.stringify(out.lines));
    assert.equal(b.reason,'refused');
    assert.match(b.error,/Line b uses @later/);
    assert.match(b.error,/only line c sets/);
    assert.deepEqual(log,[],'nothing was asked of the provider');
    assert.equal(out.lines.some(l=>l.status==='compiled'),false,'nothing was compiled before the refusal');
  }
  // When the writer comes first, the same text compiles.
  const first=[lines[0],line('c','Remember the cookie sid as @later'),line('b','Type ${later} into the user field')];
  const fine=await compile(w,first,{provider:ai,upTo:'b'});
  assert.equal(by(fine,'b').status,'compiled',JSON.stringify(fine.lines));
});

// ---- the reason of a failed line ----

test('a failed line says why in one word: timeout, not-found, ambiguous, assertion, refused, budget, provider',{timeout:180_000},async t=>{
  const w=await shop(t);
  const reasons={};
  const run=async(name,steps,more={})=>{
    await w.page.goto(w.base+(more.path??'/'));
    const out=await compile(w,[line('x','Do '+name)],{base:[{lineId:'x',steps}],origins:[w.base],...more.input});
    reasons[name]=by(out,'x').reason;
    assert.equal(by(out,'x').status,'failed',name+' '+JSON.stringify(out.lines));
  };
  await run('timeout',[{waitFor:{css:'#slow',condition:'visible',timeout:'1s'}}],{path:'/hidden'});
  await run('not-found',[{click:{css:'#gone',timeout:'1s'}}]);
  await run('ambiguous',[{click:{css:'.add'}}]);
  await run('assertion',[{assertText:{css:'h1',expected:'Nope',timeout:'1s'}}]);
  await run('refused',[{go:'http://127.0.0.1:1/'}]);
  assert.deepEqual(reasons,{timeout:'timeout','not-found':'not-found',ambiguous:'ambiguous',assertion:'assertion',refused:'refused'});
  // The provider fails.
  await w.page.goto(w.base+'/');
  const broken=await compile(w,[line('a','Go to '+w.base+'/'),line('b','Hit the red button')],{provider:provider(w.base,[[/^Hit/,()=>{throw Error('the model is down');}]])});
  assert.equal(by(broken,'b').status,'failed');
  assert.equal(by(broken,'b').reason,'provider',JSON.stringify(by(broken,'b')));
  // The budget is used up.
  const spent=await compile(w,[line('a','Go to '+w.base+'/'),line('b','Check the heading')],{budget:{calls:1},
    provider:provider(w.base,[[/^Check/,()=>[{assertText:{css:'h1',expected:'Welcome'}},{done:true}]]])});
  assert.equal(by(spent,'b').reason,'budget',JSON.stringify(spent.lines));
});

// ---- a line of mode runtime ----

test('a line of mode runtime says whether it checks or acts, and a line after one that acts needs a way back to the page',{timeout:120_000},async t=>{
  const w=await shop(t);
  const log=[];
  const lines=[line('a','Go to '+w.base+'/'),line('r','Verify the page looks right',{mode:'runtime'}),line('s','Click Sign in',{mode:'runtime'}),
    line('b','Click Sign in'),line('c','Pause a moment'),line('d','Go to '+w.base+'/'),line('e','Verify the Welcome heading is shown')];
  const out=await compile(w,lines,{runtime:{allowed:true},base:[{lineId:'c',steps:[{pauseFor:'1s'}]}],provider:provider(w.base,[[/^Verify the Welcome/,()=>[{assertText:{css:'h1',expected:'Welcome'}},{done:true}]]],log)});
  assert.deepEqual(out.lines.map(l=>l.lineId+':'+l.status+(l.kind?':'+l.kind:'')),['a:compiled','r:runtime:assert','s:runtime:act','b:failed','c:reused','d:compiled','e:compiled'],JSON.stringify(out.lines));
  assert.equal(by(out,'b').reason,'runtime-page');
  assert.match(by(out,'b').error,/after line s/);
  assert.ok(!log.some(text=>/Click Sign in/.test(JSON.parse(text)[0])),'the provider was not asked for the line without a page');
  // A runtime check does not change the page, so the line after it compiles.
  const quiet=await compile(w,[lines[0],lines[1],line('e','Verify the Welcome heading is shown')],{runtime:{allowed:true},provider:provider(w.base,[[/^Verify the Welcome/,()=>[{assertText:{css:'h1',expected:'Welcome'}},{done:true}]]])});
  assert.deepEqual(quiet.lines.map(l=>l.status),['compiled','runtime','compiled']);
  // A runtime line that a run could not import is refused now.
  const odd=await compile(w,[lines[0],line('r','Type Ada into the user field',{mode:'runtime'})],{runtime:{allowed:true}});
  assert.equal(by(odd,'r').status,'failed');
  assert.equal(by(odd,'r').reason,'refused');
});

// ---- guidance reaches the AI ----

test('the guidance of a line reaches the provider also when the line names the button or a selector',{timeout:120_000},async t=>{
  const w=await shop(t);
  const log=[];
  const second=els=>[{click:{ref:refOf(els,/button "Add to basket"/,1)}}];
  const ai=looking([[/Click Add to basket|#add-1/,(els,text,args)=>{
    assert.match(String(args[0]),/use the second product/);
    return second(els);
  }]],log);
  for(const text of ['Click Add to basket','Click #add-1']){
    await w.page.goto(w.base+'/');
    await w.page.evaluate(()=>{window.added=[];});
    const out=await compile(w,[line('a','Go to '+w.base+'/'),line('b',text,{guidance:['use the second product']})],{provider:ai});
    assert.equal(by(out,'b').status,'compiled',text+' '+JSON.stringify(out.lines));
    assert.deepEqual(await w.page.evaluate(()=>window.added),[2],text);
  }
});

test('a provider object that inherits its fields is asked with the page, as a plain one is',{timeout:120_000},async t=>{
  const w=await shop(t);
  const plain=looking([[/second basket button/,els=>[{click:{ref:refOf(els,/button "Add to basket"/,1)}}]]],[]);
  const out=await compile(w,[line('a','Go to '+w.base+'/'),line('b','Press the second basket button')],{provider:Object.create(plain)});
  assert.equal(by(out,'b')?.status,'compiled',JSON.stringify(out.lines));
  assert.deepEqual(await w.page.evaluate(()=>window.added),[2]);
});

// ---- a control that appears late ----

test('a line waits for the control it names, within limits, before the page is read',{timeout:120_000},async t=>{
  const {controlWords}=await import('../dist/journey/compile.js');
  for(const [text,words] of [['click the Action button',['action']],['wait for the Action button to appear',['action']],['click Checkout',['checkout']],
    ['type hello in Input field',[]],['go to https://shop.test',[]],['click @PRODUCT',[]],['click the ${ITEM} link',[]]])
    assert.deepEqual(controlWords(text),words,text);
  const w=await shop(t);
  const out=await compile(w,[line('a','Go to '+w.base+'/late'),line('b','Click the Action button')],
    {provider:looking([[/Action/,els=>[{click:{ref:refOf(els,/button "Action"/)}}]]])});
  assert.deepEqual(out.lines.map(l=>l.status),['compiled','compiled'],JSON.stringify(out.lines));
  assert.equal(await w.page.evaluate(()=>window.acted),1);
});

// ---- references that stay secret, and names that the platform fills in ----

test('a masked reference is typed on the page and never reaches the provider, the events, the results or the errors',{timeout:120_000},async t=>{
  const w=await shop(t);
  const log=[];
  const references=[{kind:'data',name:'users.email',value:'ada-q93@example.com',masked:true},{kind:'config',name:'NICK',value:'nick-98765',masked:true}];
  const lines=[line('a','Go to '+w.base+'/echo'),line('b','Type ${email} into the user field'),line('c','Type ${config.NICK} into the nick field'),
    line('d','Check the heading Echo')];
  const ai=looking([[/^Type \$\{data.users.email\}/,els=>[{type:{ref:refOf(els,/user/i),value:'${data.users.email}'}}]],
    [/^Type \$\{config.NICK\}/,els=>[{type:{ref:refOf(els,/nick/i),value:'${config.NICK}'}}]],
    [/^Check/,els=>{log.push(els.join('\n'));return [{assertText:{css:'h1',expected:'Echo'}}];}],
    ],log);
  const out=await compile(w,lines,{provider:ai,references});
  assert.deepEqual(out.lines.map(l=>l.status),['compiled','compiled','compiled','compiled'],JSON.stringify(out.lines));
  assert.equal(await w.page.inputValue('#user'),'ada-q93@example.com');
  assert.equal(await w.page.inputValue('#nick'),'nick-98765');
  const everything=JSON.stringify({log,out,events:out.events});
  for(const secret of ['ada-q93@example.com','nick-98765'])assert.ok(!everything.includes(secret),secret+' leaked');
  assert.ok(log.join('\n').includes('You typed'),'the page was shown, with the values hidden');
});

test('${env.NAME} and a forwarded variable compile when the caller gives their values by name',{timeout:120_000},async t=>{
  const w=await shop(t);
  const log=[];
  const references=[{kind:'env',name:'SHOP_NAME',value:'shop-ada-71'},{kind:'variable',name:'who',value:'who-hush-4471',masked:true}];
  const lines=[line('a','Go to '+w.base+'/echo'),line('b','Type ${env.SHOP_NAME} into the user field'),line('c','Type ${who} into the nick field')];
  const ai=looking([[/SHOP_NAME/,els=>[{type:{ref:refOf(els,/user/i),value:'${env.SHOP_NAME}'}}]],[/\$\{who\}/,els=>[{type:{ref:refOf(els,/nick/i),value:'${who}'}}]]],log);
  const out=await compile(w,lines,{provider:ai,references});
  assert.deepEqual(out.lines.map(l=>l.status),['compiled','compiled','compiled'],JSON.stringify(out.lines));
  assert.deepEqual(by(out,'b').steps,[{type:{css:'#user',value:'${env.SHOP_NAME}'}}]);
  assert.equal(await w.page.inputValue('#user'),'shop-ada-71');
  assert.equal(await w.page.inputValue('#nick'),'who-hush-4471');
  const everything=JSON.stringify({log,out,events:out.events});
  assert.ok(!everything.includes('shop-ada-71')&&!everything.includes('who-hush-4471'),'a value that the platform injects, and a masked variable, are hidden');
  // A name that the caller did not give still fails, by name.
  await w.page.goto(w.base+'/echo');
  const missing=await compile(w,lines.slice(0,2),{provider:ai});
  assert.equal(by(missing,'b').status,'failed');
  assert.match(by(missing,'b').error,/env\.SHOP_NAME/);
});

test('a refused sentence fails its own line, and the lines before it are compiled',{timeout:120_000},async t=>{
  const w=await shop(t);
  const go=line('a','Go to '+w.base+'/'),password=line('b','Type my password hunter2 into the login form');
  const out=await compile(w,[go,password,line('c','Go to '+w.base+'/help')]);
  assert.deepEqual(shown(out),['a:compiled','b:failed'],JSON.stringify(out.lines));
  assert.equal(by(out,'b').reason,'refused');
  assert.match(by(out,'b').error,/^use a secret reference/i);
  assert.deepEqual(out.events.filter(event=>event.lineId==='b').map(event=>event.type).slice(0,1),['started']);
  assert.ok(!out.events.some(event=>event.lineId==='c'));
  // The first line, a line in a block, the header of a block, and a line that only its flow makes wrong.
  assert.deepEqual(shown(await compile(w,[password,go])),['b:failed']);
  assert.deepEqual(shown(await compile(w,[go,line('r','Repeat 2 times:'),line('x','Go to '+w.base+'/help',{depth:1}),{...password,depth:1}])),['a:compiled','r:compiled','x:compiled','b:failed']);
  assert.deepEqual(shown(await compile(w,[go,line('h','If the password is hunter2:'),line('x','Go to '+w.base+'/help',{depth:1}),line('o','Otherwise:'),line('y','Go to '+w.base+'/',{depth:1})])),['a:compiled','h:failed']);
  const flow=await compile(w,[go,line('f','Use sign in')],{flows:[{name:'sign in',lines:[line('f1',password.text)]}]});
  assert.deepEqual(shown(flow),['a:compiled','f:failed']);
  assert.match(by(flow,'f').error,/^The flow sign in cannot be used/);
});

test('a line that remembers something which is not there fails by its name',{timeout:60_000},async t=>{
  const w=await shop(t);
  for(const [text,error] of [['Remember the cookie absent_cookie as @c','Cookie "absent_cookie" was not found'],
    ['Remember the id query parameter as @q','Query parameter "id" is not in the URL'],
    ['Remember localStorage theme as @THEME','localStorage key "theme" was not found']]){
    const out=await compile(w,[line('a','Go to '+w.base+'/'),line('b',text),line('c','Remember the page title as @t')]);
    assert.deepEqual(shown(out).slice(0,2),['a:compiled','b:failed'],text);
    assert.match(by(out,'b').error,new RegExp(error),text);
  }
  const found=await compile(w,[line('a','Go to '+w.base+'/'),line('b','Remember the cookie sid as @c')]);
  assert.deepEqual(shown(found),['a:compiled','b:compiled'],errors(found).join());
});

// A page that answers by messages. A fixed step is accepted first and fails when it runs.
test('a fixed step that fails when it runs fails its own line, not the next one and not the whole call',{timeout:60_000},async()=>{
  const sent=[];
  const page={snapshot:async()=>({url:'http://127.0.0.1:9/',title:'Shop',elements:[]}),count:async all=>all.map(()=>0),findText:async()=>[],
    execute:async step=>{sent.push(step);return 'storeUrl' in step?{ok:false,error:'Query parameter "id" is not in the URL'}:{ok:true};}};
  for(const last of [[],[line('c','Remember the page title as @t')]]){
    const out=await compileLines({lines:[line('a','Go to http://127.0.0.1:9/'),line('b','Remember the id query parameter as @id'),...last],page,
      runtime:{allowed:false},secrets:[],references:[],flows:[],pages:{},provider:provider(''),onEvent(){},signal:new AbortController().signal});
    assert.deepEqual(shown(out),['a:compiled','b:failed']);
    assert.equal(by(out,'b').error,'Query parameter "id" is not in the URL');
  }
  assert.equal(sent.some(step=>'storeTitle' in step),false);
});

test('a step that MiniPerf reads on its own is running while it runs, and over when the next one starts',{timeout:60_000},async t=>{
  const w=await shop(t),said=[];
  const began=Date.now();
  await compile(w,[line('a','Go to '+w.base+'/'),line('b','Wait for 2 seconds'),line('c','If 1 == 1:'),line('d','Wait for 1 second',{depth:1}),line('e','Check that the page title is Shop')],
    {onEvent:event=>{if(event.type!=='activity')said.push([event.lineId+':'+event.type,Date.now()-began]);}});
  assert.deepEqual(said.map(([word])=>word),['a:started','a:finished','b:started','b:finished','c:started','c:finished','d:started','d:finished','e:started','e:finished']);
  const at=Object.fromEntries(said);
  assert.ok(at['b:finished']-at['b:started']>=1900,JSON.stringify(said));
  assert.ok(at['d:finished']-at['d:started']>=900,JSON.stringify(said));
});
