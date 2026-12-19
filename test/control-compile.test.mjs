import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {compileJourney,planJourney,runJourney} from '@maxoperf/miniperf';
import {compileSteps,lockPath} from '../dist/journey/compile.js';

async function fixture(t,steps) {
  const root=await mkdtemp(join(tmpdir(),'mp-controls-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'shop.yaml');
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop'}],scenarios:{shop:{steps}}}));
  return {file,scenario:'shop',signal:t.signal,directory:join(root,'out')};
}

test('the lock and selectors cover every switch arm without inferring the choice', async t=>{
  const steps=[{switch:{ai:'Which page?'},cases:{
    ready:[{ai:'Select the top product by rating',id:'product'}],
    busy:[{ai:'Choose the shortest queue',id:'queue'}]
  }}];
  const options=await fixture(t,steps);
  const calls=[];
  const provider=async instruction=>{
    calls.push(instruction);
    return [{click:{css:'#item'+calls.length}}];
  };
  const compiled=await compileSteps(steps,{...options,provider});
  assert.deepEqual(calls,['Select the top product by rating','Choose the shortest queue']);
  assert.deepEqual(compiled[0].cases.busy,[{id:'queue',click:{css:'#item2'}}]);
  assert.equal(steps[0].cases.busy[0].id,'queue');
  assert.deepEqual(await compileSteps(steps,{...options,frozen:true}),compiled);
  const before=await readFile(lockPath(options.file),'utf8');
  await compileSteps(steps,{...options,preview:true,until:'steps[0].cases.busy[0]'});
  assert.equal(await readFile(lockPath(options.file),'utf8'),before);
  steps[0].cases.busy[0].ai='Choose a different queue';
  await assert.rejects(compileSteps(steps,{...options,frozen:true}),/stale/);
});

test('strict replay rejects a dormant live control before opening a browser or evaluating it', async t=>{
  const options=await fixture(t,[{if:'false',then:[{decide:{ai:'Ready?'},save:'ready'}]}]);
  const {file}=options;
  let calls=0;
  const provider={compile:async()=>{calls++;throw Error('unexpected compile');},decide:async()=>{calls++;throw Error('unexpected runtime');}};
  await compileJourney(file,{...options,provider});
  await assert.rejects(runJourney(file,{...options,provider,strictReplay:true}),/strict replay requires.*frozen/i);
  await assert.rejects(runJourney(file,{...options,provider,strictReplay:true,frozen:true}),/strict replay.*runtime/i);
  assert.equal(calls,0);
});

test('offline diagnostics identify the authored flow, exact case path and line',async t=>{
  const options=await fixture(t,[{use:'./availability.yaml'}]);
  await writeFile(join(options.file,'..','availability.yaml'),`steps:
  - switch: {ai: "Which?"}
    cases:
      sold: []
      in-stock:
        - decide: {ai: " "}
          save: answer
`);
  const failure=/shop\.steps\[0\]\.cases\.in-stock\[0\].*availability\.yaml:6:11/;
  await assert.rejects(compileJourney(options.file,options),failure);
  await assert.rejects(runJourney(options.file,options),failure);
});

test('live compilation cannot observe a control without runtime approval',async t=>{
  const options=await fixture(t,[{decide:{ai:'Ready?'},save:'ready'}]);
  await assert.rejects(compileJourney(options.file,{...options,live:true}),/evaluate-runtime/);
});

test('HTTP decision evidence is local to the list and refresh stays on the request origin',async t=>{
  const {file}=await fixture(t,[]);
  const request={request:{url:'https://shop.example/orders'}};
  const decision={decide:{ai:'Ready?'},save:'ready'};
  const write=steps=>writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop',executor:'http'}],scenarios:{shop:{steps}}}));
  await write([request,{switch:{ai:'Which?'},cases:{ready:[],pending:[decision]}}]);
  assert.throws(()=>planJourney(file),/cases\.pending\[0\].*preceding request/);
  const wait=url=>({waitFor:{ai:'Ready?',timeout:'2s',maxAttempts:2,refresh:{url}}});
  await write([request,wait('https://other.example/status')]);
  assert.throws(()=>planJourney(file),/same origin/);
  await write([request,wait('https://shop.example:443/status')]);
  assert.doesNotThrow(()=>planJourney(file));
});

test('explain exposes reviewed control paths and evidence without leaking questions or URLs',async t=>{
  const {file}=await fixture(t,[{switch:{ai:'Internal question?'},cases:{ready:[],busy:[
    {waitFor:{ai:'Private details?',maxAttempts:2,timeout:'5s'}}
  ]}}]);
  const [summary]=planJourney(file,{explain:true});
  assert.deepEqual(summary.runtimeAI.controls.map(({path,evidence})=>[path,evidence]),[
    ['steps[0]','page'],['steps[0].cases.busy[0]','page']
  ]);
  assert.doesNotMatch(JSON.stringify(summary),/Internal question|Private details/);
  const [details]=planJourney(file,{explain:true,showGuidance:true});
  assert.equal(details.runtimeAI.controls[1].question,'Private details?');
});

test('expanded flows cannot borrow a caller response and duplicate IDs locate the second decision',async t=>{
  const {file}=await fixture(t,[]);
  const decision={id:'check',decide:{ai:'Ready?'},save:'ready'};
  const write=steps=>writeFile(file,JSON.stringify({execution:[{scenario:'shop',executor:'http'}],scenarios:{shop:{steps}}}));
  const request={request:{url:'https://shop.example/'}};
  await writeFile(join(file,'..','review.yaml'),JSON.stringify({steps:[decision]}));
  await write([request,{use:'./review.yaml'}]);
  assert.throws(()=>planJourney(file),/preceding request.*review\.yaml:1:/);
  await write([request,decision,request,decision]);
  assert.throws(()=>planJourney(file),/duplicate control ID.*shop\.yaml:1:/);
  await write([request,decision]);
  assert.equal(planJourney(file,{explain:true})[0].runtimeAI.capability,'aiControlV1');
  await write([request]);
  assert.equal(Object.hasOwn(planJourney(file,{explain:true})[0].runtimeAI,'capability'),false);
});
