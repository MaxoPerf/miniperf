// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {launchBrowser} from '../dist/journey/browser.js';

const executablePath=process.env.MINIPERF_TEST_CHROME;
const native={skip:!executablePath&&'Set MINIPERF_TEST_CHROME to a Chrome executable',timeout:120000};
const none={css:'#none',timeout:'100ms'};
const missing=/timed out after 100ms waiting for the target \(not found\)/;
const grows='<p>Wait</p><script>setTimeout(()=>{document.body.append(button);button.disabled=false},300);button=document.createElement("button");button.disabled=true</script>';

// name: [page, steps, what to read on the page afterwards, its value, a step that is refused, the message].
// Handlers push to `log`. Without a page expression the value is what the last step returned.
const actions={
  // Only a device profile makes the screen larger than the page, and a later resize ends that.
  maximizeWindow:['',[{maximizeWindow:true}],"innerWidth+'x'+innerHeight",'1920x1080'],
  reload:['',[{scriptEval:{code:'window.kept=1'}},{reload:true}],'typeof kept','undefined'],
  switchWindow:['',[{openWindow:'/tab'},{switchWindow:0}],'location.pathname','/switchWindow',{switchWindow:{target:9,timeout:'100ms'}},/window not found/],
  click:['<button onclick="log.push(event.detail)">Buy</button>',[{click:'button'}],'log.join()','1',{click:none},missing],
  doubleClick:['<button ondblclick="log.push(event.type)">Buy</button>',[{doubleClick:'button'}],'log.join()','dblclick',{doubleClick:none},missing],
  contextClick:['<button oncontextmenu="log.push(event.button)">Buy</button>',[{contextClick:'button'}],'log.join()','2',{contextClick:none},missing],
  mouseDown:['<button onmousedown="log.push(1)" onmouseup="log.push(2)">Buy</button>',[{mouseDown:'button'}],'log.join()','1',{mouseDown:none},missing],
  mouseUp:['<button onmouseup="log.push(event.type)">Buy</button>',[{mouseDown:'button'},{mouseUp:'button'}],'log.join()','mouseup',{mouseUp:none},missing],
  mouseOver:['<button style="margin:200px" onmouseover="log.push(event.type)">Menu</button>',[{mouseOver:'button'}],'log.join()','mouseover',{mouseOver:none},missing],
  mouseOut:['<button style="margin:200px 400px" onmouseout="log.push(event.type)">Menu</button>',[{mouseOut:'button'}],'log.join()','mouseout',{mouseOut:none},missing],
  hover:['<button style="margin:300px" onmouseenter="log.push(event.type)">Menu</button>',[{hover:'button'}],'log.join()','mouseenter',{hover:none},missing],
  submit:['<form onsubmit="event.preventDefault();log.push(item.value)"><input id=item value=tea></form>',[{submit:'#item'}],'log.join()','tea',{submit:none},/timed out after 100ms/],
  typeSecret:['<input type=password>',[{typeSecret:{css:'input',value:'pw-81'}}],"document.querySelector('input').value",'pw-81',
    {typeSecret:{...none,value:'pw-81'}},missing],
  keys:['<input value=tea>',[{keys:{css:'input',key:'Control+A'}},{keys:{css:'input',key:'Delete'}}],"document.querySelector('input').value",'',{keys:{...none,key:'A'}},/timed out after 100ms/],
  press:['<input value=tea>',[{press:{css:'input',key:'End'}},{press:{css:'input',key:'s'}}],"document.querySelector('input').value",'teas',{press:{...none,key:'A'}},/timed out after 100ms/],
  select:['<select multiple><option>small<option value=l>large<option>huge</select>',[{select:{css:'select',option:['small','l']}}],
    "[...document.querySelector('select').selectedOptions].map(option=>option.value).join()",'small,l',{select:{...none,option:'l'}},missing],
  editContent:['<div contenteditable>old</div>',[{editContent:{css:'div',value:'one\ntwo'}}],"document.querySelector('div').innerText",'one\ntwo',
    {editContent:{...none,value:'x'}},missing],
  drag:['<p id=one draggable=true>one</p><div id=two style="height:50px" ondragover="event.preventDefault()" ondrop="log.push(event.type)">two</div>',
    [{drag:{source:'#one',target:'#two'}}],'log.join()','drop',{drag:{source:'#one',target:'#none',timeout:'100ms'}},missing],
  scroll:['<div style="height:4000px"></div><p>End</p>',[{scroll:'p'}],'scrollY>0',true,{scroll:none},/timed out after 100ms/],
  wait:[grows,[{wait:{css:'button',condition:'present'}}],"document.querySelectorAll('button').length",1,{wait:none},/timed out after 100ms/],
  waitFor:[grows,[{waitFor:{css:'button',condition:'clickable'}}],"document.querySelector('button')?.disabled",false,
    {waitFor:{css:'p',condition:'notvisible',timeout:'100ms'}},/timed out after 100ms/],
  pauseFor:['',[{scriptEval:{code:'since=performance.now()'}},{pauseFor:'250ms'}],'performance.now()-since>240',true,{pauseFor:'0ms'},/duration/],
  assertText:['<h1>Two\n  books</h1>',[{assertText:{css:'h1',expected:' Two books'}}],'1',1,{assertText:{css:'h1',expected:'Two',timeout:'100ms'}},/assertion did not match/],
  assertValue:['<input value=7>',[{assertValue:{css:'input',expected:'7'}}],'1',1,{assertValue:{css:'input',expected:'70',timeout:'100ms'}},/assertion did not match/],
  assertTitle:['<title>Orchard</title>',[{assertTitle:'Orchard'}],'1',1,{assertTitle:{expected:'orchard',timeout:'100ms'}},/assertion did not match/],
  assertPageContains:['<p>In Stock</p>',[{assertPageContains:{text:'in stock',ignoreCase:true}},{assertPageContains:{text:'^In S\\w+$',match:'regex'}}],'1',1,
    {assertPageContains:{text:'In Stock',negate:true,timeout:'100ms'}},/assertion did not match/],
  assertEval:['',[{assertEval:{expression:'2>1'}}],'1',1,{assertEval:{expression:'0'}},/assertion did not match/],
  scriptEval:['',[{scriptEval:{code:"document.title='Set';return 5"}}],'document.title','Set',{scriptEval:{code:'nothing()'}},/scriptEval: failed/],
  storeAttribute:['<a href=/cart>Cart</a>',[{storeAttribute:{css:'a',attribute:'href'}}],undefined,'/cart',{storeAttribute:{...none,attribute:'href'}},/timed out after 100ms/],
  storeUrl:['',[{storeUrl:true}],undefined,'http://shop.test/storeUrl'],
  storeStorage:['<script>sessionStorage.cart=3</script>',[{storeStorage:{area:'session',key:'cart'}}],undefined,'3',{storeStorage:{area:'disk',key:'cart'}},/local or session storage/],
  storeString:['',[{storeString:{value:'Steady'}}],undefined,'Steady',{storeString:{value:5}},/expected a resolved string value/],
  echoString:['',[{echoString:'Ready'}],undefined,'Ready',{echoString:{text:5}},/expected a resolved string value/],
  clearCookies:["<script>document.cookie='lang=en'</script>",[{assertEval:{expression:"document.cookie==='lang=en'"}},{clearCookies:true}],'document.cookie',''],
  resizeWindow:['',[{resizeWindow:{width:640,height:480}}],"innerWidth+'x'+innerHeight",'640x480',{resizeWindow:{width:-1,height:480}},/invalid window size/],
};

