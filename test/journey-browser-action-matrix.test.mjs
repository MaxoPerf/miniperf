// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {failureOf} from '../dist/journey/failures.js';
import {launchBrowser} from '../dist/journey/browser.js';
import {browserActions} from '../dist/journey/declarations.js';

// TASK-1936 AC1: every action in the catalog runs on a real browser and its effect is observed.
// The final assertion fails when an action is added to the catalog without a case here.
const chrome=process.env.MINIPERF_TEST_CHROME;
const page=`<title>Matrix</title>
<style>#hover{width:100px;height:30px}#far{margin-top:3000px}</style>
<script>const log=m=>document.getElementById('log').textContent+=m+';';</script>
<button id="b" onclick="log('click')" ondblclick="log('dbl')" oncontextmenu="log('context');return false"
 onmousedown="log('down')" onmouseup="log('up')">b</button>
<div id="hover" onmouseover="log('over')" onmouseout="log('out')">hover</div>
<form onsubmit="log('submit');return false"><input id="name" name="q" onkeydown="log('key'+event.key)"></form>
<input id="pw" type="password">
<select id="sel"><option>a</option><option>b</option></select>
<div id="edit" contenteditable>old</div>
<input id="box" type="checkbox">
<div id="src" draggable="true" ondragstart="event.dataTransfer.setData('t','x')">src</div>
<div id="dst" style="width:80px;height:40px" ondragover="event.preventDefault()" ondrop="event.preventDefault();log('drop')">dst</div>
<a id="attr" data-k="v" href="/file.txt" download="got.txt">download</a>
<input id="file" type="file" onchange="log('file:'+this.files[0].name)">
<button id="ask" onclick="log('confirm:'+confirm('ok?'))">ask</button>
<iframe name="child" src="/child"></iframe>
<div id="far">far</div>
<output id="log"></output>`;

