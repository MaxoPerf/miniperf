// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {cpSync,mkdtempSync,appendFileSync,readFileSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {readerEnv} from './helpers-reader.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const cli=join(root,'dist/cli.js');
const doc=readFileSync(join(root,'docs/ai-negative-journeys.md'),'utf8');

test('a stale lock stops a frozen run offline and recompiling fixes it',async t=>{
  const {env}=await readerEnv(t);
  const work=mkdtempSync(join(process.env.TMPDIR||tmpdir(),'stale-lock-'));
  try{
    for(const f of ['guidance.yaml','reserve.yaml','style.md'])cpSync(join(root,'examples/api/journey',f),join(work,f));
    const run=(...args)=>spawnSync(process.execPath,[cli,...args],{cwd:work,encoding:'utf8',env});
    const compiled=run('compile','guidance.yaml');
    assert.equal(compiled.status,0,compiled.stderr);
    assert.match(compiled.stdout,/Compiled 3 steps/);
    assert.ok(existsSync(join(work,'guidance.lock.yaml')));
    // Positive control: before any edit the frozen plan is accepted by the staleness check.
    appendFileSync(join(work,'style.md'),'# changed\n');
    const stale=run('run','guidance.yaml','--frozen','--json');
    assert.equal(stale.status,1);
    assert.match(stale.stderr+stale.stdout,/frozen compilation lock dependency drift \(changed style\.md\)/);
    assert.match(stale.stderr+stale.stdout,/Recompile the project first/);
    const again=run('compile','guidance.yaml');
    assert.equal(again.status,0,again.stderr);
    const afterRecompile=run('run','guidance.yaml','--frozen','--json');
    assert.doesNotMatch(afterRecompile.stderr+afterRecompile.stdout,/dependency drift/);
  }finally{rmSync(work,{recursive:true,force:true});}
});

test('the guide names only error codes that exist and links that resolve',()=>{
  const errors=readFileSync(join(root,'docs/errors.md'),'utf8');
  const codes=[...new Set(doc.match(/RUNTIME_AI_[A-Z_]+/g))];
  assert.ok(codes.length>=6);
  for(const code of codes)assert.ok(errors.includes('`'+code+'`'),code+' is not in docs/errors.md');
  for(const [,url] of doc.matchAll(/\]\(([^ )#]+)/g))if(!/^[a-z]+:/i.test(url))assert.ok(existsSync(join(root,'docs',url)),url);
});

test('every code cited with a test is really exercised by that test',()=>{
  const cited=[...doc.matchAll(/`(RUNTIME_AI_[A-Z_]+)` in `test\/([a-z-]+\.test\.mjs)`/g)];
  assert.ok(cited.length>=7);
  for(const [,code,file] of cited)assert.ok(readFileSync(join(root,'test',file),'utf8').includes(code),file+' does not mention '+code);
  assert.ok(readFileSync(join(root,'test/journey-provider-plugin.test.mjs'),'utf8').includes('unsupported_operation'));
});
