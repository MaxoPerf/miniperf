import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,stat,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {launchBrowser} from '../dist/journey/browser.js';
import {readProject} from '../dist/journey/project.js';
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
