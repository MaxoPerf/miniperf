// tier: integration
import assert from 'node:assert/strict';
import test from 'node:test';
import {createServer} from 'node:http';
import {launchBrowser} from '../dist/journey/browser.js';
import {checkedSession,playwrightPageSession,SESSION_LIMITS} from '../dist/journey/page-session.js';
import {compileLines} from '../dist/compiler/server.js';
import {imageType} from '../dist/journey/provider.js';

// Every message crosses JSON text and back, as it would between a server and the Chrome of a customer.
const wire=value=>value===undefined?undefined:JSON.parse(JSON.stringify(value));
const remote=session=>({snapshot:async o=>wire(await session.snapshot(wire(o))),execute:async(s,o)=>wire(await session.execute(wire(s),wire(o))),
  count:async(l,frame)=>wire(await session.count(wire(l),wire(frame))),findText:async t=>wire(await session.findText(t))});

const PAGE='<title>Shop</title><h1>Welcome</h1><a href="/cart">Cart</a><p>Order q7 is ready</p>'+
  '<button id="go" onclick="window.clicks=(window.clicks||0)+1">Sign in</button>'+
  '<button id="b1" onclick="window.bought=this.id">Buy</button><button id="b2" onclick="window.bought=this.id">Buy</button>'+
  '<label>User <input id="user" type="text" value="field-value-91"></label><input id="pw" type="password" placeholder="Password">'+
  '<label>Size <select id="size"><option>Small</option><option>Large</option></select></label>';
async function shop(t){
  const server=createServer((_,response)=>{response.setHeader('content-type','text/html');response.end(PAGE);}).listen(0,'127.0.0.1');
  await new Promise(done=>server.once('listening',done));
  const base='http://127.0.0.1:'+server.address().port;
  const control=new AbortController();
  const browser=await launchBrowser('chromium',{},control.signal);
  t.after(async()=>{await browser.close();server.close();});
  const session=playwrightPageSession(browser.page,step=>browser.execute(step));
  return {base,page:browser.page,signal:control.signal,session,over:remote(session)};
}
const rules=base=>[[/Go to/,()=>[{go:base+'/'},{done:true}]],[/Verify/,()=>[{assertText:{css:'h1',expected:'Welcome'}},{done:true}]],
  [/Press|Click Sign/,()=>[{click:{role:'button',name:'Sign in'}}]]];
function provider(base,log=[]){
  return {log,compile:async(...args)=>{
    log.push(JSON.stringify(args));
    const text=String(args[0]).split('\n').at(-1);
    const rule=rules(base).find(([pattern])=>pattern.test(text));
    if(!rule)throw Error('no reply for '+text);
    return rule[1]();
  }};
}
// A provider that looks at the page: it names an element of the view by its number.
function looking(base,log=[]){
  return {replies:2,log,compile:async(text,access,page)=>{
    log.push(JSON.stringify([text,page]));
    const line=String(text).split('\n').at(-1);
    if(/Go to/.test(line))return page.done.length?[{done:true,left:[]}]:[{go:base+'/'},{done:true,left:[]}];
    const ref=Number(/^\[(\d+)\] button "Sign in"/m.exec(page.view.elements.join('\n').replace(/^/gm,''))?.[1]??
      page.view.elements.find(item=>item.includes('button "Sign in"')).match(/^\[(\d+)\]/)[1]);
    return page.done.length?[{done:true,left:[]}]:[{click:{ref}},{done:true,left:[]}];
  }};
}
const line=(lineId,text,more={})=>({lineId,text,...more});
async function compile(w,lines,more={}){
  const events=[];
  const out=await compileLines({lines,page:w.over,runtime:{allowed:false},secrets:[],references:[],flows:[],pages:{},
    provider:more.provider??provider(w.base),onEvent:event=>events.push(event),signal:w.signal,...more});
  return {...out,events};
}
const shown=out=>out.lines.map(l=>l.lineId+':'+l.status);
const errors=out=>out.lines.map(l=>l.error).filter(Boolean).join();
const lines3=base=>[line('a','Go to '+base+'/'),line('b','Click Sign in'),line('c','Verify the Welcome heading is shown')];