async function fixture(t) {
  const server=createServer((req,res)=>{
    if(req.url==='/file.txt'){res.setHeader('content-disposition','attachment; filename=got.txt');return res.end('payload');}
    res.setHeader('content-type','text/html');
    res.end(req.url.startsWith('/second')?'<title>Second</title><p>second page</p>':req.url==='/child'?'<p id="in">inside</p>':page);
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>server.close());
  const dir=await mkdtemp(join(process.env.TMPDIR??tmpdir(),'matrix-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return {url:'http://127.0.0.1:'+server.address().port+'/',dir};
}

for(const [name,options,skip] of [
  ['chrome',{executablePath:chrome},!chrome&&'Set MINIPERF_TEST_CHROME'],
  ['firefox',{},process.env.MINIPERF_TEST_FIREFOX==='0'&&'Firefox disabled'],
  ['webkit',{},!process.env.MINIPERF_TEST_WEBKIT&&'Set MINIPERF_TEST_WEBKIT=1 where Playwright WebKit is installed'],
]) {
  test(`${name}: every catalog action runs with an observed effect`,{skip,timeout:170000},async t=>{
    const {url,dir}=await fixture(t);
    const s=await launchBrowser(name,{...options,timeout:'45s',viewport:{width:800,height:600}},new AbortController().signal,dir);
    t.after(()=>s.close());
    const ran=new Set();
    const run=(action,value=true)=>{ran.add(action);return s.execute({[action]:value});};
    const logged=text=>run('assertPageContains',text);
    const value=expression=>s.page.evaluate(expression);

    await run('go',url);
    await run('assertTitle','Matrix');
    await run('click','#b');await logged('click;');
    await run('doubleClick','#b');await logged('dbl;');
    await run('contextClick','#b');await logged('context;');
    await run('mouseDown','#b');await run('mouseUp','#b');await logged('down;up;');
    await run('mouseOver','#hover');await logged('over;');
    await run('mouseOut','#hover');await logged('out;');
    await run('hover','#hover');
    await run('type',{target:'#name',value:'maxo'});await run('assertValue',{css:'#name',expected:'maxo'});
    await run('typeSecret',{target:'#pw',value:'s3cret'});assert.equal(await value("document.querySelector('#pw').value"),'s3cret');
    await run('press',{css:'#name',key:'a'});await logged('keya;');
    await run('keys',{css:'#name',key:'Tab'});await logged('keyTab;');
    await run('submit','#name');await logged('submit;');
    await run('select',{css:'#sel',option:'b'});assert.equal(await value("document.querySelector('#sel').value"),'b');
    await run('editContent',{target:'#edit',value:'new'});await run('assertText',{css:'#edit',expected:'new'});
    await run('check','#box');assert.equal(await value("document.querySelector('#box').checked"),true);
    await run('uncheck','#box');assert.equal(await value("document.querySelector('#box').checked"),false);
    await run('drag',{source:'#src',target:'#dst'});await logged('drop;');
    await run('wait','#b');await run('waitFor',{css:'#b',condition:'clickable'});
    const before=Date.now();await run('pauseFor','300ms');assert.ok(Date.now()-before>=290);
    await run('scroll','#far');assert.ok(await value('scrollY')>0);
    assert.equal(await run('read','#b'),'b');
    assert.equal(await run('storeText','#b'),'b');
    assert.match(await run('storeValue','#name'),/maxo/);
    assert.equal(await run('storeAttribute',{css:'#attr',attribute:'data-k'}),'v');
    assert.equal(await run('storeUrl'),url);
    assert.equal(await run('storeTitle'),'Matrix');
    assert.equal(await run('storeString','lit'),'lit');
    assert.equal(await run('echoString','echo'),'echo');
    assert.equal(await run('storeEval','1+1'),2);
    await run('assertEval','document.title==="Matrix"');
    await assert.rejects(s.execute({assertEval:'false'}),{name:'AssertionError'});
    await run('scriptEval',"localStorage.setItem('k','stored')");
    assert.equal(await run('storeStorage',{area:'local',key:'k'}),'stored');
    ran.add('setCookie');await s.execute({action:'setCookie',cookie:'c',value:'1'});
    assert.equal(await run('storeCookie','c'),'1');
    await run('clearCookies');assert.equal(await s.execute({storeCookie:'c'}),undefined);
    // What is not there is no value, and with `required: true` it is a failed step that names it.
    assert.equal(await s.execute({storeUrl:{queryParam:'zz'}}),null);
    for(const [step,message] of [
      [{storeCookie:{cookie:'c',required:true}},'Browser storeCookie: Cookie "c" was not found'],
      [{storeUrl:{queryParam:'zz',required:true}},'Browser storeUrl: Query parameter "zz" is not in the URL'],
      [{storeStorage:{area:'session',key:'zz',required:true}},'Browser storeStorage: sessionStorage key "zz" was not found'],
      [{storeAttribute:{css:'#attr',attribute:'data-zz',required:true}},'Browser storeAttribute: Attribute "data-zz" was not found on the element'],
    ])await assert.rejects(s.execute(step),error=>error.message===message&&failureOf(error).reason===message.split(': ').slice(1).join(': '));
    assert.equal(await s.execute({storeStorage:{area:'local',key:'k',required:true}}),'stored');
    await assert.rejects(s.execute({storeCookie:{cookie:'c',required:'yes'}}),/"required" is true or false/);
    const up=join(dir,'up.txt');await writeFile(up,'x');
    await run('upload',{css:'#file',file:up});await logged('file:up.txt;');
    assert.equal(await run('download',{css:'#attr',file:'got.txt'}),7);
    await run('dialog','dismiss');await s.execute({click:'#ask'});await logged('confirm:false;');
    assert.equal(Buffer.from(await run('screenshot')).subarray(1,4).toString(),'PNG');
    await run('switchFrame','name=child');await s.execute({assertText:{css:'#in',expected:'inside'}});
    await s.execute({switchFrame:'default'});
    await run('resizeWindow',{width:640,height:480});assert.equal(await value('innerWidth'),640);
    await run('maximizeWindow');assert.equal(await value('innerWidth'),await value('screen.availWidth'));
    await s.execute({go:url+'second'});
    await run('back');await run('assertTitle','Matrix');
    await run('forward');await run('assertTitle','Second');
    await run('reload');await logged('second page');
    await run('openWindow','/second?2');
    await run('switchWindow',0);
    await s.execute({switchWindow:1});
    await run('closeWindow');
    assert.equal(s.page.context().pages().length,1);
    assert.deepEqual([...browserActions].filter(a=>!ran.has(a)),[]);
  });
}
