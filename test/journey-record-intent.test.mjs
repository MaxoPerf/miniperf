// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse,stringify} from 'yaml';
import {compileJourney,freezeJourney,previewJourneyFreeze,runJourney} from '@maxoperf/miniperf';
import {inferVersion} from '../dist/schemas/index.js';

async function fixture(t,intent) {
  const hits=[];
  const server=createServer((req,res)=>{hits.push(req.url);res.end('{}');}).listen(0,'127.0.0.1');
  await new Promise(r=>server.once('listening',r));
  const root=await mkdtemp(join(tmpdir(),'intent-'));
  t.after(async()=>{server.close();await rm(root,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+server.address().port;
  const file=join(root,'shop.yaml');
  const tag=intent?{intent}:{};
  await writeFile(file,stringify({version:1,execution:[{executor:'http',scenario:'shop',iterations:1}],scenarios:{shop:{steps:[
    {ai:{instruction:'Open the cart',allow:{origins:[base],methods:['GET']},action:['request']},...tag},
    {request:{url:base+'/done'},...tag}]}}}));
  return {root,file,hits,base};
}
const compileOne=(t,f)=>compileJourney(f.file,{signal:t.signal,correlation:{off:true},
  provider:{async compile(){return [{request:{method:'GET',url:f.base+'/cart'}}];}}});

test('intent survives compile, freeze and frozen replay, and replay ignores it',async t=>{
  const intent={summary:'Open the cart',role:'button',label:'Cart'};
  const f=await fixture(t,intent);
  assert.equal(inferVersion('journey-project',parse(await readFile(f.file,'utf8'))),'1.29.0');
  await compileOne(t,f);
  const preview=await previewJourneyFreeze(f.file);
  const output=join(f.root,'frozen');
  await freezeJourney(f.file,output,preview.revision);
  const frozen=join(output,'shop.yaml');
  const steps=parse(await readFile(frozen,'utf8')).scenarios.shop.steps;
  assert.deepEqual(steps.at(-1).intent,intent);
  assert.equal((await runJourney(frozen,{directory:join(output,'results'),signal:t.signal,frozen:true})).failed,0);
  assert.deepEqual(f.hits,['/cart','/done']);
});

test('a project without intent keeps its earlier schema version',async t=>{
  const f=await fixture(t);
  assert.notEqual(inferVersion('journey-project',parse(await readFile(f.file,'utf8'))),'1.29.0');
  await compileOne(t,f);
});