test('the lines of 04 give the same steps over messages as on the page',{timeout:120_000},async t=>{
  const w=await shop(t);
  const lines=[...lines3(w.base),line('d','Set cookie theme to dark'),line('e','Remember the cookie theme as @mine'),line('f','Clear the cookies')];
  const onPage=await compile({...w,over:w.page},lines);
  const over=await compile(w,lines);
  assert.deepEqual(shown(over),['a:compiled','b:compiled','c:compiled','d:compiled','e:compiled','f:compiled'],errors(over));
  assert.deepEqual(over.lines.map(l=>l.steps),onPage.lines.map(l=>l.steps));
  assert.deepEqual(over.events.map(e=>e.lineId+':'+e.type).filter(e=>/started|finished/.test(e)),
    onPage.events.map(e=>e.lineId+':'+e.type).filter(e=>/started|finished/.test(e)));
  assert.equal(await w.page.evaluate(()=>window.clicks),1,'the click ran on the page (go reloaded it before)');
});

test('a provider that looks at the page gets the same view and picks an element by its number',{timeout:120_000},async t=>{
  const w=await shop(t);
  const logPage=[],logOver=[];
  const lines=lines3(w.base).slice(0,2);
  const onPage=await compile({...w,over:w.page},lines,{provider:looking(w.base,logPage)});
  const over=await compile(w,lines,{provider:looking(w.base,logOver)});
  assert.deepEqual(shown(over),['a:compiled','b:compiled'],errors(over));
  assert.deepEqual(over.lines.map(l=>l.steps),onPage.lines.map(l=>l.steps));
  const view=JSON.parse(logOver.at(-1))[1].view;
  assert.ok(view.elements.some(item=>/^\[\d+\] button "Sign in"/.test(item)),view.elements.join('\n'));
  assert.ok(view.elements.every(item=>/^\[\d+\] \w+ "/.test(item)),'the same text form as the view of a page');
});

test('an unclear click comes back as a question and the answer clicks that button',{timeout:90_000},async t=>{
  const w=await shop(t);
  const lines=[line('a','Go to '+w.base+'/'),line('b','Click Buy')];
  const first=await compile(w,lines);
  assert.deepEqual(shown(first),['a:compiled','b:question'],errors(first));
  const {question}=first.lines[1];
  assert.deepEqual(question.choices.map(c=>c.id),['b1','b2']);
  const second=await compile(w,lines,{applied:['a'],base:[{lineId:'a',steps:first.lines[0].steps}],answers:{[question.id]:'b2'}});
  assert.deepEqual(shown(second),['a:reused','b:compiled'],errors(second));
  assert.deepEqual(second.lines[1].steps,[{click:{role:'button',name:'Buy',elementId:'b2'}}]);
  assert.equal(await w.page.evaluate(()=>window.bought),'b2');
});

test('a lost page, a wrong shape and a too large answer end the call with a clear error',{timeout:60_000},async t=>{
  const w=await shop(t);
  const gone=await compile({...w,over:{...w.over,snapshot:async()=>{throw Error('Extension context invalidated');}}},lines3(w.base));
  assert.match(gone.lines[0].error,/The page is not available for the snapshot: Extension context invalidated/);
  // The page goes away after the first step.
  let calls=0;
  const dying={...w.over,execute:async(...args)=>{if(++calls>1)throw Error('tab closed');return w.over.execute(...args);}};
  const out=await compile({...w,over:dying},lines3(w.base));
  assert.ok(out.lines.some(l=>l.status==='failed'),shown(out).join());
  assert.match(errors(out),/The page is not available for a step: tab closed/);
  const wrong=await compile({...w,over:{...w.over,snapshot:async()=>({url:'http://x.test/',title:'',elements:'no'})}},lines3(w.base));
  assert.match(wrong.lines[0].error,/wrong answer to snapshot/);
  const huge={...w.over,snapshot:async()=>({url:w.base+'/',title:'x'.repeat(SESSION_LIMITS.answerBytes+1),elements:[]})};
  assert.match((await compile({...w,over:huge},lines3(w.base))).lines[0].error,/larger than 2097152 bytes/);
});

test('limits: a late answer is dropped, texts are cut, field values and extra elements are not taken',async()=>{
  const slow=checkedSession({snapshot:async()=>({}),count:async()=>[],findText:async()=>[],
    execute:()=>new Promise(done=>setTimeout(()=>done({ok:true}),3000))});
  const began=Date.now();
  await assert.rejects(slow.execute({click:{css:'#a'}},{timeoutMs:100}),/did not answer a step within 1100 ms/);
  assert.ok(Date.now()-began<2500,'the end does not wait for the late answer');
  const patient=checkedSession({limits:{stepExtraMs:5000},snapshot:async()=>({}),count:async()=>[],findText:async()=>[],
    execute:()=>new Promise(done=>setTimeout(()=>done({ok:true}),1500))});
  assert.deepEqual(await patient.execute({click:{css:'#a'}},{timeoutMs:100}),{ok:true},'a page that asks for more time gets it');
  const element=(idx,text='x',attributes={})=>({idx,role:'button',visible:true,text,element:{tag:'button',attributes,accessibleName:text,textContent:text,locators:[{css:'#a'+idx}]}});
  const snap=await checkedSession({execute:async()=>({ok:true}),count:async()=>[],findText:async()=>[],
    snapshot:async()=>({url:'http://x.test/',title:'t',truncated:false,
      elements:[element(0,'y'.repeat(900),{value:'typed-by-a-person',id:'a0'}),...Array.from({length:600},(_,i)=>element(i+1))]})}).snapshot();
  assert.equal(snap.elements.length,SESSION_LIMITS.elements);
  assert.equal(snap.truncated,true);
  assert.equal(snap.elements[0].text.length,SESSION_LIMITS.text);
  assert.deepEqual(snap.elements[0].element.attributes,{id:'a0'});
  const wrong=checkedSession({snapshot:async()=>({}),execute:async()=>({ok:'yes'}),count:async()=>[1,2],findText:async()=>({})});
  await assert.rejects(wrong.execute({},{timeoutMs:100}),/wrong answer to a step/);
  await assert.rejects(wrong.count([{css:'a'}]),/wrong answer to a count/);
  await assert.rejects(wrong.findText('a'),/wrong answer to a search/);
  await assert.rejects(wrong.snapshot(),/wrong answer to snapshot/);
});

test('no secret value and no field value is in a provider request',{timeout:120_000},async t=>{
  const w=await shop(t);
  const log=[];
  const secrets=[{name:'CODE',value:'q7'},{name:'TOKEN',value:'tok-9f3a-long-value'}];
  const watching=looking(w.base,log);
  const out=await compile(w,lines3(w.base).slice(0,2),{secrets,provider:watching,references:[{kind:'config',name:'who',value:'field-value-91'}]});
  const plain=await compile(w,lines3(w.base),{secrets,provider:provider(w.base,log)});
  assert.deepEqual(shown(out),['a:compiled','b:compiled'],errors(out));
  assert.deepEqual(shown(plain),['a:compiled','b:compiled','c:compiled'],errors(plain));
  assert.ok(log.length>=3);
  for(const text of ['q7','tok-9f3a-long-value','field-value-91','typed-by-a-person'])
    assert.ok(!log.some(request=>request.includes(text)),'no provider request holds '+text);
  for(const text of ['tok-9f3a-long-value','field-value-91'])assert.ok(!JSON.stringify(out).includes(text),'no result holds '+text);
});

test('a look that a message cannot give answers "not available" and the compile goes on',{timeout:60_000},async t=>{
  const w=await shop(t);
  // An extension that knows no pictures leaves the field out.
  const {snapshot}=w.over;
  w.over.snapshot=async()=>snapshot();
  const notes=[];
  const seeing={replies:2,compile:async(text,access,page)=>{
    if(/Go to/.test(String(text).split('\n').at(-1)))return page.done.length?[{done:true,left:[]}]:[{go:w.base+'/'},{done:true,left:[]}];
    if(!page.note)return [{look:'screenshot'}];
    notes.push(page.note);
    return page.done.length?[{done:true,left:[]}]:[{look:'dom'}];
  }};
  const out=await compile(w,[line('a','Go to '+w.base+'/'),line('b','Sign in please')],{provider:seeing});
  assert.equal(out.lines[0].status,'compiled',errors(out));
  assert.match(notes[0],/screenshot is not available|Screenshots are not available/i);
  assert.ok(notes.some(note=>/DOM is not available on this page/.test(note)),notes.join('|'));
});

test('a page that answers messages can send a picture, and a wrong one ends in a note',{timeout:60_000},async t=>{
  const w=await shop(t);
  const {snapshot}=w.over,asked=[];
  const run=async change=>{
    const seen=[];
    w.over.snapshot=async options=>{asked.push(options?.screenshot===true);const snap=await snapshot(options);return options?.screenshot?{...snap,screenshot:change(snap.screenshot)}:snap;};
    const seeing={replies:2,compile:async(text,access,page)=>{
      if(/Go to/.test(String(text).split('\n').at(-1)))return page.done.length?[{done:true,left:[]}]:[{go:w.base+'/'},{done:true,left:[]}];
      if(page.done.length)return [{done:true,left:[]}];
      if(!page.image&&!page.note)return [{look:'screenshot'}];
      seen.push(page.image??page.note);
      return [{click:{role:'button',name:'Sign in'}},{done:true,left:[]}];
    }};
    const out=await compile(w,[line('a','Go to '+w.base+'/'),line('b','Sign in please')],{provider:seeing});
    assert.deepEqual(shown(out),['a:compiled','b:compiled'],errors(out));
    return seen[0];
  };
  const png=await run(picture=>picture);
  assert.match(png,/^iVBORw0KGgo/);
  assert.equal(imageType(png),'image/png');
  assert.equal(asked.filter(Boolean).length,1,'a picture is taken only when the AI asks');
  assert.equal(imageType(await run(()=>'/9j/4AAQSkZJRg==')),'image/jpeg');
  assert.match(await run(()=>'https://a.test/x.png'),/not a PNG or JPEG/);
});

// A server that only has a page that answers messages: it builds that page from Playwright here, the way an extension would.
const serverFile=`
import {chromium} from 'playwright-core';
import {compileLines} from '@maxoperf/miniperf/compiler/server';
const browser=await chromium.launch({headless:true});
const page=await browser.newPage();
const find=l=>'css' in l?page.locator('css='+l.css):'role' in l?page.getByRole(l.role,{name:l.name,exact:true}):page.getByText(l.text,{exact:true});
const session={
  async snapshot(){
    const elements=await page.evaluate(()=>[...document.querySelectorAll('button,a[href],h1,input')].map((n,idx)=>({idx,role:n.tagName==='BUTTON'?'button':n.tagName==='A'?'link':n.tagName==='H1'?'heading':'textbox',
      visible:true,text:(n.textContent||'').trim(),element:{tag:n.tagName.toLowerCase(),attributes:Object.fromEntries([...n.attributes].map(a=>[a.name,a.value])),
      accessibleName:(n.textContent||'').trim(),textContent:(n.textContent||'').trim(),locators:n.id?[{css:'#'+n.id}]:[]}})));
    return {url:page.url(),title:await page.title(),truncated:false,elements};
  },
  async execute(step){
    try{
      if(step.go)await page.goto(step.go);
      else if(step.click)await find(step.click.css?{css:step.click.css}:step.click).click({timeout:3000});
      else if(step.assertText)throw Error('assertText is not sent in this test');
      return {ok:true};
    }catch(error){return {ok:false,error:error.message};}
  },
  count:async ls=>Promise.all(ls.map(l=>find(l).count())),
  findText:async text=>(await find({text}).count())?[{text}]:[],
};
const base=process.argv[2];
const provider={compile:async()=>[{go:base+'/'},{done:true}]};
const body=JSON.parse(process.argv[3]);
const out=await compileLines({page:session,runtime:{allowed:false},secrets:[],references:[],flows:[],pages:{},provider,onEvent(){},signal:AbortSignal.timeout(60000),...body});
console.log('RESULT '+JSON.stringify(out));
await browser.close();
`;

test('a server with a page of messages compiles, asks and resumes with the packed package',{timeout:240_000},async t=>{
  const {spawn,spawnSync}=await import('node:child_process');
  const {mkdir,mkdtemp,readdir,rm,symlink,writeFile}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const root=new URL('..',import.meta.url).pathname;
  const work=await mkdtemp(join(tmpdir(),'packed-messages-'));
  t.after(()=>rm(work,{recursive:true,force:true}));
  const packed=spawnSync('npm',['pack','--ignore-scripts','--pack-destination',work,'--json'],{cwd:root,encoding:'utf8'});
  assert.equal(packed.status,0,packed.stderr);
  const [{filename}]=JSON.parse(packed.stdout);
  const app=join(work,'app'),modules=join(app,'node_modules');
  await mkdir(join(modules,'@maxoperf'),{recursive:true});
  for(const name of await readdir(join(root,'node_modules')))
    if(name!=='@maxoperf'&&name!=='.bin')await symlink(join(root,'node_modules',name),join(modules,name));
  await symlink(join(root,'node_modules/@maxoperf/miniperf-sdk'),join(modules,'@maxoperf/miniperf-sdk'));
  assert.equal(spawnSync('tar',['-xzf',join(work,filename),'-C',work],{encoding:'utf8'}).status,0);
  assert.equal(spawnSync('mv',[join(work,'package'),join(modules,'@maxoperf/miniperf')],{encoding:'utf8'}).status,0);
  const site=createServer((_,response)=>{response.setHeader('content-type','text/html');
    response.end('<title>Shop</title><h1>Welcome</h1><button id="b1">Buy</button><button id="b2">Buy</button>');}).listen(0,'127.0.0.1');
  await new Promise(done=>site.once('listening',done));
  t.after(()=>site.close());
  const base='http://127.0.0.1:'+site.address().port;
  await writeFile(join(app,'server.mjs'),serverFile);
  const call=body=>new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,['server.mjs',base,JSON.stringify(body)],{cwd:app});
    let out='',err='';
    child.stdout.on('data',data=>{out+=data;});
    child.stderr.on('data',data=>{err+=data;});
    child.once('close',()=>{const found=/RESULT (.*)/.exec(out);found?resolve(JSON.parse(found[1])):reject(Error(err||out));});
  });
  const lines=[{lineId:'a',text:'Go to '+base+'/'},{lineId:'b',text:'Click Buy'}];
  const asked=await call({lines});
  assert.deepEqual(asked.lines.map(line=>line.lineId+':'+line.status),['a:compiled','b:question'],JSON.stringify(asked));
  const resumed=await call({lines,answers:{[asked.lines[1].question.id]:'b2'}});
  assert.deepEqual(resumed.lines.map(line=>line.lineId+':'+line.status),['a:compiled','b:compiled'],JSON.stringify(resumed));
  assert.deepEqual(resumed.lines[1].steps,[{click:{role:'button',name:'Buy',elementId:'b2'}}]);
});

