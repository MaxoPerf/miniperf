// tier: integration
import assert from 'node:assert/strict';
import test from 'node:test';
import {createServer} from 'node:http';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {stringify} from 'yaml';
import {runJourney} from '@maxoperf/miniperf';
import {launchBrowser} from '../dist/journey/browser.js';
import {compileLines} from '../dist/compiler/server.js';
import {ownScript} from '../dist/journey/line-steps.js';

const live={skip:!process.env.MINIPERF_TEST_CHROME,timeout:90_000};
const hostile='x") || (window.hacked = 1) || ("';
const lines=[{lineId:'a',text:'Check the URL contains ${SLUG}'}];

async function world(t){
  const server=createServer((request,response)=>{response.setHeader('content-type','text/html');response.end('<title>Shop</title><p class="item">a</p><p class="item">b</p>');}).listen(0,'127.0.0.1');
  await new Promise(done=>server.once('listening',done));
  const control=new AbortController();
  const browser=await launchBrowser('chromium',{},control.signal);
  t.after(async()=>{await browser.close();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  await browser.page.goto(base+'/shoes');
  const out=await compileLines({lines,page:browser.page,runtime:{allowed:false},secrets:[],references:[{kind:'variable',name:'SLUG',value:'shoes'}],flows:[],pages:{},signal:control.signal,onEvent:()=>{},
    provider:{compile:async()=>{throw Error('no provider call expected');}}});
  return {base,steps:out.lines.flatMap(line=>line.steps),out};
}
async function run(t,base,steps,SLUG){
  const dir=await mkdtemp(join(tmpdir(),'line-var-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'project.yaml');
  await writeFile(file,stringify({variables:{SLUG},browser:{name:'chrome',executablePath:process.env.MINIPERF_TEST_CHROME},
    scenarios:{one:{steps:[{go:base+'/shoes'},...steps]}}}));
  return runJourney(file,{signal:AbortSignal.timeout(30000),trustTools:true,directory:join(dir,'results')});
}

// feature: stepActions/assertEval
test('the value of a variable never becomes script text of an address check',live,async t=>{
  const {base,steps,out}=await world(t);
  assert.deepEqual(out.lines.map(line=>line.status),['compiled'],out.lines.map(line=>line.error).join());
  assert.ok(steps.every(step=>ownScript(step)),'the checks of the line are our own scripts');
  assert.ok(!JSON.stringify(steps).includes('${'),'no reference is left in script text');
  const ok=await run(t,base,steps,'shoes');
  assert.equal(ok.completed,1);
  await assert.rejects(run(t,base,steps,hostile),/assertion did not match/,'the hostile value fails the check, it does not pass it');
});
