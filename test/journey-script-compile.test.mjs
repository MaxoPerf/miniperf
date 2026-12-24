// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse, stringify} from 'yaml';
import {compileSteps} from '../dist/journey/compile.js';
import {importAIInstructions, importAIEditorLines, compileJourney, runJourney, previewJourneyFreeze} from '../dist/index.js';
import {validate, minimumVersion} from '../dist/schemas/index.js';

function setup(t) {
  const root=mkdtempSync(join(tmpdir(),'journey-script-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const file=join(root,'cart.yaml');
  writeFileSync(file,'scenarios: {}');
  return {root,file,lock:join(root,'cart.lock.yaml'),
    options:{file,scenario:'cart',frozen:false,signal:new AbortController().signal}};
}
const script={scriptEval:{vars:{},code:'for (const row of document.querySelectorAll("tr")) row.click()'}};
const block='for each row:\n  Click the row';

test('imported JavaScript blocks keep their body as one explicit script instruction', ()=>{
  for(const header of ['JavaScript:','Run JavaScript:','For each row:', 'For every item:']){
    const {yaml}=importAIInstructions(header+'\n  Click the row\n    then read it\nClick #done');
    const steps=parse(yaml).scenarios.main.steps.flatMap(block=>block.steps);
    assert.equal(steps.length,2);
    assert.deepEqual(steps[0].ai,{instruction:'JavaScript block:\n'+header+'\n  Click the row\n    then read it',action:['scriptEval']});
    assert.equal(steps[1].ai.instruction,'Click #done');
  }
  for (const header of ['While the Next button is enabled:', 'Repeat until the total is 3:'])
    assert.throws(()=>importAIInstructions(header+'\n  Click the row'),/line 1:.*options.*YAML/);
  assert.throws(()=>importAIInstructions('For each row:'),/indented body/);
  assert.throws(()=>importAIInstructions('For each row:\n  @runtime Assert the row'),/line 2/);
});

// The hosted compiler reads every indented colon block that is not a native header as JavaScript.
test('any other indented block header opens a JavaScript block, native headers keep their meaning', ()=>{
  const steps=text=>parse(importAIInstructions(text).yaml).scenarios.main.steps.flatMap(block=>block.steps);
  for(const header of ['Add every product to the cart:','Each row:','Repeat for each row:','Repeat until done:']){
    assert.deepEqual(steps(header+'\n  Click Add')[0].ai,{instruction:'JavaScript block:\n'+header+'\n  Click Add',action:['scriptEval']});
    assert.deepEqual(steps('Repeat 2 times:\n  '+header+'\n    Click Add')[0].steps[0].ai.action,['scriptEval']);
    const rows=[{lineId:'h',text:header},{lineId:'b',text:'Click Add',depth:1}];
    assert.deepEqual(parse(importAIEditorLines(rows).yaml).scenarios.main.steps[0].steps[0].ai.action,['scriptEval']);
  }
  assert.ok(steps('If loop.first:\n  Click #a\nElse:\n  Click #b')[0].else);
  assert.equal(steps('Repeat 2 times:\n  Click #a')[0].repeat,2);
  assert.throws(()=>importAIInstructions('Repeat five times:\n  Click #a'),/Expected Repeat N times/);
  assert.throws(()=>importAIInstructions('@runtime Each row:\n  Click it'),/without pins or modes/);
  assert.throws(()=>importAIInstructions('Each row\n  Click it'),/line 2/);
  // Without an indented body a trailing colon is ordinary text.
  assert.equal(steps('Click the link named Note:')[0].ai.instruction,'Click the link named Note:');
});

test('only an explicit script step accepts a literal page script and locks it', async t=>{
  const {options,lock}=setup(t);
  const source=[{ai:{instruction:block,action:['scriptEval']}}];
  let prompt,sequence;
  const provider=async(text,_,__,expected)=>{prompt=text;sequence=expected;return [script];};
  const result=await compileSteps(source,{...options,provider});
  assert.deepEqual(result,[script]);
  assert.deepEqual(sequence,['scriptEval']);
  assert.match(prompt,/for each row/);
  assert.deepEqual(await compileSteps(source,{...options,frozen:true}),result);
  const text=readFileSync(lock,'utf8');
  assert.deepEqual(validate('journey-lock','1.3.0',parse(text)),[]);
  assert.equal(minimumVersion('journey-lock',parse(text)),'1.3.0');
  for(const reply of [
    [script,script],
    [{scriptEval:{code:'1'}}],
    [{scriptEval:{vars:{read:['password']},code:'1'}}],
    [{scriptEval:{vars:{read:['other']},code:'1'}}],
    [{scriptEval:{vars:{reset:['row']},code:'1'}}],
    [{click:{css:'#x'}}],
  ]) await assert.rejects(compileSteps(source,{...setup(t).options,provider:async()=>reply}),/invalid|sequence/);
  // Without the explicit intent the same reply is refused.
  await assert.rejects(compileSteps([{ai:block}],{...setup(t).options,provider}),/invalid or unsafe/);
});

test('running or freezing a compiled script requires browser action trust', async t=>{
  const {root,file}=setup(t);
  writeFileSync(file,stringify({version:1,browser:'chrome',scenarios:{main:{steps:[{ai:{instruction:block,action:['scriptEval']}}]}}}));
  const compiler={compile:async()=>[script]};
  await compileJourney(file,{compileProvider:compiler,signal:new AbortController().signal});
  await assert.rejects(runJourney(file,{frozen:true,signal:new AbortController().signal}),/trust-tools/);
  // Freeze pins the reviewed script into source without executing it.
  assert.equal((await previewJourneyFreeze(file)).actions,1);
  assert.ok(existsSync(join(root,'cart.lock.yaml')));
});

// Live compilation runs each step as it goes, so it never takes a block whose code nobody has read.
for(const [where,wrap] of [['a top-level',s=>[s]],['a transaction',s=>[{transaction:'t',steps:[s]}]],
  ['a repeat',s=>[{repeat:2,steps:[s]}]],['an untaken branch',s=>[{if:'false',then:[],else:[s]}]]])
  test('live compilation refuses a JavaScript block in '+where+' step before opening a browser',async t=>{
    const {file,lock}=setup(t);
    writeFileSync(file,stringify({version:1,browser:'chrome',scenarios:{main:{steps:wrap({ai:{instruction:block,action:['scriptEval']}})}}}));
    let calls=0;
    await assert.rejects(compileJourney(file,{live:true,trustTools:true,provider:{compile:async()=>{calls++;return [script];}},
      signal:AbortSignal.timeout(10000)}),/JavaScript block.*without --live/);
    assert.equal(calls,0);
    assert.equal(existsSync(lock),false);
  });
