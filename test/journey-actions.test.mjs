// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {planJourney,runJourney} from '@maxoperf/miniperf';
import {stringify} from 'yaml';
import {checkProject} from '../dist/journey/engine.js';
import {parseProject,summarizeProject} from '../dist/journey/project.js';
import {browserActions} from '../dist/journey/declarations.js';

const parse=(steps,settings={})=>parseProject(stringify({
  version:1,execution:[{scenario:'shop',...settings}],scenarios:{shop:{steps}}
}),'shop.yaml');
const check=bundle=>checkProject(bundle,{workers:1,trustTools:true,evaluator:false});

// Bug: planning only visited leaves, so an element loop could pass an HTTP-only ramp.
// Fix: check every container while counting only executable leaves, even in a skipped arm.
// feature: stepActions/for-each
test('HTTP ramp planning sees browser requirements inside nested control flow',()=>{
  const ramp={executor:'http',concurrency:2,rampWorkers:2,rampUp:'1s'};
  const nested=loop=>[{transaction:'cart',steps:[{if:true,then:[{assert:true}],else:[loop]}]}];
  for(const name of ['forEach','for-each']){
    const loop={[name]:{elements:'button'},do:[{assert:true}]};
    const bundle=parse(nested(loop));
    assert.equal(summarizeProject(bundle)[0].steps,2);
    assert.ok(check(bundle).browserUsers.has(bundle.plans[0]));
    assert.throws(()=>parse(nested(loop),ramp),/rampWorkers/);
    const plain=parse(nested({...loop,[name]:[1]}),ramp);
    assert.equal(check(plain).browserUsers.size,0);
  }
  assert.throws(()=>parse([{transaction:'cart',do:[{assert:true}]}]),/steps must be a list/);
});

// Bug: malformed tool calls fell through to browser execution, and multiple browser
// actions collapsed into one after expansion. Both must fail before starting a user.
test('preflight rejects invalid expanded steps even in an unselected branch',()=>{
  for(const step of [{call:42},{go:'/',click:'button'},{action:'click',go:'/'},{use:'flow',assert:true},{action:'unknown',assert:true}]){
    const bundle=parse([{if:true,then:[{assert:true}],else:[]}]);
    bundle.plans[0].steps[0].else.push(step);
    assert.throws(()=>check(bundle),/Expected exactly one step action|call requires/);
  }
});

test('both browser spellings dispatch explicitly while uncompiled AI remains plannable',()=>{
  for(const name of browserActions){
    for(const step of [{[name]:true},{action:name}]){
      const bundle=parse([step]);
      assert.ok(check(bundle).browserUsers.has(bundle.plans[0]),name);
    }
  }
  assert.equal(summarizeProject(parse([{ai:'Decide what to click'}]))[0].steps,1);
});

test('short and explicit loops share requests and positions, malformed calls prevent all traffic',{timeout:10000},async t=>{
  const root=await mkdtemp(join(tmpdir(),'native-actions-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const hits=[];
  const server=createServer((req,res)=>{hits.push(req.url);res.end('ok');});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const file=join(root,'shop.yaml');
  const url='http://127.0.0.1:'+server.address().port+'/${item}';
  const events=[];
  const run=()=>runJourney(file,{directory:root,signal:t.signal,trustTools:true,
    sample:({sampleKind,stepLabel,label,outcome})=>events.push([sampleKind,stepLabel??label,outcome]),
    onJourneyOutcome:({sampleKind,position,outcome})=>events.push([sampleKind,position,outcome])});
  for(const explicit of [true,false]){
    const body=[{request:{url}},{if:false,then:[{assert:false}],else:[{assert:'item > 0'}]}];
    const loop=explicit?{'for-each':[1,2],as:'item',steps:body}:{forEach:[1,2],do:body};
    const save=()=>writeFile(file,stringify({version:1,scenarios:{shop:{steps:[{transaction:'cart',steps:[loop]}]}}}));
    await save();
    assert.equal(planJourney(file)[0].steps,3);
    assert.equal((await run()).completed,1);
    assert.deepEqual(hits.splice(0),['/1','/2']);
    const pass=[['request','Step 1.1.1','passed'],['step','Step 1.1.1','passed'],
      ['step','1.1.2.then.1','skipped'],['step','Step 1.1.2.else.1','passed']];
    assert.deepEqual(events.splice(0),[...pass,...pass,['transaction','cart','passed']]);
    body[1].then=[{call:42}];
    await save();
    assert.throws(()=>planJourney(file),/call requires/);
    await assert.rejects(run(),/call requires/);
    assert.deepEqual(hits,[]);
    assert.deepEqual(events,[]);
  }
});
