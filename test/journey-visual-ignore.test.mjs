// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse,stringify} from 'yaml';
import {compileJourney,freezeJourney,previewJourneyFreeze} from '@maxoperf/miniperf';
import {inferVersion} from '../dist/schemas/index.js';

async function fixture(t,ignore) {
  const root=await mkdtemp(join(tmpdir(),'vignore-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'shop.yaml');
  const tag=ignore?{visualIgnore:ignore}:{};
  await writeFile(file,stringify({version:1,execution:[{executor:'http',scenario:'shop',iterations:1}],scenarios:{shop:{steps:[
    {ai:{instruction:'Open the cart',allow:{origins:['http://127.0.0.1:9'],methods:['GET']},action:['request']},...tag},
    {request:{url:'http://127.0.0.1:9/done'},...tag}]}}}));
  return {root,file};
}

test('visualIgnore needs journey-project 1.30.0 and passes through compile and freeze unread',async t=>{
  const f=await fixture(t,['.clock','#ad']);
  assert.equal(inferVersion('journey-project',parse(await readFile(f.file,'utf8'))),'1.30.0');
  await compileJourney(f.file,{signal:t.signal,correlation:{off:true},
    provider:{async compile(){return [{request:{method:'GET',url:'http://127.0.0.1:9/cart'}}];}}});
  const preview=await previewJourneyFreeze(f.file);
  const output=join(f.root,'frozen');
  await freezeJourney(f.file,output,preview.revision);
  const steps=parse(await readFile(join(output,'shop.yaml'),'utf8')).scenarios.shop.steps;
  assert.deepEqual(steps.at(-1).visualIgnore,['.clock','#ad']);
});

test('a project without visualIgnore keeps its earlier schema version',async t=>{
  const f=await fixture(t);
  assert.notEqual(inferVersion('journey-project',parse(await readFile(f.file,'utf8'))),'1.30.0');
});

import {createServer} from 'node:http';
import {journeyCommand} from '../dist/journey/cli.js';
import {captureStepScreenshot} from '../dist/journey/baseline-diff.js';
const executablePath=process.env.MINIPERF_TEST_CHROME;
const native={skip:!executablePath && 'Set MINIPERF_TEST_CHROME to a Chrome executable',timeout:90000};

test('run --deterministic --baseline masks a visualIgnore region and still reports other drift',native,async t=>{
  let clock='10:00',tail='same';
  const server=createServer((req,res)=>{
    if(req.url==='/favicon.ico')return res.writeHead(204).end();
    res.writeHead(200,{'content-type':'text/html'}).end('<body style="margin:0"><div id="t" style="height:40px">'+clock+'</div><div style="height:40px">'+tail+'</div></body>');
  }).listen(0,'127.0.0.1');
  await new Promise(r=>server.once('listening',r));
  const root=await mkdtemp(join(tmpdir(),'vignore-run-'));
  t.after(async()=>{server.closeAllConnections();server.close();await rm(root,{recursive:true,force:true});});
  const file=join(root,'page.json');
  await writeFile(file,JSON.stringify({browser:{name:'chrome',executablePath},execution:[{scenario:'page',executor:'journey'}],
    scenarios:{page:{steps:[{go:'http://127.0.0.1:'+server.address().port+'/',visualIgnore:['#t']}]}}}));
  const run=(...flags)=>journeyCommand('run',['--deterministic','--frozen','--trust-tools',...flags,file]);
  assert.equal(await run('--baseline','main'),0);
  clock='11:11';
  assert.equal(await run('--baseline','main'),0);
  tail='changed';
  assert.equal(await run('--baseline','main'),3);
});

test('a baseline screenshot is taken again once after a failed Chrome capture, and only then',async()=>{
  const png=Buffer.from('png');
  const chrome=new Error('page.screenshot: Protocol error (Page.captureScreenshot): Unable to capture screenshot');
  const page=(...replies)=>({shots:0,screenshot(){const r=replies[this.shots++];return r instanceof Error?Promise.reject(r):Promise.resolve(r);}});
  const recovers=page(chrome,png);
  assert.equal(await captureStepScreenshot(recovers,[],5000),png);
  assert.equal(recovers.shots,2);
  const broken=page(chrome,chrome,png);
  await assert.rejects(captureStepScreenshot(broken,[],5000),/Unable to capture/);
  assert.equal(broken.shots,2);
  const other=page(new Error('Target closed'),png);
  await assert.rejects(captureStepScreenshot(other,[],5000),/Target closed/);
  assert.equal(other.shots,1);
});
