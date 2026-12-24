// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {parseProject,explainProject,summarizeProject} from '../dist/journey/project.js';

const parse=(step,executor='journey')=>parseProject(`version: 1\nexecution:\n  - scenario: shop\n    executor: ${executor}\nscenarios:\n  shop:\n    steps:\n${step}\n`,'shop.yaml');

test('control guidance is private in summaries and included only on request',()=>{
  const bundle=parse('      - if: {ai: "Is it ready?", mode: runtime, directives: ["Private rule"]}\n        then: []');
  for(const output of [summarizeProject(bundle),explainProject(bundle)]) {
    assert.doesNotMatch(JSON.stringify(output),/Private rule|Is it ready/);
  }
  assert.match(JSON.stringify(explainProject(bundle,true)),/Private rule/);
});

test('shorthand and explicit prompts produce equivalent expanded steps',()=>{
  for(const executor of ['journey','http']) {
    const prefix=executor==='http'?'      - request: {url: "https://example.com"}\n':'';
    const short=parse(prefix+'      - if: "Is the order ready?"\n        then: []',executor);
    const explicit=parse(prefix+'      - if: {ai: "Is the order ready?"}\n        then: []',executor);
    assert.deepEqual(short.plans[0].steps,explicit.plans[0].steps);
  }
});

test('invalid guidance on a control fails at source',()=>{
  assert.throws(()=>parse('      - if: {ai: "Is it ready?", directives: secret}\n        then: []'),/directives.*list/);
});

test('CLI plans shorthand controls without disclosing their questions or guidance',async t=>{
  const {mkdtemp,writeFile,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join,resolve}=await import('node:path');
  const {execFileSync}=await import('node:child_process');
  const dir=await mkdtemp(join(tmpdir(),'mode-plan-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  for(const executor of ['journey','http']) {
    const prefix=executor==='http'?'      - request: {url: "https://example.com"}\n':'';
    const header=`version: 1\nexecution:\n  - scenario: shop\n    executor: ${executor}\nscenarios:\n  shop:\n    steps:\n${prefix}`;
    const file=join(dir,executor+'.yaml');
    const outputs=[];
    for(const expression of ['"Is the order ready?"','{ai: "Is the order ready?"}']) {
      await writeFile(file,header+`      - if: ${expression}\n        directives: ["Private rule"]\n        then: []\n`);
      outputs.push(JSON.parse(execFileSync(process.execPath,[resolve('dist/cli.js'),'plan',file,'--json'],{encoding:'utf8'})));
    }
    assert.deepEqual(outputs[0],outputs[1]);
    assert.doesNotMatch(JSON.stringify(outputs),/Private rule|Is the order ready/);
  }
});