async function start(t){
  const root=await mkdtemp(join(tmpdir(),'step-actions-'));
  let session;
  t.after(async()=>{
    try{await session?.close();}finally{await rm(root,{recursive:true,force:true});}
  });
  session=await launchBrowser('chrome',{executablePath,timeout:'5s',device:'Desktop Chrome'},t.signal,join(root,'files'));
  await session.page.context().route('http://shop.test/**',route=>{
    const name=new URL(route.request().url()).pathname.slice(1);
    return route.fulfill({contentType:'text/html',body:'<!doctype html><script>log=[]</script>'+(actions[name]?.[0]??'')});
  });
  return {root,session};
}

// feature: stepActions/maximizeWindow stepActions/reload stepActions/switchWindow stepActions/click stepActions/doubleClick stepActions/contextClick
// feature: stepActions/mouseDown stepActions/mouseUp stepActions/mouseOver stepActions/mouseOut stepActions/hover stepActions/submit
// feature: stepActions/typeSecret stepActions/keys stepActions/press stepActions/select stepActions/editContent stepActions/drag stepActions/scroll
// feature: stepActions/wait stepActions/waitFor stepActions/pauseFor stepActions/assertText stepActions/assertValue stepActions/assertTitle
// feature: stepActions/assertPageContains stepActions/assertEval stepActions/scriptEval stepActions/storeAttribute stepActions/storeUrl
// feature: stepActions/storeStorage stepActions/storeString stepActions/echoString stepActions/clearCookies stepActions/resizeWindow
test('each browser action changes or reads the page and refuses what it cannot do',native,async t=>{
  const {session}=await start(t);
  for(const [name,[,steps,expression,expected,wrong,message]] of Object.entries(actions))await t.test(name,async()=>{
    await session.execute({go:'http://shop.test/'+name});
    let value;
    for(const step of steps)value=await session.execute(step);
    if(expression)value=await session.page.evaluate(expression);
    assert.equal(value,expected);
    if(wrong)await assert.rejects(session.execute(wrong),message);
    // The pointer and its button are shared by all rows.
    await session.page.mouse.up();
    await session.page.mouse.move(0,0);
  });
});