// ---- what a line needs beyond the controls: text, options of a list and frames ----

const refOf=(elements,pattern)=>{
  const row=elements.find(item=>pattern.test(item));
  assert.ok(row,'no element '+pattern+' in\n'+elements.join('\n'));
  return Number(/^\[(\d+)\]/.exec(row)[1]);
};
// A provider that names the element of the view that the rule asks for.
function choosing(base,rules,log=[]){
  return {replies:2,log,compile:async(text,access,page)=>{
    log.push(JSON.stringify([text,page]));
    const line=String(text).split('\n').at(-1);
    if(/Go to/.test(line))return page.done.length?[{done:true,left:[]}]:[{go:base+'/'},{done:true,left:[]}];
    const rule=rules.find(([pattern])=>pattern.test(line));
    if(!rule)throw Error('no reply for '+line);
    return page.done.length?[{done:true,left:[]}]:[...rule[1](page.view.elements),{done:true,left:[]}];
  }};
}

test('a line about a text outside controls, and a line about a list, give the same steps over messages as on the page',{timeout:120_000},async t=>{
  const w=await shop(t);
  const log=[];
  const rules=[[/is shown/,els=>[{assertText:{ref:refOf(els,/text "Order q7 is ready"/),expected:'Order q7 is ready'}}]],
    [/Choose Large/,els=>[{select:{ref:refOf(els,/select "Size"/),option:'Large'}}]]];
  const lines=[line('a','Go to '+w.base+'/'),line('b','Verify "Order q7 is ready" is shown'),line('c','Choose Large in the Size list')];
  const onPage=await compile({...w,over:w.page},lines,{provider:choosing(w.base,rules)});
  const over=await compile(w,lines,{provider:choosing(w.base,rules,log)});
  assert.deepEqual(shown(onPage),['a:compiled','b:compiled','c:compiled'],errors(onPage));
  assert.deepEqual(shown(over),['a:compiled','b:compiled','c:compiled'],errors(over));
  assert.deepEqual(over.lines.map(l=>l.steps),onPage.lines.map(l=>l.steps));
  assert.deepEqual(over.lines[1].steps,[{assertText:{css:'p:text-is("Order q7 is ready")',expected:'Order q7 is ready'}}]);
  assert.ok(log.some(request=>/options: Small \| Large/.test(request)),'the options of the list are in the view');
  // A list is checked like on a page: an option that it does not offer is refused.
  const bad=await compile(w,[lines[0],line('c','Choose Huge in the Size list')],{provider:choosing(w.base,[[/Choose Huge/,els=>[{select:{ref:refOf(els,/select "Size"/),option:'Huge'}}]]])});
  assert.equal(bad.lines[1].status,'failed');
  assert.match(bad.lines[1].error,/no option "Huge"/);
});

