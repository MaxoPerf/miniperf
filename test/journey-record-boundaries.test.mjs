// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdtemp,readFile,readdir,rm,stat,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {chromium,firefox,webkit} from 'playwright-core';
import {launchBrowser} from '../dist/journey/browser.js';
import {inferVersion,validate} from '../dist/schemas/index.js';
import {readProject} from '../dist/journey/project.js';
import {interpolate} from '../dist/journey/variables.js';
import {recordCommand,recordPage} from '../dist/journey/record.js';

const chrome=process.env.MINIPERF_TEST_CHROME;
const browsers=[
  ['chrome',chrome && {executablePath:chrome},'Set MINIPERF_TEST_CHROME to a Chrome executable'],
  ['firefox',existsSync(firefox.executablePath()) && {},'Playwright Firefox is not installed'],
  ['webkit',existsSync(webkit.executablePath()) && {},'Playwright WebKit is not installed']
];

async function serve(t,handler) {
  const server=createServer((req,res)=>{res.setHeader('content-type','text/html');handler(req,res);});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return server.address().port;
}

async function setup(t,name,options,artifacts) {
  const dir=await mkdtemp(join(process.cwd(),'.record-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const launch=async(extra={},folder)=>{
    const session=await launchBrowser(name,{...options,...extra},new AbortController().signal,folder);
    t.after(()=>session.close());
    return session;
  };
  return {dir,launch};
}

// feature: commands/record cliFlags/frame-origin
test('record rejects a frame origin that is not a bare HTTP(S) origin',async()=>{
  for(const origin of ['*','file:///x','https://example.test/','https://user@example.test'])
    await assert.rejects(recordCommand(['https://example.org','--output','unused.yaml','--frame-origin',origin]),/origin/);
});

for(const [name,options,skip] of browsers) {
  test(name+': record and replay open shadow roots and shadow hosted frames',{skip:!options&&skip,timeout:60000},async t=>{
    const port=await serve(t,(req,res)=>{
      if(req.url==='/frame') return res.end('<input id=query>');
      res.end(`<input id=name><div id=first></div><div id=second></div><div id=holder></div><script>
        for(const id of ['first','second']) {
          const root=document.getElementById(id).attachShadow({mode:'open'});
          root.innerHTML='<input id=name><input type=password><select><option>A</option><option>B</option></select><button>Save</button>';
          root.querySelector('button').onclick=e=>e.target.textContent='Saved';
        }
        document.getElementById('holder').attachShadow({mode:'open'}).innerHTML='<iframe id=inner src="/frame"></iframe>';
      </script>`);
    });
    const url='http://127.0.0.1:'+port+'/';
    const {dir,launch}=await setup(t,name,options);
    const {page}=await launch();
    const recording=await recordPage(page,url,false,name);
    await page.locator('#second #name').pressSequentially('shadow');
    await page.locator('#first input[type=password]').fill('do-not-save');
    await page.locator('#second select').press('ArrowDown');
    await page.locator('#second select').press('Tab');
    await page.locator('#second button').click();
    await page.frameLocator('#inner').locator('#query').fill('framed');
    const file=join(dir,'shadow.yaml');
    const {secrets}=await recording.save(file);
    assert.doesNotMatch(await readFile(file,'utf8'),/do-not-save/);
    const {plans:[{steps}]}=readProject(file);
    const replay=await launch();
    for(const step of steps) await replay.execute(interpolate(step,{secret:{[secrets[0]]:'replacement'}}));
    assert.equal(await replay.page.locator('#second #name').inputValue(),'shadow');
    assert.equal(await replay.page.locator('#first #name').inputValue(),'');
    assert.equal(await replay.page.locator('#name').first().inputValue(),'');
    assert.equal(await replay.page.locator('#first input[type=password]').inputValue(),'replacement');
    assert.equal(await replay.page.locator('#second select').inputValue(),'B');
    assert.equal(await replay.page.locator('#second button').innerText(),'Saved');
    assert.equal(await replay.page.locator('#first button').innerText(),'Save');
    assert.equal(await replay.page.frameLocator('#inner').locator('#query').inputValue(),'framed');
  });

  test(name+': closed shadow roots prevent saving',{skip:!options&&skip,timeout:60000},async t=>{
    const port=await serve(t,(req,res)=>res.end(`<div id=host></div><script>
      const root=document.getElementById('host').attachShadow({mode:'closed'});
      root.innerHTML='<input style="width:300px;height:100px">';</script>`));
    const {dir,launch}=await setup(t,name,options);
    const {page}=await launch();
    const recording=await recordPage(page,'http://127.0.0.1:'+port+'/',false,name);
    await page.locator('#host').click({position:{x:20,y:20}});
    await page.keyboard.type('hidden');
    const file=join(dir,'closed.yaml');
    await assert.rejects(recording.save(file),e=>/closed shadow/.test(e.message)&&!e.message.includes('hidden'));
    await assert.rejects(stat(file),{code:'ENOENT'});
  });

  test(name+': record and replay one explicitly bound cross-origin frame',{skip:!options&&skip,timeout:60000},async t=>{
    let child, rogue;
    const top=await serve(t,(req,res)=>res.end(`<input id=query><iframe id=pay src="${child}"></iframe>
      <button onclick="this.textContent='Done'">Finish</button>`));
    child=await serve(t,(req,res)=>res.end(`<input id=query><input type=password>
      <div id=receipt contenteditable oninput="this.dataset.edited='yes'">old</div>
      <div id=rich contenteditable><b>keep</b></div>
      <button onclick="this.textContent='Paid'">Pay</button>`));
    rogue=await serve(t,(req,res)=>res.end('<input id=query><input type=password>'));
    const origin='http://localhost:'+child;
    child=origin+'/';
    rogue='http://localhost:'+rogue;
    const url='http://127.0.0.1:'+top+'/';
    const {dir,launch}=await setup(t,name,options);
    const {page}=await launch();

    const unbound=await recordPage(page,url,false,name);
    await page.frameLocator('#pay').locator('#query').fill('cross-origin-data');
    await assert.rejects(unbound.save(join(dir,'unbound.yaml')),e=>/same-origin/.test(e.message)&&!e.message.includes('cross-origin-data'));

    const wrong=await recordPage(await page.context().newPage(),url,false,name,rogue);
    const wrongPage=page.context().pages().at(-1);
    await wrongPage.frameLocator('#pay').locator('#query').fill('other-origin-data');
    await assert.rejects(wrong.save(join(dir,'wrong.yaml')),/same-origin/);

    const second=await page.context().newPage();
    const recording=await recordPage(second,url,false,name,origin);
    const pay=second.frameLocator('#pay');
    await second.locator('#query').fill('outside');
    await pay.locator('#query').pressSequentially('inside');
    await pay.locator('input[type=password]').fill('do-not-save');
    // Bug: the recorder saved editContent but pinned frames replayed only inputs and textareas.
    // Fix: write plain text on the origin-checked node, never through page-wide keyboard input.
    await pay.locator('#receipt').fill('pay <b>now</b>');
    await pay.locator('button').click();
    await second.locator('button').click();
    const file=join(dir,'bound.yaml');
    assert.deepEqual((await recording.save(file)).secrets,['PASSWORD_1']);
    assert.doesNotMatch(await readFile(file,'utf8'),/do-not-save/);
    const {plans:[{steps,scenario}]}=readProject(file);
    assert.deepEqual(scenario.browser,{name,frameOrigin:origin});
    const replay=await launch({frameOrigin:origin});
    const values={secret:{PASSWORD_1:'replacement'}};
    for(const step of steps) await replay.execute(interpolate(step,values));
    const framed=replay.page.frameLocator('#pay');
    assert.equal(await replay.page.locator('#query').inputValue(),'outside');
    assert.equal(await framed.locator('#query').inputValue(),'inside');
    assert.equal(await framed.locator('input[type=password]').inputValue(),'replacement');
    const receipt=framed.locator('#receipt');
    assert.equal(await receipt.innerText(),'pay <b>now</b>');
    assert.equal(await receipt.locator('b').count(),0);
    assert.equal(await receipt.getAttribute('data-edited'),'yes');
    await replay.execute({switchFrame:{css:'#pay'}});
    await replay.execute({editContent:{css:'#receipt',value:'one\ntwo'}});
    assert.equal(await receipt.innerText(),'one\ntwo');
    await assert.rejects(replay.execute({editContent:{css:'#rich',value:'overwrite'}}),/editable text field/);
    assert.equal(await framed.locator('#rich b').innerText(),'keep');
    assert.equal(await framed.locator('button').innerText(),'Paid');
    assert.equal(await replay.page.locator('button').innerText(),'Done');

    // The same selected frame on another origin must not receive the value.
    const selected=await (await replay.page.locator('#pay').elementHandle()).contentFrame();
    await selected.goto(rogue+'/');
    await replay.execute({switchFrame:'default'});
    await replay.execute({switchFrame:{css:'#pay'}});
    const secret=interpolate(steps.find(s=>s.type?.value==='${secret.PASSWORD_1}'),values);
    await assert.rejects(replay.execute(secret),e=>/origin/.test(e.message)&&!e.message.includes('replacement'));
    assert.equal(await framed.locator('input[type=password]').inputValue(),'');

    // A top page outside both authored origins is refused as well.
    await replay.page.goto(rogue+'/');
    await replay.page.setContent(`<iframe id=pay src="${origin}/"></iframe>`);
    await replay.execute({switchFrame:'default'});
    await replay.execute({switchFrame:{css:'#pay'}});
    await assert.rejects(replay.execute(secret),/origin/);
  });

  test(name+': record a download and replay it into the private artifact directory',{skip:!options&&skip,timeout:60000},async t=>{
    const port=await serve(t,(req,res)=>{
      if(req.url==='/file') {
        // WebKit on Linux never emits a download for text/plain attachments; real file downloads are binary.
        res.setHeader('content-type','application/octet-stream');
        res.setHeader('content-disposition','attachment; filename="re port.txt"');
        return res.end('receipt-body');
      }
      res.end('<a id=get href="/file">Get</a><button>Nothing</button>');
    });
    const url='http://127.0.0.1:'+port+'/';
    const {dir,launch}=await setup(t,name,options);
    const {page}=await launch();
    const recording=await recordPage(page,url,false,name);
    const done=page.waitForEvent('download',{timeout:45000});
    await Promise.all([done,page.locator('#get').click()]);
    const file=join(dir,'download.yaml');
    await recording.save(file);
    const {plans:[{steps}],project}=readProject(file);
    assert.deepEqual(steps[1],{download:{css:'#get',file:'re_port.txt'}});
    assert.equal(inferVersion('journey-project',project),'1.20.0');

    const artifacts=join(dir,'artifacts');
    const replay=await launch({},artifacts);
    await replay.execute(steps[0]);
    assert.equal(await replay.execute(steps[1]),'receipt-body'.length);
    const [session]=await readdir(artifacts);
    const saved=join(artifacts,session,'re_port.txt');
    assert.equal(await readFile(saved,'utf8'),'receipt-body');
    assert.equal((await stat(saved)).mode&0o077,0);
    assert.deepEqual(await readdir(join(artifacts,session)),['re_port.txt']);
    await assert.rejects(replay.execute(steps[1]),/already exists/);
    for(const bad of ['../escape','a/b','.hidden','',undefined])
      await assert.rejects(replay.execute({download:{css:'#get',file:bad}}),/download file name/);
    await assert.rejects(replay.execute({download:{css:'button',file:'none.txt',timeout:'500ms'}}),/Browser download/);
    const untrusted=await launch();
    await untrusted.execute(steps[0]);
    await assert.rejects(untrusted.execute(steps[1]),/trusted artifact directory/);
  });
}

// feature: stepActions/download
test('download is a 1.20 journey action with either spelling of the step',()=>{
  const project={version:1,scenarios:{demo:{steps:[{action:'download',css:'#a',file:'a.txt'}]}}};
  const short={version:1,scenarios:{demo:{steps:[{download:{css:'#a',file:'a.txt'}}]}}};
  for(const value of [project,short]) {
    assert.equal(inferVersion('journey-project',value),'1.20.0');
    assert.deepEqual(validate('journey-project','1.20.0',value),[]);
    assert.ok(validate('journey-project','1.19.0',value).length);
  }
});

// One negative control per interaction the recorder cannot write as a step.
const page=`<div id=editor contenteditable>text</div>
  <div id=rich contenteditable><b>bold</b></div><p id=selected>Selected words</p>
  <div id=from draggable=true>Drag</div><div id=to ondragover="event.preventDefault()">Drop</div>
  <button id=detached onclick="const i=document.createElement('input');i.type='file';i.click()">Pick</button>
  <canvas id=canvas width=200 height=50></canvas>
  <div id=cancel draggable=true ondragstart="event.dataTransfer.effectAllowed='copy'">Cancel</div>
  <div id=refuse style="height:30px" ondragover="event.preventDefault();event.dataTransfer.dropEffect='move'">Refuses</div>`;
async function drag(p,selector,dx=80) {
  const box=await p.locator(selector).boundingBox();
  await p.mouse.move(box.x+3,box.y+box.height/2);
  await p.mouse.down();
  await p.mouse.move(box.x+3+dx,box.y+box.height/2,{steps:5});
  await p.mouse.up();
}
const refusals=[
  [/editable content/,p=>p.locator('#rich').pressSequentially('x')],
  // Text from the page is dropped, so there is no element to drag on replay.
  [/not dropped/,async p=>{await p.locator('#selected').selectText();await p.locator('#selected').dragTo(p.locator('#to'));}],
  [/not dropped/,p=>p.locator('#cancel').dragTo(p.locator('#refuse'))]
];

test('chrome: interactions the recorder cannot write as steps prevent saving',{skip:!chrome&&'Set MINIPERF_TEST_CHROME to a Chrome executable',timeout:120000},async t=>{
  const port=await serve(t,(req,res)=>{if(req.url!=='/slow') res.end(req.url==='/'?page:'ok');});
  const {dir,launch}=await setup(t,'chrome',{executablePath:chrome});
  for(const [index,[message,act]] of refusals.entries()) {
    const session=await launch();
    const recording=await recordPage(session.page,'http://127.0.0.1:'+port+'/');
    await act(session.page);
    // A person saves later than this. A new tab needs a moment to start navigating.
    await session.page.waitForTimeout(500);
    const file=join(dir,index+'.yaml');
    await assert.rejects(recording.save(file),message,'case '+index);
    await assert.rejects(stat(file),{code:'ENOENT'});
    await session.close();
  }
  const session=await launch();
  const recording=await recordPage(session.page,'http://127.0.0.1:'+port+'/');
  await session.page.evaluate(()=>document.body.insertAdjacentHTML('beforeend','<button id=alert onclick="alert(1)">Alert</button><input id=word value=word>'));
  await session.page.locator('#alert').click();
  await session.page.locator('#word').dblclick();
  assert.equal((await recording.save(join(dir,'ok.yaml'))).steps,2);
});

test('chrome: a refusal is printed when it happens, once',{skip:!chrome&&'Set MINIPERF_TEST_CHROME to a Chrome executable',timeout:60000},async t=>{
  const port=await serve(t,(req,res)=>res.end('<div id=many contenteditable><b>text</b></div>'));
  const {launch}=await setup(t,'chrome',{executablePath:chrome});
  const session=await launch();
  const printed=t.mock.method(console,'error',()=>{});
  await recordPage(session.page,'http://127.0.0.1:'+port+'/');
  await session.page.locator('#many').pressSequentially('ab');
  await session.page.waitForTimeout(500);
  assert.equal(printed.mock.callCount(),1);
  assert.match(printed.mock.calls[0].arguments[0],/will not be saved.*editable content/);
});

const clicky=`<p id=text>Some words to select in a paragraph of text.</p><input id=field value="words in a field">
  <button id=next onclick="this.dataset.n=1+Number(this.dataset.n||0)">Next</button>
  <div id=row ondblclick="this.textContent='Editing'">Rename me</div>
  <label id=agree><input type=checkbox id=box> Agree</label><label id=bare ondblclick="this.textContent='Edited'">Title</label>`;

test('chrome: dragging a scrollbar is not a refused drag',{skip:!chrome&&'Set MINIPERF_TEST_CHROME to a Chrome executable',timeout:60000},async t=>{
  const port=await serve(t,(req,res)=>res.end('<div id=scroller style="width:100px;height:60px;overflow:scroll"><div style="height:300px;width:300px"></div></div>'));
  const {dir}=await setup(t,'chrome',{});
  // Headless Chrome hides scrollbars unless told otherwise. The recorder itself runs headed.
  const browser=await chromium.launch({executablePath:chrome,ignoreDefaultArgs:['--hide-scrollbars']});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  const recording=await recordPage(page,'http://127.0.0.1:'+port+'/');
  const box=await page.locator('#scroller').boundingBox();
  assert.ok(await page.locator('#scroller').evaluate(node=>node.clientWidth<node.offsetWidth),'no scrollbar to drag');
  await page.mouse.move(box.x+box.width-5,box.y+10);
  await page.mouse.down();
  await page.mouse.move(box.x+box.width-5,box.y+40,{steps:5});
  await page.mouse.up();
  assert.equal((await recording.save(join(dir,'ok.yaml'))).steps,1);
});

// One control per gesture that looks like a refused one and must still save.
for(const [name,act,expected] of [
  ['selecting page text by dragging',async p=>{
    await drag(p,'#text',120);
    assert.ok(await p.evaluate(()=>getSelection().toString()));
  },['click']],
  ['selecting field text by dragging',p=>drag(p,'#field',60),[]],
  ['a click with a small slip',p=>drag(p,'#next',3),['click']],
  ['double clicking page text',p=>p.locator('#text').dblclick(),['doubleClick']],
  ['double clicking field text',p=>p.locator('#field').dblclick(),[]],
  ['two quick clicks on a button',p=>p.locator('#next').dblclick(),['doubleClick']],
  ['four quick clicks on a button',p=>p.locator('#next').click({clickCount:4}),['doubleClick','click','click']],
  ['double clicking a row with a handler',p=>p.locator('#row').dblclick(),['doubleClick']],
  ['double clicking a checkbox label',p=>p.locator('#agree').dblclick({position:{x:40,y:8}}),['click','click']],
  ['double clicking a label without a control',p=>p.locator('#bare').dblclick(),['doubleClick']]
]) {
  test('chrome: '+name+' is saved and replays',{skip:!chrome&&'Set MINIPERF_TEST_CHROME to a Chrome executable',timeout:60000},async t=>{
    const port=await serve(t,(req,res)=>res.end(clicky));
    const {dir,launch}=await setup(t,'chrome',{executablePath:chrome});
    const session=await launch();
    const recording=await recordPage(session.page,'http://127.0.0.1:'+port+'/');
    await act(session.page);
    const state=p=>p.evaluate(()=>[document.querySelector('#next').dataset.n,document.querySelector('#row').textContent,
      document.querySelector('#box').checked,document.querySelector('#bare').textContent]);
    const recorded=await state(session.page);
    const file=join(dir,'ok.yaml');
    await recording.save(file);
    const {plans:[{steps}]}=readProject(file);
    assert.deepEqual(steps.slice(1).map(step=>Object.keys(step)[0]),expected);
    const replay=await launch();
    for(const step of steps) await replay.execute(interpolate(step,{}));
    assert.deepEqual(await state(replay.page),recorded);
  });
}

const gestures=`<button id=menu oncontextmenu="event.preventDefault();this.textContent='Opened'">Menu</button>
  <input type=range id=level min=0 max=10 value=2><div id=note contenteditable>old</div>
  <div id=from draggable=true ondragstart="event.dataTransfer.setData('text/plain','card')">Card</div>
  <div id=to style="height:40px" ondragover="event.preventDefault()" ondrop="event.preventDefault();this.textContent=event.dataTransfer.getData('text/plain')">Drop</div>`;
for(const [name,options,skip] of browsers) {
  test(name+': right click, slider, editable text and drag and drop are recorded and replay',{skip:!options&&skip,timeout:100000},async t=>{
    const port=await serve(t,(req,res)=>res.end(gestures));
    const {dir,launch}=await setup(t,name,{...options,timeout:'60s'});
    const session=await launch();
    const recording=await recordPage(session.page,'http://127.0.0.1:'+port+'/',false,name);
    const p=session.page;
    await p.locator('#menu').click({button:'right'});
    await p.locator('#level').press('ArrowRight');
    await p.locator('#level').press('ArrowRight');
    await p.locator('#note').press('End');
    await p.locator('#note').pressSequentially(' new ${secret.IGNORE}');
    await p.locator('#from').dragTo(p.locator('#to'));
    const state=page=>page.evaluate(()=>['#menu','#level','#note','#to'].map(id=>{
      const node=document.querySelector(id);return node.localName==='input'?node.value:node.textContent;}));
    const recorded=await state(p);
    assert.deepEqual(recorded,['Opened','4','old new ${secret.IGNORE}','card']);
    const file=join(dir,'gestures.yaml');
    await recording.save(file);
    const {plans:[{steps}]}=readProject(file);
    assert.deepEqual(steps.slice(1).map(step=>Object.keys(step)[0]),['contextClick','type','editContent','drag']);
    const replay=await launch();
    for(const step of steps) await replay.execute(interpolate(step,{}));
    assert.deepEqual(await state(replay.page),recorded);
  });
}

test('chrome: --private keeps editable text out of the recording',{skip:!chrome&&'Set MINIPERF_TEST_CHROME to a Chrome executable',timeout:60000},async t=>{
  const port=await serve(t,(req,res)=>res.end('<div id=note contenteditable></div>'));
  const {dir,launch}=await setup(t,'chrome',{executablePath:chrome});
  const session=await launch();
  const recording=await recordPage(session.page,'http://127.0.0.1:'+port+'/',true);
  await session.page.locator('#note').pressSequentially('private words');
  const file=join(dir,'private.yaml');
  assert.deepEqual((await recording.save(file)).secrets,['PRIVATE_INPUT_1']);
  assert.doesNotMatch(await readFile(file,'utf8'),/private words/);
});

// feature: stepActions/contextClick stepActions/drag stepActions/editContent

// feature: stepActions/upload stepActions/select stepActions/dialog stepActions/drag
const widgets=`<input type=file id=file multiple><select multiple size=3 id=many><option>A</option><option>B</option><option>C</option></select>
  <button id=confirm onclick="this.textContent='confirm '+confirm('sure?')">Confirm</button>
  <button id=deny onclick="this.textContent='deny '+confirm('really?')">Deny</button>
  <button id=prompt onclick="this.textContent='hello '+prompt('name?')">Prompt</button>
  <div id=list style="user-select:none;cursor:grab;width:200px"><div id=one style="height:30px">one</div><div id=two style="height:30px">two</div></div>
  <canvas id=canvas width=200 height=50 style="border:0"></canvas>
  <div id=slider style="cursor:pointer;width:200px;height:20px;background:#ccc"></div><output id=out></output>
  <script>
    let held;
    list.onpointerdown=e=>{held=e.target;e.preventDefault();};
    addEventListener('pointerup',e=>{const over=document.elementFromPoint(e.clientX,e.clientY);
      if(held&&over!==held&&list.contains(over)&&over!==list)over.after(held);held=null;});
    let from;
    canvas.onpointerdown=e=>from=e.offsetX;
    canvas.onpointerup=e=>out.textContent+='line '+Math.round(from)+'-'+Math.round(e.offsetX)+';';
    slider.onpointerup=e=>slider.dataset.at=Math.round(e.offsetX);
  </script>`;
const answer=dialog=>dialog.message()==='really?' ? dialog.dismiss() : dialog.accept(dialog.type()==='prompt'?'Ada':undefined);
for(const [name,options,skip] of browsers) {
  test(name+': file picks, multiple selects, dialog answers and pointer drags are recorded and replay',{skip:!options&&skip,timeout:100000},async t=>{
    const port=await serve(t,(req,res)=>res.end(widgets));
    const {dir,launch}=await setup(t,name,{...options,timeout:'60s'});
    await writeFile(join(dir,'a.txt'),'a');
    await writeFile(join(dir,'b.txt'),'b');
    const session=await launch();
    const recording=await recordPage(session.page,'http://127.0.0.1:'+port+'/',false,name);
    const p=session.page;
    // Stands in for the person answering in the browser window.
    p.on('dialog',answer);
    await p.locator('#file').setInputFiles([join(dir,'a.txt'),join(dir,'b.txt')]);
    // WebKit reports listbox options as invisible, so click their rows in the list.
    const {height}=await p.locator('#many').boundingBox();
    await p.locator('#many').click({position:{x:10,y:height/6}});
    await p.locator('#many').click({position:{x:10,y:height*5/6},modifiers:['ControlOrMeta']});
    await p.locator('#confirm').click();
    await p.locator('#deny').click();
    await p.locator('#prompt').click();
    for(const [from,to,x] of [['#one','#two',10],['#canvas','#canvas',150],['#slider','#slider',120]]) {
      const a=await p.locator(from).boundingBox(), b=await p.locator(to).boundingBox();
      await p.mouse.move(a.x+10,a.y+a.height/2);
      await p.mouse.down();
      await p.mouse.move(b.x+x,b.y+b.height/2,{steps:8});
      await p.mouse.up();
    }
    const state=page=>page.evaluate(()=>({files:Array.from(document.querySelector('#file').files,f=>f.name),
      many:Array.from(document.querySelector('#many').selectedOptions,o=>o.value),
      buttons:['#confirm','#deny','#prompt'].map(id=>document.querySelector(id).textContent),
      list:Array.from(document.querySelector('#list').children,n=>n.id),line:document.querySelector('#out').textContent,
      slider:document.querySelector('#slider').dataset.at}));
    const recorded=await state(p);
    assert.deepEqual(recorded,{files:['a.txt','b.txt'],many:['A','C'],
      buttons:['confirm true','deny false','hello Ada'],list:['two','one'],line:'line 10-150;',slider:'120'});
    const file=join(dir,'widgets.yaml');
    const {secrets}=await recording.save(file);
    assert.deepEqual(secrets,['UPLOAD_FILE_1','UPLOAD_FILE_2']);
    const {plans:[{steps}]}=readProject(file);
    assert.deepEqual(steps.slice(1).map(step=>Object.keys(step)[0]),
      ['upload','select','dialog','click','dialog','click','dialog','click','drag','drag','drag']);
    assert.equal(inferVersion('journey-project',{version:1,scenarios:{recorded:{steps}}}),'1.21.1');
    const replay=await launch();
    const paths={UPLOAD_FILE_1:join(dir,'a.txt'),UPLOAD_FILE_2:join(dir,'b.txt')};
    for(const step of steps) await replay.execute(interpolate(step,{secret:paths}));
    assert.deepEqual(await state(replay.page),recorded);
  });

  test(name+': new tabs, popups that close themselves and closed tabs are recorded and replay',{skip:!options&&skip,timeout:100000},async t=>{
    const hits=[];
    const port=await serve(t,(req,res)=>{
      if(req.url.startsWith('/done')) hits.push(req.url);
      if(req.url==='/next') return res.end(`<button id=go onclick="fetch('/done-tab').then(()=>this.textContent='sent')">Go</button>`);
      if(req.url==='/pop') return res.end(`<button id=ok onclick="fetch('/done-pop',{keepalive:true});window.close()">OK</button>`);
      res.end(`<a id=tab href=/next target=_blank>Tab</a><button id=popup onclick="window.open('/pop')">Pop</button><input id=name>`);
    });
    const {dir,launch}=await setup(t,name,{...options,timeout:'60s'});
    const session=await launch();
    const recording=await recordPage(session.page,'http://127.0.0.1:'+port+'/',false,name);
    const p=session.page;
    const opened=async act=>{
      const [tab]=await Promise.all([p.context().waitForEvent('page'),act()]);
      await tab.waitForLoadState();
      return tab;
    };
    const popup=await opened(()=>p.locator('#popup').click());
    const gone=popup.waitForEvent('close');
    // Firefox fails a click that closes its own window.
    await popup.locator('#ok').click().catch(error=>{if(!popup.isClosed()) throw error;});
    await gone;
    await p.locator('#name').fill('back');
    const tab=await opened(()=>p.locator('#tab').click());
    await tab.locator('#go').click();
    await tab.locator('#go',{hasText:'sent'}).waitFor();
    await tab.close();
    await p.locator('#name').fill('after');
    await p.waitForTimeout(300);
    const file=join(dir,'tabs.yaml');
    await recording.save(file);
    const {plans:[{steps}]}=readProject(file);
    const text=await readFile(file,'utf8');
    assert.deepEqual(steps.slice(1).map(step=>Object.keys(step)[0]),
      ['click','switchWindow','click','switchWindow','type','click','switchWindow','click','closeWindow','type'],text);
    hits.length=0;
    const replay=await launch();
    for(const step of steps) await replay.execute(interpolate(step,{}));
    assert.deepEqual(hits.sort(),['/done-pop','/done-tab'],text);
    assert.equal(await replay.page.locator('#name').inputValue(),'after');
    assert.equal(replay.page.context().pages().length,1);
  });
}

// feature: stepActions/upload stepActions/drag stepActions/editContent stepActions/press
const late=`<div id=note contenteditable style="line-height:20px">old</div>
  <div id=chat contenteditable></div><output id=sent></output>
  <button id=pick>Pick</button><output id=picked></output>
  <canvas id=canvas width=200 height=60 style="border:0;display:block"></canvas><output id=ink></output>
  <div id=cards><div id=a draggable=true style="height:30px">a</div><div id=b draggable=true style="height:30px">b</div><div id=c draggable=true style="height:30px">c</div></div>
  <ul id=rows style="user-select:none;cursor:grab;width:200px;padding:0;list-style:none">
    <li id=r1 style="height:30px">one</li><li id=r2 style="height:30px">two</li><li id=r3 style="height:30px">three</li></ul>
  <button id=open onclick="box.showModal()">Open</button><dialog id=box><button>inside</button></dialog>
  <textarea id=area></textarea><div id=combo contenteditable style="min-height:20px"></div><input id=line><output id=taken></output>
  <script>
    const take=(node,match,label)=>node.addEventListener('keydown',e=>{if(!match(e)) return;e.preventDefault();taken.textContent+=label()+';';});
    take(area,e=>e.key==='Enter'&&!e.shiftKey,()=>{const text=area.value.replace('\\n','+');area.value='';return text;});
    take(combo,e=>e.key==='Enter'&&e.ctrlKey,()=>'combo '+combo.textContent);
    take(line,e=>e.key==='Enter'&&e.ctrlKey,()=>'line');
    take(line,e=>e.key==='ArrowDown',()=>'down');
    take(document,e=>e.key==='k'&&e.ctrlKey,()=>'find');
    take(document,e=>e.key==='Escape'&&!box.open,()=>'escape');
    chat.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();sent.textContent+=chat.textContent+';';chat.textContent='';}};
    pick.onclick=()=>{const i=document.createElement('input');i.type='file';i.multiple=true;
      i.onchange=()=>picked.textContent=[...i.files].map(f=>f.name+':'+f.size).join();i.click();};
    const trace=[];let drawing=false;
    canvas.onpointerdown=e=>{drawing=true;trace.length=0;};
    canvas.onpointermove=e=>{if(drawing) trace.push(Math.round(e.offsetX)+','+Math.round(e.offsetY));};
    canvas.onpointerup=()=>{drawing=false;ink.textContent=trace.join(' ');};
    let card;
    cards.ondragstart=e=>{card=e.target;e.dataTransfer.setData('text/plain',card.id);};
    // Reorders while dragging and never accepts a drop.
    cards.ondragover=e=>{const to=e.target.closest('[draggable]');if(to&&to!==card) to.after(card);};
    let row;
    rows.onpointerdown=e=>{row=e.target.closest('li');e.preventDefault();};
    addEventListener('pointermove',e=>{if(!row) return;const to=document.elementFromPoint(e.clientX,e.clientY)?.closest('#rows li');
      if(to&&to!==row) rows.insertBefore(row,row.compareDocumentPosition(to)&Node.DOCUMENT_POSITION_FOLLOWING?to.nextSibling:to);});
    addEventListener('pointerup',()=>row=null);
  </script>`;
const lateState=page=>page.evaluate(()=>({
  // Markup differs between typing and replay, so compare the words and the rendered line count.
  note:document.querySelector('#note').innerText.split(/\n+/).filter(Boolean).join(),lines:document.querySelector('#note').offsetHeight/20,sent:document.querySelector('#sent').textContent,
  taken:document.querySelector('#taken').textContent,open:document.querySelector('#box').open,picked:document.querySelector('#picked').textContent,ink:document.querySelector('#ink').textContent,
  cards:[...document.querySelectorAll('#cards > div')].map(n=>n.id).join(),
  rows:[...document.querySelectorAll('#rows li')].map(n=>n.id).join()}));
async function center(p,selector) {
  const box=await p.locator(selector).boundingBox();
  return [box.x+box.width/2,box.y+box.height/2,box];
}
for(const [name,options,skip] of browsers) {
  for(const [what,act,actions,check] of [
    ['multi-line editable text and an Enter the page takes',async p=>{
      await p.locator('#note').press('End');
      await p.locator('#note').press('Enter');
      await p.locator('#note').pressSequentially('two');
      await p.locator('#note').press('Enter');
      await p.locator('#note').press('Enter');
      await p.locator('#note').pressSequentially('four');
      await p.locator('#chat').pressSequentially('hi');
      await p.locator('#chat').press('Enter');
    },['editContent','editContent','press'],state=>{assert.equal(state.note,'old,two,four');assert.equal(state.lines,4);assert.equal(state.sent,'hi;');}],
    ['modified Enter and shortcuts the page takes',async p=>{
      await p.locator('#area').pressSequentially('one');
      await p.locator('#area').press('Shift+Enter');
      await p.locator('#area').pressSequentially('two');
      await p.locator('#area').press('Enter');
      await p.locator('#combo').pressSequentially('go');
      await p.locator('#combo').press('Control+Enter');
      await p.locator('#line').press('Control+Enter');
      await p.locator('#line').press('ArrowDown');
      await p.locator('#line').press('ArrowLeft');
      await p.locator('#line').blur();
      await p.keyboard.press('Control+k');
      await p.keyboard.press('Escape');
      await p.locator('#open').click();
      await p.keyboard.press('Escape');
    },['type','press','editContent','press','press','press','press','press','click','press'],
      state=>{assert.equal(state.taken,'one+two;combo go;line;down;find;escape;');assert.equal(state.open,false);}],
    ['keys the page takes, ahead of later input when timers run late',async p=>{
      await p.evaluate(()=>{const soon=window.setTimeout;window.setTimeout=run=>soon(run,200);});
      await p.locator('#area').pressSequentially('one');
      await p.locator('#area').press('Enter');
      await p.locator('#combo').pressSequentially('go');
      await p.locator('#combo').press('Control+Enter');
      await p.locator('#line').press('ArrowDown');
      await p.locator('#open').click();
    },['type','press','editContent','press','press','click'],
      state=>assert.equal(state.taken,'one;combo go;down;')],
    ['a picker on an input that is not on the page',async(p,dir)=>{
      await writeFile(join(dir,'pick.txt'),'four');
      const [chooser]=await Promise.all([p.waitForEvent('filechooser'),p.locator('#pick').click()]);
      await chooser.setFiles(join(dir,'pick.txt'));
    },['upload'],state=>assert.equal(state.picked,'pick.txt:4')],
    ['a curved stroke on a canvas',async p=>{
      const [,,box]=await center(p,'#canvas');
      await p.mouse.move(box.x+10,box.y+50);await p.mouse.down();
      await p.mouse.move(box.x+60,box.y+5,{steps:4});await p.mouse.move(box.x+120,box.y+50,{steps:4});await p.mouse.up();
    },['drag'],state=>{assert.match(state.ink,/60,5/);assert.match(state.ink,/120,50$/);}],
    ['a native drag that reorders live and is never dropped',p=>p.locator('#a').dragTo(p.locator('#c')),
      ['drag'],state=>assert.equal(state.cards,'b,c,a')],
    ['a pointer list that reorders while dragging',async p=>{
      const [x,y]=await center(p,'#r1'),[,to]=await center(p,'#r3');
      await p.mouse.move(x,y);await p.mouse.down();await p.mouse.move(x,to,{steps:10});await p.mouse.up();
    },['drag'],state=>assert.equal(state.rows,'r2,r3,r1')]
  ]) {
    test(name+': '+what+' is recorded and replays',{skip:!options&&skip,timeout:100000},async t=>{
      const port=await serve(t,(req,res)=>res.end(late));
      const {dir,launch}=await setup(t,name,{...options,timeout:'30s'});
      const session=await launch();
      const recording=await recordPage(session.page,'http://127.0.0.1:'+port+'/',false,name);
      await act(session.page,dir);
      await session.page.waitForTimeout(300);
      const recorded=await lateState(session.page);
      check(recorded);
      const file=join(dir,'late.yaml');
      const {secrets}=await recording.save(file);
      const {plans:[{steps}]}=readProject(file);
      assert.deepEqual(steps.slice(1).map(step=>Object.keys(step)[0]),actions);
      if(what.includes('picker')||what.includes('stroke'))
        assert.equal(inferVersion('journey-project',{version:1,scenarios:{recorded:{steps}}}),'1.21.2');
      const replay=await launch({},dir);
      const values=Object.fromEntries(secrets.map(key=>[key,join(dir,'pick.txt')]));
      for(const step of steps) await replay.execute(interpolate(step,{secret:values}));
      assert.deepEqual(await lateState(replay.page),recorded);
    });
  }
}
