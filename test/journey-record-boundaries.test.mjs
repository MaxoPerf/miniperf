import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdtemp,readFile,readdir,rm,stat} from 'node:fs/promises';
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
const page=`<input type=file id=file><input type=range id=range>
  <select multiple id=many><option>A</option><option>C</option></select><div id=editor contenteditable>text</div>
  <div id=rich contenteditable><b>bold</b></div><p id=selected>Selected words</p>
  <button id=menu>Menu</button><div id=from draggable=true>Drag</div><div id=to ondragover="event.preventDefault()">Drop</div>
  <button id=confirm onclick="confirm('sure?')">Confirm</button><button id=prompt onclick="prompt('name?')">Prompt</button>
  <a id=tab href=/next target=_blank>Tab</a><a id=slow href=/slow target=_blank>Slow</a>
  <button id=popup onclick="window.open('/next')">Window</button>
  <button id=detached onclick="const i=document.createElement('input');i.type='file';i.click()">Pick</button>
  <div id=card style="user-select:none;cursor:grab">Card</div>
  <div id=sortable onpointerdown="event.preventDefault()">Sortable</div>
  <div id=captured onpointerdown="this.setPointerCapture(event.pointerId)">Captured words here</div>
  <canvas id=canvas width=200 height=50></canvas>
  <div id=slider role=slider style="cursor:pointer;width:200px;height:20px;background:#ccc"></div>
  <div id=reorder draggable=true>Reorder</div>`;
async function drag(p,selector,dx=80) {
  const box=await p.locator(selector).boundingBox();
  await p.mouse.move(box.x+3,box.y+box.height/2);
  await p.mouse.down();
  await p.mouse.move(box.x+3+dx,box.y+box.height/2,{steps:5});
  await p.mouse.up();
}
const refusals=[
  [/file picks/,p=>p.locator('#file').setInputFiles(resolve('package.json'))],
  [/file picks/,p=>p.locator('#detached').click()],
  [/multiple selects/,p=>p.locator('#many option').nth(1).click()],
  [/editable content/,p=>p.locator('#editor').press('Enter')],
  [/editable content/,p=>p.locator('#rich').pressSequentially('x')],
  // Text from the page is dropped, so there is no element to drag on replay.
  [/drag and drop/,async p=>{await p.locator('#selected').selectText();await p.locator('#selected').dragTo(p.locator('#to'));}],
  [/drag and drop/,p=>drag(p,'#reorder')],
  [/pointer drags/,p=>drag(p,'#card')],
  [/pointer drags/,p=>drag(p,'#sortable')],
  [/pointer drags/,p=>drag(p,'#captured')],
  [/pointer drags/,p=>drag(p,'#canvas')],
  [/pointer drags/,p=>drag(p,'#slider')],
  [/confirm or prompt/,p=>p.locator('#confirm').click()],
  [/confirm or prompt/,p=>p.locator('#prompt').click()],
  [/new tabs or windows/,p=>p.locator('#tab').click()],
  [/new tabs or windows/,p=>p.locator('#popup').click()],
  [/new tabs or windows/,p=>p.locator('#slow').click()]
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
  const port=await serve(t,(req,res)=>res.end('<select multiple id=many><option>A</option><option>B</option></select>'));
  const {launch}=await setup(t,'chrome',{executablePath:chrome});
  const session=await launch();
  const printed=t.mock.method(console,'error',()=>{});
  await recordPage(session.page,'http://127.0.0.1:'+port+'/');
  await session.page.locator('#many option').nth(0).click();
  await session.page.locator('#many option').nth(1).click();
  await session.page.waitForTimeout(500);
  assert.equal(printed.mock.callCount(),1);
  assert.match(printed.mock.calls[0].arguments[0],/will not be saved.*multiple selects/);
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
