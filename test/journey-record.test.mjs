// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtemp,readFile,rm,stat,writeFile} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {launchBrowser} from '../dist/journey/browser.js';
import {inferVersion,validate} from '../dist/schemas/index.js';
import {parse} from 'yaml';
import {parseProject,readProject} from '../dist/journey/project.js';
import {interpolate} from '../dist/journey/variables.js';
import {recordCommand,recordPage} from '../dist/journey/record.js';

test('record rejects dangerous addresses and existing files before launching',async t=>{
  const dir=await mkdtemp(join(process.cwd(),'.record-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const output=join(dir,'record.yaml');
  for(const url of ['file:///tmp/no','https://user:password@example.org','https://example.org/?access_token=secret']) {
    await assert.rejects(recordCommand([url,'--output',output]),e=>/URL/.test(e.message)&&!e.message.includes('password')&&!e.message.includes('=secret'));
  }
  await writeFile(output,'keep');
  await assert.rejects(recordCommand(['https://example.org','--output',output]),/already exists/);
  assert.equal(await readFile(output,'utf8'),'keep');
});

const executablePath=process.env.MINIPERF_TEST_CHROME;
test('record actual Chrome actions and replay native YAML with secret values supplied separately',{
  skip:!executablePath && 'Set MINIPERF_TEST_CHROME to a Chrome executable',timeout:30000
},async t=>{
  const dir=await mkdtemp(join(process.cwd(),'.record-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const server=createServer((req,res)=>{
    res.setHeader('content-type','text/html');
    res.end(`<input data-testid="search"><input type=password id=pass><input name="access_token">
      <button onclick="this.textContent='Submitted'">Submit</button>`);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const url='http://127.0.0.1:'+server.address().port+'/';
  const output=join(dir,'journey.yaml');
  const controller=new AbortController();
  const session=await launchBrowser('chrome',{executablePath},controller.signal);
  t.after(()=>session.close());
  const {page}=session;
  const recording=await recordPage(page,url);
  await page.getByTestId('search').pressSequentially('a ${secret.IGNORE}');
  await page.locator('#pass').fill('secret-password');
  await page.locator('[name=access_token]').fill('secret-token');
  await page.getByRole('button').click();
  const {secrets}=await recording.save(output);
  assert.equal(secrets.length,2);
  assert.equal((await stat(output)).mode & 0o077,0);
  assert.doesNotMatch(await readFile(output,'utf8'),/secret-password|secret-token/);
  await assert.rejects(recording.save(output),/already exists/);
  const {plans:[{steps}]}=readProject(output);
  assert.equal(steps.length,5);
  assert.deepEqual(steps[0],{go:url});
  assert.equal(steps[1].type.testId,'search');
  for(const step of steps) await session.execute(interpolate(step,{secret:{[secrets[0]]:'new-pass',[secrets[1]]:'new-token'}}));
  assert.equal(await page.getByTestId('search').inputValue(),'a ${secret.IGNORE}');
  assert.equal(await page.locator('#pass').inputValue(),'new-pass');
  assert.equal(await page.locator('[name=access_token]').inputValue(),'new-token');
  assert.equal(await page.getByRole('button').innerText(),'Submitted');

  const second=await page.context().newPage();
  const privateCapture=await recordPage(second,url,true,'chromium');
  await second.getByTestId('search').fill('anonymous private query');
  const privateFile=join(dir,'private.yaml');
  await privateCapture.save(privateFile);
  assert.doesNotMatch(await readFile(privateFile,'utf8'),/anonymous private query/);
  const privateProject=readProject(privateFile);
  assert.deepEqual(privateProject.plans[0].browsers,['chromium']);
  assert.equal(privateProject.plans[0].steps[1].type.value,'${secret.PRIVATE_INPUT_1}');
});

// feature: cliFlags/browser cliFlags/executable cliFlags/private
test('record --browser and --executable choose the browser and --private keeps typed values out of the file',{
  skip:(!executablePath||process.platform==='win32')&&'Set MINIPERF_TEST_CHROME on Linux or macOS',timeout:60000
},async t=>{
  const dir=await mkdtemp(join(process.cwd(),'.record-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const site=createServer((req,res)=>res.writeHead(200,{'content-type':'text/html'}).end('<input data-testid=search>'));
  const spare=createServer();
  for(const server of [site,spare]){server.listen(0,'127.0.0.1');await once(server,'listening');}
  t.after(()=>{site.closeAllConnections();site.close();});
  const port=spare.address().port;
  spare.close();
  // The wrapper proves --executable was launched, needs no display and opens a port to drive the page.
  const wrapper=join(dir,'browser.sh');
  await writeFile(wrapper,'#!/bin/sh\nexec "'+executablePath+'" "$@" --headless=new --remote-debugging-port='+port+'\n',{mode:0o700});
  const output=join(dir,'record.yaml');
  const child=spawn(process.execPath,[resolve('dist/cli.js'),'record','http://127.0.0.1:'+site.address().port,
    '--output',output,'--browser','chromium','--executable',wrapper,'--private']);
  t.after(()=>child.kill('SIGKILL'));
  let stderr='';
  child.stderr.on('data',data=>stderr+=data);
  const exited=once(child,'exit');
  while(!stderr.includes('Recording.')){
    assert.equal(child.exitCode,null,stderr);
    await delay(100);
  }
  const driver=await chromium.connectOverCDP('http://127.0.0.1:'+port);
  await driver.contexts()[0].pages()[0].getByTestId('search').fill('anonymous private query');
  await driver.contexts()[0].pages()[0].getByTestId('search').blur();
  await delay(500);
  child.kill('SIGINT');
  assert.equal((await exited)[0],0,stderr);
  const yaml=await readFile(output,'utf8');
  assert.match(yaml,/browser: chromium/);
  assert.match(yaml,/PRIVATE_INPUT_1/);
  assert.doesNotMatch(yaml,/anonymous private query/);
});

test('frame origin is a 1.18 browser option with one spelling per mapping',()=>{
  const yaml=field=>`browser: {${field}}
scenarios:
  demo:
    steps:
      - go: http://127.0.0.1:8080
`;
  const parseBrowser=source=>parseProject(source,'demo.yaml').project.browser;
  const keys=['frameOrigin','frame-origin'];
  for(const key of keys){
    const option=key+': "http://127.0.0.1:8080"';
    const project=parse(yaml(option));
    assert.deepEqual(parseBrowser(yaml(option)),{frameOrigin:'http://127.0.0.1:8080'});
    assert.equal(inferVersion('journey-project',project),'1.18.0');
    assert.deepEqual(validate('journey-project','1.18.0',project),[]);
    assert.ok(validate('journey-project','1.17.0',project).length);
    const both=yaml(option+', '+keys.find(k=>k!==key)+': "http://127.0.0.1:8080"');
    assert.throws(()=>parseBrowser(both),/frameOrigin/);
    assert.ok(validate('journey-project','1.18.0',parse(both)).length);
    for(const bad of ['*','file:///','https://user@example.test','https://example.test/','http://localhost:90000'])
      assert.throws(()=>parseBrowser(yaml(key+': "'+bad+'"')),/frameOrigin/);
  }
});

// Frame events were discarded. Identical fields must stay separate across documents.
test('record nested and sibling frames, replay in order and refuse cross-origin input',{
  skip:!executablePath && 'Set MINIPERF_TEST_CHROME to a Chrome executable',timeout:30000
},async t=>{
  const dir=await mkdtemp(join(process.cwd(),'.record-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const field='<input id=query>';
  const server=createServer((req,res)=>{
    res.setHeader('content-type','text/html');
    if(req.url==='/') return res.end(field+`
      <iframe data-testid="outer-\${secret.IGNORE}" src="/outer"></iframe>
      <iframe id=sibling src="/inner?token=never-record"></iframe>
      <iframe id=isolated sandbox="allow-scripts" src="/inner"></iframe>
      <button onclick="this.textContent='Done'">Finish</button>`);
    if(req.url==='/outer') return res.end(field+'<iframe id=inner src="/inner"></iframe>');
    res.end(field+`<input type=password><select><option>A</option><option>B</option></select>
      <button onclick="this.textContent='Saved'">Save</button>`);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const url='http://127.0.0.1:'+server.address().port+'/';
  const session=await launchBrowser('chrome',{executablePath},new AbortController().signal);
  t.after(()=>session.close());
  const {page}=session;
  const outer=page.frameLocator('[data-testid]');
  const inner=outer.frameLocator('#inner');
  const sibling=page.frameLocator('#sibling');
  const recording=await recordPage(page,url);
  await page.locator('#query').fill('main');
  await outer.locator('#query').fill('outer');
  await inner.locator('#query').pressSequentially('nested');
  await inner.locator('input[type=password]').fill('do-not-save');
  await inner.locator('select').press('ArrowDown');
  await inner.locator('button').click();
  await sibling.locator('#query').fill('other');
  await page.locator('button').click();
  const file=join(dir,'frames.yaml');
  assert.deepEqual((await recording.save(file)).secrets,['PASSWORD_1']);
  assert.doesNotMatch(await readFile(file,'utf8'),/do-not-save|never-record/);
  const {plans:[{steps,scenario}]}=readProject(file);
  assert.deepEqual(scenario.browser,{name:'chrome',frameOrigin:new URL(url).origin});
  assert.equal(steps.filter(step=>step.type).length,5);
  const replay=await launchBrowser(scenario.browser.name,{executablePath,frameOrigin:scenario.browser.frameOrigin},new AbortController().signal);
  t.after(()=>replay.close());
  for(const step of steps) await replay.execute(interpolate(step,{secret:{PASSWORD_1:'replacement'}}));
  const replayOuter=replay.page.frameLocator('[data-testid]');
  const replayInner=replayOuter.frameLocator('#inner');
  const replayField=replay.page.frameLocator('#sibling').locator('#query');
  assert.equal(await replay.page.locator('#query').inputValue(),'main');
  assert.equal(await replayOuter.locator('#query').inputValue(),'outer');
  assert.equal(await replayInner.locator('#query').inputValue(),'nested');
  assert.ok(await replayInner.locator('input[type=password]').evaluate(node=>node.value==='replacement'));
  assert.equal(await replayInner.locator('select').inputValue(),'B');
  assert.equal(await replayInner.locator('button').innerText(),'Saved');
  assert.equal(await replayField.inputValue(),'other');
  assert.equal(await replay.page.locator('button').innerText(),'Done');

  await assert.rejects(replay.execute({switchFrame:{css:'#missing',timeout:'100ms'}}),/Browser switchFrame: timed out/);
  const privatePage=await page.context().newPage();
  const privateRecording=await recordPage(privatePage,url,true);
  await privatePage.frameLocator('#sibling').locator('#query').fill('anonymous private query');
  const privateFile=join(dir,'private.yaml');
  assert.deepEqual((await privateRecording.save(privateFile)).secrets,['PRIVATE_INPUT_1']);
  assert.doesNotMatch(await readFile(privateFile,'utf8'),/anonymous private query/);

  // Navigating an already selected frame used to send private values to the new origin.
  const foreign=createServer((req,res)=>{
    res.setHeader('content-type','text/html');
    res.end(field);
  });
  foreign.listen(0,'127.0.0.1');
  await once(foreign,'listening');
  t.after(()=>foreign.close());
  const foreignURL='http://127.0.0.1:'+foreign.address().port+'/';
  const {steps:[go,enter,input],scenario:privateScenario}=readProject(privateFile).plans[0];
  assert.deepEqual(privateScenario.browser,scenario.browser);
  const guarded=interpolate(input,{secret:{PRIVATE_INPUT_1:'fixture-only'}});
  await replay.execute(go);
  await replay.execute(enter);
  // A page-wide keyboard fill could follow focus into a different control.
  await replayField.evaluate(node=>node.onfocus=()=>parent.document.querySelector('#query').focus());
  await replay.execute(guarded);
  assert.equal(await replay.page.locator('#query').evaluate(node=>node.value.length),0);
  assert.ok(await replayField.evaluate(node=>node.value.length>0));
  const selected=await (await replay.page.locator('#sibling').elementHandle()).contentFrame();
  await selected.goto(foreignURL);
  await assert.rejects(replay.execute(guarded),error=>/origin/.test(error.message)&&!error.message.includes('fixture-only'));
  assert.equal(await replayField.evaluate(node=>node.value.length),0);

  await replay.execute(go);
  await replay.execute({switchFrame:{css:'#isolated'}});
  await assert.rejects(replay.execute(guarded),/origin/);
  assert.equal(await replay.page.frameLocator('#isolated').locator('#query').evaluate(node=>node.value.length),0);

  // Unpinned manual journeys retain their existing cross-origin behavior.
  await session.execute(go);
  await session.execute({switchFrame:{css:'#isolated'}});
  await session.execute({type:{css:'#query',value:'public'}});
  assert.equal(await page.frameLocator('#isolated').locator('#query').inputValue(),'public');

  const other=await page.context().newPage();
  const blocked=await recordPage(other,url);
  await other.frameLocator('#isolated').locator('#query').fill('cross-origin-data');
  const denied=join(dir,'denied.yaml');
  await assert.rejects(blocked.save(denied),e=>/same-origin/.test(e.message)&&!e.message.includes('cross-origin-data'));
  await assert.rejects(stat(denied),{code:'ENOENT'});
});

// Edge adds a page target that belongs to no browser window after a download. Chrome has no such
// target, so this refuses the window lookup Edge refuses, as in journey-browser-catalog.test.mjs.
test('record leaves a page target without a browser window out of tab indexes and saving',{
  skip:!executablePath && 'Set MINIPERF_TEST_CHROME to a Chrome executable',timeout:60000
},async t=>{
  const dir=await mkdtemp(join(process.cwd(),'.record-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const server=createServer((req,res)=>res.writeHead(200,{'content-type':'text/html'}).end(req.url==='/'
    ? '<button onclick="window.open(\'/popup\')">Pop</button><a href=/tab>Tab</a><input id=name>'
    : '<input id=query>'));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const url='http://127.0.0.1:'+server.address().port+'/';
  const {CRSession}=createRequire(import.meta.url)(join(dirname(createRequire(import.meta.url).resolve('playwright-core/package.json')),'lib/server/chromium/crConnection.js'));
  const session=await launchBrowser('chrome',{executablePath},new AbortController().signal);
  t.after(()=>session.close());
  const {page}=session, context=page.context();
  const recording=await recordPage(page,url);
  const cdp=await context.browser().newBrowserCDPSession();
  const {browserContextIds}=await cdp.send('Target.getBrowserContexts');
  const send=CRSession.prototype.send;
  const mock=t.mock.method(CRSession.prototype,'send',function(method,params){
    return method==='Browser.getWindowForTarget' ? Promise.reject(Error('Browser window not found')) : send.call(this,method,params);
  });
  const listed=context.waitForEvent('page');
  await cdp.send('Target.createTarget',{url:'about:blank',browserContextId:browserContextIds.at(-1)});
  const ghost=await listed;
  mock.mock.restore();
  assert.deepEqual([ghost.url(),await ghost.opener(),context.pages().length],['',null,2]);
  const opened=async act=>{
    const [tab]=await Promise.all([context.waitForEvent('page'),act()]);
    await tab.waitForLoadState();
    return tab;
  };
  const popup=await opened(()=>page.getByRole('button').click());
  await popup.locator('#query').fill('popup');
  await popup.close();
  await page.locator('#name').fill('back');
  // A tab the person opens with ctrl+click is still a window.
  const tab=await opened(()=>page.getByRole('link').click({modifiers:['ControlOrMeta']}));
  await tab.locator('#query').fill('tab');
  await page.locator('#name').fill('after');
  await tab.locator('#query').fill('again');
  const file=join(dir,'ghost.yaml');
  await recording.save(file);
  const {plans:[{steps}]}=readProject(file);
  const text=await readFile(file,'utf8');
  assert.deepEqual(steps.flatMap(step=>['openWindow','switchWindow','closeWindow'].filter(key=>key in step).map(key=>[key,step[key]])),
    [['switchWindow',1],['closeWindow',1],['openWindow',url+'tab'],['switchWindow',0],['switchWindow',1]],text);
  const replay=await launchBrowser('chrome',{executablePath},new AbortController().signal);
  t.after(()=>replay.close());
  // The key held for ctrl+click is not recorded, so replaying that click would navigate the first tab.
  for(const step of steps.filter(step=>step.click?.css!=='a')) await replay.execute(interpolate(step,{}));
  assert.equal(await replay.page.locator('#query').inputValue(),'again');
  await replay.execute({switchWindow:0});
  assert.equal(await replay.page.locator('#name').inputValue(),'after');
  assert.equal(replay.page.context().pages().length,2);
});
