import assert from 'node:assert/strict';
import {readdirSync,readFileSync} from 'node:fs';
import test from 'node:test';
import {parse} from 'yaml';
import {importAIInstructions} from '@maxoperf/miniperf';
import {parseProject} from '../dist/journey/project.js';
import {AI_DIRECTIVES,AI_LINES_CONTRACT,HOSTED_ONLY_DIRECTIVES,MAX_BLOCK_DEPTH,linesToText,parseAiStepLines} from '@maxoperf/miniperf/compiler';

const imported=text=>Object.values(parse(importAIInstructions(text).yaml).scenarios)
  .flatMap(scenario=>scenario.steps)
  .flatMap(block=>block.steps.map(step=>[block.transaction,step.ai.instruction]));

test('the compiler subpath and project import-ai read the same numbered lines',()=>{
  for(const text of ['# Checkout\nstep1: go to https://example.com\n2: click the Buy button\n3) pay now\n\n# Payment\n4. verify "Done"',
    '# A\n1. one\n# A\n2. two\n#   B  \n3. three']){
    const lines=parseAiStepLines(text).map(line=>[line.transaction,line.text]);
    assert.deepEqual(lines,imported(text));
    // Both readers share the number prefix, so agreement alone would not catch a broken one.
    assert.ok(lines.every(([,line])=>!/^(?:step\s*)?\d+[.:)]/i.test(line)),JSON.stringify(lines));
  }
});

test('the compiler subpath keeps line ids, modes and depth through an edit and a round trip',()=>{
  const first=parseAiStepLines('1: If the banner shows: @runtime click Accept\n2: pay now');
  assert.deepEqual(first.map(({text,depth,executionMode})=>[text,depth,executionMode]),
    [['If the banner shows:',undefined,undefined],['click Accept',1,'runtime'],['pay now',undefined,undefined]]);
  const edited=parseAiStepLines('1: go to https://example.com\n'+linesToText(first),first);
  assert.deepEqual(edited.slice(1).map(line=>line.lineId),first.map(line=>line.lineId));
  assert.equal(linesToText(edited.slice(1)),linesToText(first).replace(/^(\d+)/gm,n=>String(Number(n))));
  const deep=parseAiStepLines(Array.from({length:7},(_,i)=>'  '.repeat(i)+'repeat 2 times:').join('\n'));
  assert.equal(Math.max(...deep.map(line=>line.depth??0)),MAX_BLOCK_DEPTH);
});

// Hosted vocabulary that project import-ai refuses today: its sensitive-instruction guard does not know these sentence forms.
// The list is exact, so an example that starts or stops being refused fails here.
const refused=HOSTED_ONLY_DIRECTIVES;

test('the line grammar contract and the refused list are pinned for both trees',()=>{
  assert.equal(AI_LINES_CONTRACT,2);
  assert.deepEqual([...HOSTED_ONLY_DIRECTIVES].sort(),['clearCookies','setCookie','storeCookie','storeStorage','typeSecret']);
});

test('every single-line directive example imports as one authored instruction or is a known refusal',()=>{
  const single=Object.values(AI_DIRECTIVES).filter(directive=>!directive.example.includes('\n'));
  assert.ok(single.length>40);
  for(const {id,example} of single){
    assert.deepEqual(parseAiStepLines(example).map(line=>line.text),[example],id);
    if(refused.includes(id)){
      assert.throws(()=>importAIInstructions(example),/use a secret reference for sensitive instructions/,id);
      continue;
    }
    const steps=Object.values(parse(importAIInstructions(example).yaml).scenarios).flatMap(scenario=>scenario.steps).flatMap(block=>block.steps);
    assert.equal(steps.length,1,id);
    assert.equal(steps[0].ai?.instruction??steps[0].use,example,id);
  }
});

test('the refused examples have a documented form that needs no model guess',()=>{
  const [step]=Object.values(parse(importAIInstructions('Type ${secret.LOGIN_PASSWORD} into the password field').yaml).scenarios)[0].steps[0].steps;
  assert.equal(step.ai.instruction,'Type ${secret.LOGIN_PASSWORD} into the password field');
  const yaml=['version: 1','scenarios:','  main:','    steps:','      - go: https://shop.example.com','      - {clearCookies: true}',
    '      - setCookie: {cookie: session_id, value: abc}','      - storeCookie: session_id',''].join('\n');
  assert.doesNotThrow(()=>parseProject(yaml,'cookies.yaml'));
  assert.throws(()=>parseProject(yaml.replace('clearCookies','clearCookie'),'cookies.yaml'));
});

test('the compiler subpath loads no Node or third-party module',()=>{
  const root=new URL('../dist/compiler/',import.meta.url);
  for(const file of readdirSync(root).filter(name=>name.endsWith('.js'))){
    for(const [,from] of readFileSync(new URL(file,root),'utf8').matchAll(/(?:from\s*|import\s*\(?\s*)['"]([^'"]+)['"]/g))
      assert.match(from,/^\.\/[a-z-]+\.js$/,file);
  }
});
