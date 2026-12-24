// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {parse,stringify} from 'yaml';
import {compileJourney,runJourney} from '@maxoperf/miniperf';
import {reader} from './helpers-reader.mjs';

const executablePath=process.env.MINIPERF_TEST_CHROME;
const native={skip:!executablePath&&'Set MINIPERF_TEST_CHROME to a Chrome executable',timeout:60000};

async function fixture(t){
  const root=await mkdtemp(join(process.cwd(),'.live-loops-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const traffic=[];
  const server=createServer((req,res)=>{
    if(req.url.startsWith('/visit/'))traffic.push(req.url);
    res.writeHead(200,{'content-type':'text/html'}).end(`
      <button onclick="document.title+='A'">Apple</button>
      <button onclick="document.title+='B'">Berry</button>
      <button class="remove" onclick="this.remove()">Discard</button>
      <button class="remove" onclick="this.remove()">Discard</button>`);
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  const file=join(root,'shop.yaml'),lock=join(root,'shop.lock.yaml');
  const save=steps=>writeFile(file,stringify({browser:{executablePath,timeout:'3s'},scenarios:{shop:{steps}}}));
  const options={live:true,signal:AbortSignal.timeout(45000),trustTools:true};
  const replay=()=>runJourney(file,{frozen:true,signal:options.signal,trustTools:true,directory:join(root,'out')});
  const visit=label=>({request:{url:origin+'/visit/'+label}});
  return {file,lock,save,traffic,origin,root,options,replay,visit};
}

test('live compile visits branches in execution order but freezes one action per source in file order',native,async t=>{
  const {file,lock,save,traffic,origin,root,options,replay,visit}=await fixture(t);
  await writeFile(join(root,'fruit.csv'),'name\nBerry\nApple\nBerry\n');
  await save([{go:origin},{'for-each':{file:'fruit.csv'},as:'fruit',do:[
    {if:'${fruit.name} === "Apple"',then:[{id:'a',ai:'Choose Apple'}],else:[{id:'b',ai:'Choose Berry'}]},
    visit('${loop.number}-${fruit.name}')
  ]},{assertTitle:{expected:'BAB'}}]);
  const calls=[];
  const provider={async compile(text){
    calls.push(text);
    return [{click:{role:'button',name:text.split(' ')[1]}}];
  }};
  const settings={...options,sharePage:true,allowGenerated:true,provider};
  await compileJourney(file,settings);
  const receipts=()=>parseResult(lock);
  assert.deepEqual((await receipts()).map(row=>row.id),['a','b']);
  assert.deepEqual(calls,['Choose Berry','Choose Apple']);
  const expected=['/visit/1-Berry','/visit/2-Apple','/visit/3-Berry'];
  assert.deepEqual(traffic,expected);
  await replay();
  assert.deepEqual(traffic,[...expected,...expected]);
  await compileJourney(file,settings);
  assert.deepEqual(calls,['Choose Berry','Choose Apple']);
  assert.deepEqual(traffic,[...expected,...expected,...expected]);
});

async function parseResult(lock){
  return parse(await readFile(lock,'utf8')).scenarios.shop.steps;
}

test('nested browser handles and counters survive live and frozen passes',native,async t=>{
  const {file,lock,save,traffic,origin,options,replay,visit}=await fixture(t);
  await save([{go:origin},{'for-each':{elements:'.remove'},as:'row',steps:[
    {repeat:2,counter:{name:'n',start:3,step:-2},steps:[
      {ai:'Click Apple'},visit('${loop.parent.number}-${n}')
    ]},{click:{element:'row'}},{waitFor:{element:'row',condition:'notpresent'}}
  ]},{assertTitle:{expected:'AAAA'}}]);
  await compileJourney(file,{...options,provider:reader,onQuestion:async()=>assert.fail('unexpected question')});
  assert.equal((await parseResult(lock)).length,1);
  const expected=['/visit/1-3','/visit/1-1','/visit/2-3','/visit/2-1'];
  assert.deepEqual(traffic,expected);
  await replay();
  assert.deepEqual(traffic,[...expected,...expected]);
});

test('zero visits cannot generate guesses or replace a reviewed lock',async t=>{
  const {file,lock,save,traffic,options,visit}=await fixture(t);
  await save([{repeat:0,steps:[{ai:'Click #local'}]}]);
  await compileJourney(file,{...options,live:false,provider:reader});
  const before=await readFile(lock);
  await save([{repeat:0,steps:[visit('skip'),{ai:'Choose fruit'}]}]);
  let called=false;
  await assert.rejects(compileJourney(file,{...options,sharePage:true,allowGenerated:true,provider:{compile:async()=>{called=true;return [];}}}),/did not visit/);
  assert.equal(called,false);
  assert.deepEqual(traffic,[]);
  assert.deepEqual(await readFile(lock),before);
});

test('partial compilation stops at the first selected visit and a later failure never retries a request',async t=>{
  const {file,save,traffic,options,visit}=await fixture(t);
  await save([{'for-each':['x','y'],as:'v',steps:[{...visit('${v}'),id:'send'},visit('later')]}]);
  await compileJourney(file,{...options,until:'send'});
  assert.deepEqual(traffic,['/visit/x']);
  await save([{repeat:2,steps:[visit('once'),{if:'loop.last',then:[{request:{url:'${missing}'}}]}]}]);
  await assert.rejects(compileJourney(file,options),/Unknown variable/);
  assert.deepEqual(traffic,['/visit/x','/visit/once','/visit/once']);
});

test('live preflight checks untaken branches and a missed selection cannot dispatch the tail',async t=>{
  const {file,lock,save,traffic,options,visit}=await fixture(t);
  await save([visit('start'),{if:false,then:[{repeat:-1,steps:[]}]}]);
  await assert.rejects(compileJourney(file,options),/nonnegative integer/);
  await save([{if:false,then:[{...visit('skipped'),id:'never'}]},visit('past-until')]);
  await assert.rejects(compileJourney(file,{...options,until:'never'}),/did not reach/);
  assert.deepEqual(traffic,[]);
  await assert.rejects(readFile(lock),{code:'ENOENT'});
});

test('live assertions see loop variables and cancellation interrupts an empty loop',async t=>{
  const {file,save,traffic,options,visit}=await fixture(t);
  await save([{repeat:2,steps:[{assert:'loop.first'},visit('checked')]}]);
  await assert.rejects(compileJourney(file,options),/assertion failed/);
  assert.deepEqual(traffic,['/visit/checked']);
  await save([{repeat:1000000000,steps:[]},visit('past-cancel')]);
  await assert.rejects(compileJourney(file,{...options,signal:AbortSignal.timeout(50)}),{name:'TimeoutError'});
  assert.deepEqual(traffic,['/visit/checked']);
});

test('imported branches execute exactly once each on their own visit during live compile and frozen replay',native,async t=>{
  const {importAIInstructions}=await import('@maxoperf/miniperf');
  const {file,lock,save,traffic,origin,options,replay}=await fixture(t);
  const {yaml,lines}=importAIInstructions([
    '# Two visits','1. Repeat 2 times:',
    '  2. If loop.first: @compiled Open '+origin+'/visit/first',
    '  3. Otherwise:', '    4. Open '+origin+'/visit/later'
  ].join('\n'));
  await save(parse(yaml).scenarios.main.steps);
  assert.deepEqual(traffic,[]);
  await compileJourney(file,{...options,provider:reader,allowGenerated:true});
  assert.deepEqual(traffic,['/visit/first','/visit/later']);
  assert.deepEqual((await parseResult(lock)).map(row=>row.id),[lines[2].id,lines[3].id]);
  await replay();
  assert.deepEqual(traffic,['/visit/first','/visit/later','/visit/first','/visit/later']);
});

test('imported pin wins over the instruction and a changed editor pin invalidates frozen replay',native,async t=>{
  const {importAIEditorLines}=await import('@maxoperf/miniperf');
  const {file,save,traffic,origin,options,replay}=await fixture(t);
  const draft=(value,executionMode='compiled')=>parse(importAIEditorLines([
    {lineId:'go',text:'Open '+origin+'/visit/pin'},
    {lineId:'pick',text:'Click button "Apple"',executionMode,pin:[{by:'css',value}]}
  ]).yaml).scenarios.main.steps;
  const steps=draft('button:nth-of-type(2)');
  await save([...steps,{assertTitle:{expected:'B'}}]);
  await compileJourney(file,{...options,provider:reader,allowGenerated:true});
  await replay();
  assert.deepEqual(traffic,['/visit/pin','/visit/pin']);
  await save([...draft('button:first-of-type'),{assertTitle:{expected:'B'}}]);
  await assert.rejects(replay(),/stale/i);
  assert.deepEqual(traffic,['/visit/pin','/visit/pin']);
  await save(draft('button:nth-of-type(2)','runtime'));
  const {planJourney}=await import('@maxoperf/miniperf');
  assert.equal(planJourney(file,{explain:true})[0].resolution.find(row=>row.id==='pick').compiled,'inactive');
});
