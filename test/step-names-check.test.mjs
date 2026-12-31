// tier: unit
import assert from 'node:assert/strict';
import {readdirSync,readFileSync} from 'node:fs';
import {builtinModules} from 'node:module';
import {dirname,join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {checkNames} from '../dist/steps/check.js';
import {validateProject} from '../dist/journey/validate.js';

const bad=`version: 1
basURL: https://demo.maxoperf.com
x-notes: mine
scenarios:
  main:
    steps:
      - go: /
      - request: {url: /a, metod: GET}
      - click: {role: button, nmae: Buy}
        lable: Buy
      - transaction: pay
        steps:
          - reqest: /b
      - if: {css: h1}
        then:
          - request: /c
            stauts: 200
`;

test('unknown top keys and step fields are reported with their line and the hint',()=>{
  const found=checkNames(bad);
  assert.deepEqual(found.map(item=>[item.line,item.message.split(' See ')[0]]),[
    [2,'Unknown key basURL in project. Did you mean baseURL?'],
    [8,'Unknown key metod in request. Did you mean method?'],
    [9,'Unknown key nmae in click. Did you mean name?'],
    [10,'Unknown key lable. Did you mean label?'],
    [13,'Unknown key reqest. Did you mean request?'],
    [17,'Unknown key stauts.'],
  ]);
  for(const item of found)assert.deepEqual([item.severity,item.code,item.column>0],['error','unknown_key',true]);
});

test('questions, both key spellings and the other forms of a step have no unknown key',()=>{
  assert.deepEqual(checkNames(`version: 1
base-url: https://demo.maxoperf.com
scenarios:
  main:
    think-time: 1s
    steps:
      - Click the Basic plan
      - if: Is the cart empty?
        mode: auto
        then: [Click Add]
      - assert: is the total right?
        mode: runtime
      - use: sign in
        with: {name: ann}
      - decide: {ai: Which plan is shown?, choices: [basic, pro]}
        save: plan
      - switch: {ai: Which plan is shown?}
        cases: {basic: [Click Buy], pro: []}
      - while: {ai: Is there more?}
        max-attempts: 3
        timeout: 30s
        steps: [Click More]
      - for-each: {css: li}
        as: row
        steps: [{reset-variables: true}]
      - wait-for: {css: h1}
`),[]);
  assert.deepEqual(checkNames(''),[]);
  assert.match(checkNames('a: [')[0].message,/BAD_|Flow|]/);
});

const root=fileURLToPath(new URL('..',import.meta.url));
const files=dir=>readdirSync(join(root,dir),{withFileTypes:true,recursive:true})
  .filter(entry=>entry.isFile()&&/\.ya?ml$/.test(entry.name)).map(entry=>join(entry.parentPath,entry.name));

test('no example that the project check accepts has an unknown name',()=>{
  let seen=0;
  for(const file of files('examples')){
    const text=readFileSync(file,'utf8');
    let problems;
    try{problems=validateProject(text,file);}catch{continue;}
    if(problems.some(problem=>problem.code==='unknown_key'))continue;
    seen++;
    assert.deepEqual(checkNames(text),[],file);
  }
  assert.ok(seen>50,String(seen));
});

test('the check loads in a browser: no module that it reaches needs Node',()=>{
  const seen=new Set(),used=new Set();
  const visit=file=>{
    if(seen.has(file))return;
    seen.add(file);
    const code=readFileSync(file,'utf8');
    for(const [,name] of code.matchAll(/(?:^\s*(?:import|export)\b[^'"\n]*?\bfrom\s*|^\s*import\s*|\bimport\s*\(\s*)['"]([^'"]+)['"]/gm))
      if(name.startsWith('.'))visit(join(dirname(file),name));else used.add(name);
    assert.ok(!/\brequire\(|\bprocess\.|\bBuffer\b|^await /m.test(code),file);
  };
  visit(join(root,'dist/steps/check.js'));
  assert.deepEqual([...used].filter(name=>name.startsWith('node:')||builtinModules.includes(name)),[]);
  assert.deepEqual([...used].sort(),['yaml','zod']);
});
