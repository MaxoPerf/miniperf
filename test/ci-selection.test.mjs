// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,writeFileSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {selectCiFiles} from '../dist/journey/ci.js';

const http=url=>`version: 1\nscenarios:\n  s:\n    steps:\n      - request: {url: ${url}, status: 200}\n`;
const upload=`version: 1\nbrowser: {name: chrome}\nscenarios:\n  s:\n    steps:\n      - go: http://127.0.0.1:1/\n      - upload: {css: "#f", file: data.txt}\n`;

function repo(t){
  const root=mkdtempSync(join(process.env.TMPDIR||tmpdir(),'ci-select-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',['-c','user.name=t','-c','user.email=t@example.test',...args],{cwd:root,stdio:'pipe'});
  git('init','-q','-b','main');
  writeFileSync(join(root,'a.yaml'),upload);
  writeFileSync(join(root,'b.yaml'),http('http://127.0.0.1:1/b'));
  writeFileSync(join(root,'data.txt'),'one\n');
  git('add','.');git('commit','-qm','base');
  const commit=(file,text)=>{writeFileSync(join(root,file),text);git('add','.');git('commit','-qm','change '+file);};
  return {root,commit};
}

// feature: cliFlags/since, cliFlags/tests
test('a change inside one project dependency set selects only that project',async t=>{
  const {root,commit}=repo(t);
  commit('data.txt','two\n');
  const s=await selectCiFiles({root,tests:'*.yaml',since:'HEAD~1'});
  assert.deepEqual(s.selected,['a.yaml']);
  assert.deepEqual(s.skipped.map(x=>x.file),['b.yaml']);
  assert.match(s.skipped[0].reason,/HEAD~1/);
  assert.equal(s.fullRun,false);
});

test('an unattributable changed path forces a full run and is named in the reason',async t=>{
  const {root,commit}=repo(t);
  mkdirSync(join(root,'ops'));
  commit('ops/build.toml','x=1\n');
  const s=await selectCiFiles({root,tests:'*.yaml',since:'HEAD~1'});
  assert.deepEqual(s.selected,['a.yaml','b.yaml']);
  assert.equal(s.fullRun,true);
  assert.match(s.reason,/ops\/build\.toml/);
});

test('without --since every project is selected and the shape matches a forced full run',async t=>{
  const {root}=repo(t);
  const s=await selectCiFiles({root,tests:'*.yaml'});
  assert.deepEqual(s,{selected:['a.yaml','b.yaml'],skipped:[],fullRun:true,reason:'no --since given'});
});

test('ci state under .miniperf and lock files are never discovered as projects',async t=>{
  const {root}=repo(t);
  mkdirSync(join(root,'.miniperf'));
  writeFileSync(join(root,'.miniperf','ci-baseline.yaml'),http('http://127.0.0.1:1/x'));
  writeFileSync(join(root,'b.lock.yaml'),http('http://127.0.0.1:1/b'));
  const s=await selectCiFiles({root,tests:'**/*.yaml'});
  assert.deepEqual(s.selected,['a.yaml','b.yaml']);
});
