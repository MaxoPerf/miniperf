// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const exec=promisify(execFile);
const cli=resolve(import.meta.dirname,'../dist/cli.js');
async function fixture(t) {
  const cwd=await mkdtemp(join(tmpdir(),'cli final log '));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const temp=join(cwd,'temporary'),home=join(cwd,'home');
  await Promise.all([mkdir(temp),mkdir(home)]);
  const config={settings:{'artifacts-dir':'out'},cli:{linter:{'lint-and-exit':true}},execution:[{scenario:{script:'unused.jmx'}}]};
  await writeFile(join(cwd,'plan.json'),JSON.stringify(config));
  async function run(...args) {
    try {return {code:0,...await exec(process.execPath,[cli,'-n',...args],{cwd,env:{...process.env,HOME:home,TMPDIR:temp,TEMP:temp,TMP:temp}})};}
    catch (error) {return {code:error.code,stdout:error.stdout,stderr:error.stderr};}
  }
  return {cwd,temp,run};
}

test('the CLI hands a new explicit log to the run and writes its final status there',async t=>{
  const {cwd,run}=await fixture(t);
  const output=await run('-l','early.log','plan.json');
  assert.equal(output.code,0,output.stderr);
  await assert.rejects(readFile(join(cwd,'early.log')),{code:'ENOENT'});
  const final=await readFile(join(cwd,'out','miniperf.log'),'utf8');
  assert.match(final,/INFO miniperf\] miniperf [0-9]+\./);assert.match(final,/DEBUG miniperf\] Loading configuration/);
  assert.match(final,/Artifacts dir:/);assert.match(final,/Done performing with code: 0/);
  const second=await run('-l',join('out','miniperf.log'),'plan.json');
  assert.equal(second.code,0,second.stderr);
  assert.deepEqual((await readdir(join(cwd,'out'))).filter(name=>name.endsWith('.log')),['miniperf.log']);
  const appended=await readFile(join(cwd,'out','miniperf.log'),'utf8');
  assert.equal(appended.match(/Done performing with code: 0/g).length,2);
});

test('the CLI reports a surviving early log before artifacts exist and honors quiet and console-only output',async t=>{
  const {cwd,temp,run}=await fixture(t);
  const first=await run('missing.yml');
  assert.equal(first.code,1);assert.equal(first.stderr,'');
  const path=/Log file: ([^\r\n]+)/.exec(first.stdout)?.[1];
  assert.ok(path && path.startsWith(temp));
  assert.match(await readFile(path,'utf8'),/Done performing with code: 1/);
  const result=await run('-q','-l','early.log','missing.yml');
  assert.equal(result.code,1);assert.doesNotMatch(result.stdout,/Log file:/);
  assert.match(await readFile(join(cwd,'early.log'),'utf8'),/Log file: /);
  const empty=await run('-l','','missing.yml');
  assert.equal(empty.code,1);assert.match(empty.stdout,/Log file: \r?\n/);
  await assert.rejects(readdir(join(cwd,'out')),{code:'ENOENT'});
  const noLog=await run('-l','','plan.json');
  assert.equal(noLog.code,0);
  assert.deepEqual((await readdir(join(cwd,'out'))).filter(name=>name.endsWith('.log')),[]);
});

test('lint errors after log handoff remain in the final file and verbose overrides quiet',async t=>{
  const {cwd,run}=await fixture(t);
  const output=await run('-q','-v','-l','lint.log','-o','execution.0.scenario=unlisted','plan.json');
  assert.equal(output.code,1);assert.equal(output.stderr,'');
  assert.match(output.stdout,/DEBUG miniperf\] Loading configuration/);
  const log=await readFile(join(cwd,'out','miniperf.log'),'utf8');
  assert.match(log,/undefined-scenario execution\.0\.scenario/);
  assert.match(log,/ERROR miniperf\] Errors were found/);
  assert.match(log,/WARNING miniperf\] Done performing with code: 1/);
  await assert.rejects(readFile(join(cwd,'lint.log')),{code:'ENOENT'});
});
