// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {parse,stringify} from 'yaml';
import {minimumVersion} from '../dist/schemas/index.js';
import {compileJourney,freezeJourney,previewJourneyFreeze,runJourney} from '@maxoperf/miniperf';

const executablePath=process.env.MINIPERF_TEST_CHROME;
const opts={skip:!executablePath&&'Set MINIPERF_TEST_CHROME to a Chrome executable',timeout:120000};
const page='<body><button id=buy onclick="document.body.insertAdjacentHTML(\'beforeend\',\'<p id=confirmation>Order placed</p>\')">Buy</button></body>';

async function setup(t){
  const root=await mkdtemp(join(process.cwd(),'.freeze-mode-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const server=createServer((_,res)=>res.writeHead(200,{'content-type':'text/html'}).end(page));
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>{server.closeAllConnections();server.close();});
  const file=join(root,'shop.yaml');
  await writeFile(file,stringify({version:1,browser:{executablePath,timeout:'4s'},scenarios:{shop:{steps:[
    {go:'http://127.0.0.1:'+server.address().port},{ai:'Click checkout'},{assert:{css:'#confirmation',text:'Order placed'}}]}}}));
  const signal=t.signal;
  await compileJourney(file,{signal,compileProvider:{compile:async()=>[{click:{locators:[{by:'css',value:'#buy'}]}}]}});
  return {root,file,signal};
}
// A recording provider that would click the real button if it were ever asked.
function recorder(){
  const calls=[];
  return {calls,provider:{supportsVision:true,async decide(instruction,evidence){
    calls.push(instruction);
    return {schemaVersion:2,observationId:evidence.observationId,kind:'action',op:'click',targetRef:evidence.elements.find(e=>e.name==='Buy')?.ref};
  }}};
}
async function breakPin(path){
  await writeFile(path,(await readFile(path,'utf8')).replaceAll('#buy','#gone'));
}
const replay=async(file,signal,runtimeProvider)=>runJourney(file,{signal,trustTools:true,directory:join(file,'..','out'),runtimeProvider})
  .then(()=>({ok:true}),error=>({ok:false,error}));

test('a project written by project freeze never calls an AI provider on a local replay, with or without --frozen',opts,async t=>{
  const {root,file,signal}=await setup(t);
  const preview=await previewJourneyFreeze(file);
  const out=join(root,'frozen');
  const frozen=await freezeJourney(file,out,preview.revision);
  const copy=join(out,frozen.entry);
  assert.match(await readFile(copy,'utf8'),/mode: frozen/);
  await breakPin(copy);
  const {calls,provider}=recorder();
  const r=await replay(copy,signal,provider);
  assert.equal(r.ok,false);
  assert.match(String(r.error),/\(frozen\)/);
  assert.equal(calls.length,0);
});

test('an unfrozen project with the same broken pin still heals through the provider',opts,async t=>{
  const {file,signal}=await setup(t);
  const doc=parse(await readFile(file,'utf8'));
  doc.scenarios.shop.steps[1]={ai:{instruction:'Click checkout',action:'act',compiled:[{click:{locators:[{by:'css',value:'#gone'}]}}]}};
  await writeFile(file,stringify(doc));
  const {calls,provider}=recorder();
  const r=await replay(file,signal,provider);
  assert.ok(r.ok,String(r.error));
  assert.equal(calls.length,1);
});

test('a frozen copy needs journey schema 1.25.0 (mode frozen) while its source does not',opts,async t=>{
  const {file}=await setup(t);
  const out=join(file,'..','frozen');
  const frozen=await freezeJourney(file,out,(await previewJourneyFreeze(file)).revision);
  const doc=parse(await readFile(join(out,frozen.entry),'utf8'));
  assert.equal(doc.scenarios.shop.steps[1].ai.mode,'frozen');
  assert.equal(minimumVersion('journey-project',doc),'1.25.0');
  assert.notEqual(minimumVersion('journey-project',parse(await readFile(file,'utf8'))),'1.25.0');
});
