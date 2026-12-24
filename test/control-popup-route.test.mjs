// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { startControlHost } from './fixtures/control-host.mjs';
import { playwrightControlExport } from '../dist/executors/functional/playwright-control-export.js';

// Real Playwright throws from Request.frame() for the first navigation request
// of a popup because that request precedes frame creation. Slow runners hit it.
const FRAME_UNAVAILABLE='Frame for this navigation request is not available, because the request was issued before the frame is created.';
const fakePlaywright=`
import {writeFileSync} from 'node:fs';
const frame={isDetached:()=>false,url:()=>'http://127.0.0.1/',parentFrame:()=>null};
const page={url:()=>'about:blank',mainFrame:()=>frame,goto:async()=>{},opener:async()=>null,isClosed:()=>false,close:async()=>{}};
const listeners=[];let handler;
const context={setDefaultTimeout(){},on:(name,fn)=>{if(name==='page')listeners.push(fn);},
  route:async(_glob,fn)=>{handler=fn;},pages:()=>[page],newCDPSession:async()=>({on(){},send:async()=>{}}),close:async()=>{},
  newPage:async()=>{
    for(const fn of listeners)fn(page);
    const seen={};
    const route={request:()=>({isNavigationRequest:()=>true,frame:()=>{throw new Error(${JSON.stringify(FRAME_UNAVAILABLE)});}}),
      abort:async()=>{seen.aborted=true;},continue:async()=>{seen.continued=true;}};
    try{await handler(route);}catch(error){seen.threw=error.message;}
    writeFileSync(process.env.POPUP_ROUTE_RESULT,JSON.stringify(seen));
    return page;
  }};
export default {chromium:{launch:async()=>({newContext:async()=>context,close:async()=>{}})}};
`;

test('a popup navigation request issued before its frame exists is aborted and fails closed', {timeout:60000}, async t=>{
  const root=await mkdtemp(join(tmpdir(),'mp-popup-route-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const host=await startControlHost([false],{token:'test-token'});
  t.after(()=>host.close());
  const fake=join(root,'fake-playwright.mjs'),result=join(root,'result.json'),program=join(root,'program.mjs');
  await writeFile(fake,fakePlaywright);
  await writeFile(program,playwrightControlExport([{go:'/'},{if:{ai:'Ready?'},then:[{click:'#yes'}]}],{
    origin:'http://127.0.0.1',runtimeModule:pathToFileURL(resolve('dist/journey/runtime.js')).href,
    playwrightModule:pathToFileURL(fake).href,trustTools:true}));
  const child=spawn(process.execPath,[program],{env:{...process.env,POPUP_ROUTE_RESULT:result,MINIPERF_RUNTIME_PROTOCOL:'3',
    MINIPERF_RUNTIME_PORT:new URL(host.origin).port,MINIPERF_RUNTIME_TOKEN:'test-token'},stdio:['ignore','pipe','pipe','pipe']});
  t.after(()=>child.kill('SIGKILL'));
  child.stdout.resume();child.stdio[3].end('[]');
  let error='';child.stderr.on('data',data=>error+=data);
  const exit=await new Promise((done,fail)=>{child.on('error',fail);child.on('close',done);});
  const seen=JSON.parse(await (await import('node:fs/promises')).readFile(result,'utf8'));
  assert.deepEqual(seen,{aborted:true},'the route handler must abort the request, not throw or continue');
  assert.notEqual(exit,0,error);
  assert.match(error,/Error\]?: RUNTIME_AI_TARGET_CHANGED/);
});
