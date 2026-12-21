import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {stringify} from 'yaml';
import {compileJourney} from '@maxoperf/miniperf';

// Shaped like the reproduced guest-checkout project: steps[0] go, steps[1..4] AI lines.
const card={click:{css:'[data-testid="product-card-eco-handbook"] a:not([aria-hidden])'}};
const title={assertText:{css:'h1',expected:'Eco Handbook'}};
const photo={wait:{css:'img[alt="Eco Handbook"]',condition:'visible',timeout:'15s'}};
const add={click:{css:'[data-testid="add-to-cart"]'}};
const repeating=[card,title,{wait:{...photo.wait,timeout:'30s'}},add,{click:{css:'a[href="/checkout"]'}}];
const lines=['Open Eco Handbook','Check the title and wait up to 15s for the photo','Verify the photo shows a person facing a mountain lake.','Perform checkout'];
const where='guest.steps[4]: compiled actions repeat earlier steps (steps[1], steps[2]). Review before running.';

async function project(t,checkout=repeating,first=[card],open=lines[0]){
  const root=await mkdtemp(join(tmpdir(),'compile-continuity-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'ex.yaml');
  await writeFile(file,stringify({version:1,browser:{timeout:'15s'},scenarios:{guest:{steps:[
    {go:'https://demo.example.test/catalog'},
    {ai:open},{ai:lines[1]},{ai:{instruction:lines[2],mode:'runtime'}},{ai:lines[3]}]}}}));
  const prompts=[],warnings=[];
  const replies=[first,[title,photo],undefined,checkout];
  const provider={compile:async text=>{prompts.push(text);return structuredClone(replies[prompts.length-1<2?prompts.length-1:3]);}};
  const compile=extra=>compileJourney(file,{scenario:'guest',signal:t.signal,onWarning:m=>warnings.push(m),...extra});
  return {file,prompts,warnings,provider,compile,lock:()=>readFile(join(root,'ex.lock.yaml'),'utf8')};
}

test('a later AI line sees the earlier steps and where the browser is',async t=>{
  const p=await project(t);
  await p.compile({provider:p.provider});
  assert.equal(p.prompts.length,3);
  assert.doesNotMatch(p.prompts[0],/Earlier steps/);
  const last=p.prompts[2];
  assert.match(last,/Earlier steps in this scenario/);
  assert.match(last,/The browser is already on the page these steps left it on\. Continue from there; do not repeat them\./);
  assert.match(last,/steps\[1\] "Open Eco Handbook" => \[\{"click":\{"css":"\[data-testid=\\"product-card-eco-handbook\\"\] a:not\(\[aria-hidden\]\)"\}\}\]/);
  assert.match(last,/steps\[2\] "Check the title and wait up to 15s for the photo" => \[\{"assertText":\{"css":"h1"\}\},\{"wait":\{"css":"img\[alt=\\"Eco Handbook\\"\]"\}\}\]/);
  assert.ok(last.endsWith('Perform checkout'));
});

test('a step that repeats two earlier actions warns once with the exact text',async t=>{
  const p=await project(t);
  await p.compile({provider:p.provider});
  assert.deepEqual(p.warnings,[where]);
});

test('one repeated click is not a warning',async t=>{
  const p=await project(t,[add,{click:{css:'#pay'}}],[add]);
  await p.compile({provider:p.provider});
  assert.deepEqual(p.warnings,[]);
});

test('a cached bad lock is flagged again and a clean recompile stays quiet',async t=>{
  const p=await project(t);
  await p.compile({provider:p.provider});
  p.warnings.length=0;
  p.prompts.length=0;
  await p.compile({provider:p.provider});
  assert.equal(p.prompts.length,0);
  assert.deepEqual(p.warnings,[where]);
  const clean=await project(t,[add,{click:{css:'#pay'}}]);
  await clean.compile({provider:clean.provider});
  clean.warnings.length=0;
  await clean.compile({provider:clean.provider});
  assert.deepEqual(clean.warnings,[]);
});

test('the new prompt keeps lock hashes and a frozen replay passes',async t=>{
  const p=await project(t);
  await p.compile({provider:p.provider});
  const before=await p.lock();
  assert.match(before,/outputHash/);
  await p.compile({frozen:true});
  assert.equal(await p.lock(),before);
  assert.deepEqual(p.warnings,[where,where]);
});

test('a typed value is left out of the earlier-steps block',async t=>{
  const p=await project(t,[add],[{type:{css:'#pw',value:'SEEDED-123456'}}],'Type SEEDED-123456 into #pw');
  await p.compile({provider:p.provider});
  assert.match(p.prompts[2],/=> \[\{"type":\{"css":"#pw"\}\}\]/);
  assert.doesNotMatch(p.prompts[2],/"value"|=> .*SEEDED/);
});