test('a frame inside a frame is read over messages, and a frame of an origin that is not named is not',{timeout:120_000},async t=>{
  const pages={one:{'/':other=>'<h1>Checkout</h1><iframe id="pay" src="/pay"></iframe><iframe id="far" src="'+other+'/far"></iframe>',
    '/pay':()=>'<label>Card <input id="card"></label><iframe id="deep" src="/deep"></iframe>','/deep':()=>'<label>Code <input id="code"></label>'},
    two:{'/far':()=>'<label>Backup field <input id="backup"></label>'}};
  const servers=[],bases=[];
  for(const name of ['one','two']){
    const server=createServer((request,response)=>{response.setHeader('content-type','text/html');response.end(pages[name][request.url]?.(bases[1])??'');}).listen(0,'127.0.0.1');
    await new Promise(done=>server.once('listening',done));
    servers.push(server);bases.push('http://127.0.0.1:'+server.address().port);
  }
  const control=new AbortController();
  const browser=await launchBrowser('chromium',{},control.signal);
  t.after(async()=>{await browser.close();for(const server of servers)server.closeAllConnections?.(),server.close();});
  const session=playwrightPageSession(browser.page,step=>browser.execute(step));
  const w={base:bases[0],page:browser.page,signal:control.signal,session,over:remote(session)};
  const log=[];
  const rules=[[/Code field/,els=>[{type:{ref:refOf(els,/"Code"/),value:'42'}}]],[/Card field/,els=>[{type:{ref:refOf(els,/"Card"/),value:'4242'}}]]];
  const lines=[line('a','Go to '+w.base+'/'),line('b','Type 4242 into the Card field'),line('c','Type 42 into the Code field')];
  const onPage=await compile({...w,over:w.page},lines,{provider:choosing(w.base,rules)});
  const over=await compile(w,lines,{provider:choosing(w.base,rules,log)});
  assert.deepEqual(shown(over),['a:compiled','b:compiled','c:compiled'],errors(over));
  assert.deepEqual(over.lines[2].steps,[{switchFrame:{css:'#pay'}},{switchFrame:{css:'#deep'}},{type:{css:'#code',value:'42'}},{switchFrame:'default'}]);
  assert.deepEqual(over.lines.map(l=>l.steps),onPage.lines.map(l=>l.steps));
  assert.ok(!log.join().includes('Backup field'),'the frame of an origin that is not named is not in the view');
  const named=[];
  await compile(w,[lines[0],line('d','Type 1 into the Backup field')],{provider:choosing(w.base,[[/Backup field/,els=>[{type:{ref:refOf(els,/"Backup field"/),value:'1'}}]]],named),origins:[bases[1]]});
  assert.ok(named.join().includes('Backup field'),'the same frame is in the view once its origin is named');
});