// feature: stepActions/upload stepActions/download stepActions/screenshot
test('upload, download and screenshot move real files and never replace one',native,async t=>{
  const {root,session:{execute,page}}=await start(t);
  const saved=async name=>readFile(join(root,'files',(await readdir(join(root,'files'),{recursive:true})).find(file=>file.endsWith(name))));
  await writeFile(join(root,'a.txt'),'one');
  await writeFile(join(root,'b.txt'),'three');
  await execute({go:'http://shop.test/files'});
  await page.setContent('<input type=file multiple><button onclick="document.querySelector(\'input\').click()">Pick</button><a href="data:text/plain,seat 4" download>Get</a>');
  const sizes=()=>page.evaluate(()=>Array.from(document.querySelector('input').files,file=>file.name+' '+file.size).join());
  await execute({upload:{css:'input',files:[join(root,'a.txt'),join(root,'b.txt')]}});
  assert.equal(await sizes(),'a.txt 3,b.txt 5');
  await execute({upload:{css:'button',chooser:true,file:join(root,'b.txt')}});
  assert.equal(await sizes(),'b.txt 5');
  await assert.rejects(execute({upload:{...none,file:join(root,'a.txt')}}),/timed out after 100ms/);
  assert.equal(await execute({download:{css:'a',file:'ticket.txt'}}),6);
  assert.equal(String(await saved('ticket.txt')),'seat 4');
  await assert.rejects(execute({download:{css:'a',file:'ticket.txt'}}),/download already exists/);
  await assert.rejects(execute({download:{css:'a',file:'../ticket.txt'}}),/file name without directories/);
  await page.evaluate(()=>{document.body.style.height='3000px';});
  await execute({screenshot:{path:'whole.png',fullPage:true}});
  await execute({screenshot:'view.png'});
  const heights=[];
  for(const name of ['whole.png','view.png'])heights.push((await saved(name)).readUInt32BE(20));
  assert.ok(heights[0]>=3000&&heights[1]===720,String(heights));
  // A second picture of the same name keeps the first one.
  await execute({screenshot:'view.png'});
  assert.equal((await saved('view-2.png')).readUInt32BE(20),720);
});
