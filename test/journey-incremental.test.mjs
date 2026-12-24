// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {parse,stringify} from 'yaml';
import {compileJourney} from '../dist/journey/api.js';
// The earlier-steps block is context; these tests pin the instruction itself.
const bare=text=>{
  if(!text.startsWith('Earlier steps in this scenario.'))return text;
  const lines=text.split('\n');
  let i=1;
  while(i<lines.length&&/ => \[/.test(lines[i]))i++;
  return lines.slice(i).join('\n');
};

function fixture(t,project) {
  const root=mkdtempSync(join(process.cwd(),'.incremental-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const write=(name,body)=>writeFileSync(join(root,name),typeof body==='string'?body:stringify(body));
  const lock=()=>readFileSync(join(root,'miniperf.lock.yaml'),'utf8');
  const calls=[];
  const compileProvider={compile:async text=>{
    calls.push(bare(text));
    return [{click:{css:'#button'}}];
  }};
  const compile=(opts={})=>compileJourney(join(root,'miniperf.yaml'),{
    signal:AbortSignal.timeout(10000),compileProvider,...opts
  });
  const save=()=>write('miniperf.yaml',project);
  save();
  return {compile,calls,write,save,lock,root};
}

// Bug: one changed dependency made even earlier unrelated AI actions pay for new inference.
// Fix: reuse the proven prefix, keeping the complete scenario fingerprint for frozen readers.
test('a nested page change reports both source paths and recomputes only the dependent suffix',async t=>{
  const {compile,calls,write,lock,root}=fixture(t,{
    pages:{shop:'page.yaml'},scenarios:{
      buy:{steps:[{id:'home',ai:'Choose home'},{use:'./parent.yaml'},{ai:'Confirm order'}]},
      other:{steps:[{ai:'Browse offers'}]}
    }
  });
  write('parent.yaml','steps: [{use: ./child.yaml}]');
  write('child.yaml','steps:\n  - click: shop.buy\n  - ai: Add item\n');
  write('page.yaml','elements: {buy: {css: "#original"}}');
  await compile();
  const original=lock();
  calls.length=0;
  write('page.yaml','elements: {buy: {css: "#private"}}');
  await assert.rejects(compile({frozen:true}),e=>{
    assert.match(e.message,/changed page\.yaml/);
    assert.match(e.message,/buy\.steps\[1\] \(child\.yaml:steps\[0\]\)/);
    assert.match(e.message,/child\.yaml:2:5/);
    assert.doesNotMatch(e.message,/private|Confirm order|Browse offers/);
    return true;
  });
  assert.equal(lock(),original);
  assert.deepEqual(calls,[]);
  await compile({scenario:'buy',changed:true});
  assert.deepEqual(calls,['Add item','Confirm order']);
  const updated=lock();
  assert.equal(updated.slice(updated.indexOf('  other:')),original.slice(original.indexOf('  other:')));
  // Fresh compilation and incremental rebasing produce the same lock bytes.
  rmSync(join(root,'miniperf.lock.yaml'));
  await compile();
  assert.equal(lock(),updated);
  calls.length=0;
  await compile({frozen:true});
  assert.deepEqual(calls,[]);
});

test('editing one selected scenario preserves the untouched historical scenario bytes',async t=>{
  const project={scenarios:{first:{steps:[{ai:'Choose item'}]},second:{steps:[{ai:'Reserve item'}]}}};
  const {compile,write,lock,save}=fixture(t,project);
  await compile();
  const historical=parse(lock());
  historical.scenarios.second.steps=historical.scenarios.second.steps.map(({id,sourceHash,provider,outputHash,actions})=>({id,sourceHash,provider,outputHash,actions}));
  write('miniperf.lock.yaml',stringify(historical,{lineWidth:0}));
  const other=()=>lock().split('  second:')[1];
  const bytes=other();
  await compile({frozen:true});
  project.scenarios.first.steps[0].ai='Choose another item';
  save();
  await compile({scenario:'first',changed:true});
  assert.equal(other(),bytes);
  await compile({frozen:true});
});

test('nested flow bytes and instruction files invalidate from their first actual consumer',async t=>{
  const {compile,calls,write}=fixture(t,{scenarios:{buy:{steps:[
    {ai:'Choose home'},{use:'./parent.yaml'},{ai:'Confirm order'}
  ]}}});
  write('parent.yaml','steps: [{ai: Open catalog}, {use: ./child.yaml}]');
  write('child.yaml','steps: [{ai: Choose item, instructions: [guide.md]}]');
  write('guide.md','Use cart');
  await compile();
  calls.length=0;
  write('guide.md','Use the bag');
  await compile({changed:true});
  assert.deepEqual(calls,['Use the bag\nChoose item','Confirm order']);
  calls.length=0;
  write('child.yaml','# new revision\nsteps: [{ai: Choose item, instructions: [guide.md]}]');
  await assert.rejects(compile({frozen:true}),/buy\.steps\[2\] \(child\.yaml:steps\[0\]\)/);
  await compile({changed:true});
  assert.deepEqual(calls,['Use the bag\nChoose item','Confirm order']);
  await compile({frozen:true});
});

test('transitive tool changes affect the first importing step and subsequent AI actions',async t=>{
  const project={tools:{cart:'./cart.mjs'},scenarios:{buy:{steps:[
    {ai:'Choose home'},{transaction:'Check',steps:[{call:'cart.check'},{ai:'Choose item'}]},{ai:'Confirm order'}
  ]}}};
  const {compile,calls,write,save}=fixture(t,project);
  write('cart.mjs','import "./helper.mjs"; throw Error("must not execute")');
  write('helper.mjs','export const answer = 1;');
  await compile();
  calls.length=0;
  write('helper.mjs','export const answer = 2;');
  await assert.rejects(compile({frozen:true}),/buy\.steps\[1\]\.steps\[0\]/);
  await compile({changed:true});
  assert.deepEqual(calls,['Choose item','Confirm order']);
  calls.length=0;
  // A concurrent earlier source edit must never inherit the old entry.
  project.scenarios.buy.steps[0].ai='Choose another home';
  save();
  write('helper.mjs','export const answer = 3;');
  await compile({changed:true});
  assert.deepEqual(calls,['Choose another home','Choose item','Confirm order']);
  // Scenario-wide hooks may run before the first authored step.
  project.hooks={beforeUser:[{call:'cart.check'}]};
  save();
  calls.length=0;
  write('helper.mjs','export const answer = 4;');
  await compile({changed:true});
  assert.deepEqual(calls,['Choose another home','Choose item','Confirm order']);
});

test('two invocations show distinct expanded paths, plus a changed root instruction location',async t=>{
  const {compile,write,calls}=fixture(t,{});
  write('miniperf.yaml',[
    'scenarios:',
    '  shop:',
    '    steps:',
    '      - use: ./entry.yaml',
    '      - use: ./entry.yaml',
    '      - ai: Check order',
    '        instructions: [rule.md]'
  ].join('\n'));
  write('entry.yaml','steps: [{ai: Open catalog}]');
  write('rule.md','Review the cart');
  await compile();
  calls.length=0;
  write('entry.yaml','# revision\nsteps: [{ai: Open catalog}]');
  write('rule.md','private details');
  await assert.rejects(compile({frozen:true}),e=>{
    assert.match(e.message,/shop\.steps\[0\] \(entry\.yaml:steps\[0\]\)/);
    assert.match(e.message,/shop\.steps\[1\] \(entry\.yaml:steps\[0\]\)/);
    assert.match(e.message,/shop\.steps\[2\] \(miniperf\.yaml:steps\[2\]\) at miniperf\.yaml:6:9/);
    assert.doesNotMatch(e.message,/private details/);
    return true;
  });
  assert.deepEqual(calls,[]);
});

test('removed dependencies and global data invalidate conservatively even alongside a scoped change',async t=>{
  const project={datasets:{rows:{file:'data.csv'}},scenarios:{buy:{steps:[
    {ai:'Choose home'},{use:'./parent.yaml'}
  ]}}};
  const {compile,calls,write,save}=fixture(t,project);
  write('data.csv','sku\n1\n');
  write('parent.yaml','steps: [{ai: Confirm order}]');
  await compile();
  calls.length=0;
  write('data.csv','sku\n2\n');
  write('parent.yaml','# updated\nsteps: [{ai: Confirm order}]');
  await compile({changed:true});
  assert.deepEqual(calls,['Choose home','Confirm order']);
  calls.length=0;
  delete project.datasets;
  save();
  write('parent.yaml','# another update\nsteps: [{ai: Confirm order}]');
  await compile({changed:true});
  assert.deepEqual(calls,['Choose home','Confirm order']);
});

test('rebasing a partial prefix cannot satisfy a frozen full replay',async t=>{
  const {compile,calls,write,lock}=fixture(t,{scenarios:{buy:{steps:[
    {ai:'Choose home'},{use:'./child.yaml'}
  ]}}});
  write('child.yaml','steps: [{ai: Choose item}]');
  await compile();
  calls.length=0;
  write('child.yaml','steps: [{ai: Choose other item}]');
  await compile({until:'1'});
  assert.deepEqual(calls,[]);
  assert.match(parse(lock()).scenarios.buy.sourceHash,/^partial:/);
  await assert.rejects(compile({frozen:true}),/stale/);
  await compile({changed:true});
  assert.deepEqual(calls,['Choose other item']);
  await compile({frozen:true});
});