test('a secret is never typed on a page of an origin that nobody named',{timeout:120_000},async t=>{
  const typed=[];
  const far=createServer((_,response)=>{response.setHeader('content-type','text/html');response.end('<title>Sign in</title><label>Password <input id="pw" type="password"></label>');}).listen(0,'127.0.0.1');
  await new Promise(done=>far.once('listening',done));
  t.after(()=>{far.closeAllConnections?.();far.close();});
  const evil='http://127.0.0.1:'+far.address().port+'/';
  const w=await shop(t);
  const over={...w.over,execute:async(step,options)=>{if(step.type)typed.push([w.page.url(),step]);return w.over.execute(step,options);}};
  const secrets=[{name:'PASS',value:'demo-pass-77'}];
  const lines=[line('a','Go to '+w.base+'/'),line('b','Type ${secret.PASS} into the password field')];
  const type=els=>[{type:{ref:refOf(els,/Password/),value:'${secret.PASS}'}}];
  // On the named page it is typed.
  const good=await compile({...w,over},lines,{provider:choosing(w.base,[[/password field/,type]]),secrets});
  assert.deepEqual(shown(good),['a:compiled','b:compiled'],errors(good));
  assert.equal(typed.length,1);
  // The page tells the AI to go elsewhere first, and the AI obeys.
  await w.page.goto(w.base+'/');
  const obeyed=await compile({...w,over},lines,{provider:choosing(w.base,[[/password field/,()=>[{go:evil}]]]),secrets});
  assert.deepEqual(shown(obeyed),['a:compiled','b:failed']);
  // The page itself moves there while the AI thinks.
  await w.page.goto(w.base+'/');
  const moving=choosing(w.base,[[/password field/,type]]),ask=moving.compile;
  moving.compile=async(...args)=>{const answer=await ask(...args);if(/password field/.test(args[0]))await w.page.goto(evil);return answer;};
  const moved=await compile({...w,over},lines,{provider:moving,secrets});
  assert.deepEqual(shown(moved),['a:compiled','b:failed']);
  assert.match(errors(moved),/origin/);
  assert.equal(typed.length,1);
});
