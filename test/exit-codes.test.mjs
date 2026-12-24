// tier: e2e
// Walks the CI JSON and exit code guide in docs/terminal.md against the built CLI.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {cp,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const bin=fileURLToPath(new URL('../dist/cli.js',import.meta.url));

test('the documented exit codes and JSON error are what the CLI returns',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'mp-exit-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await cp(fileURLToPath(new URL('../examples/performance/checkout',import.meta.url)),dir,{recursive:true});
  const run=async args=>{
    const result=await promisify(execFile)(process.execPath,[bin,...args],{cwd:dir,timeout:60_000}).catch(error=>error);
    return {code:result.code??0,stdout:result.stdout,all:result.stdout+result.stderr};
  };
  const passed=await run(['-o','settings.artifactsDir=ok','run.yml','-o','reporting=[]']);
  assert.equal(passed.code,0,passed.all);
  const criterion=await run(['-o','settings.artifactsDir=failed','run.yml']);
  assert.equal(criterion.code,3,criterion.all);
  const usage=await run(['run','run.yml','--no-such-flag']);
  assert.equal(usage.code,2,usage.all);
  await writeFile(join(dir,'broken.yaml'),'version: 1\nscenarios:\n  a:\n    steps:\n      - go: http://127.0.0.1:1/\n      - nonsense: true\n');
  const broken=await run(['run','broken.yaml','--json']);
  assert.equal(broken.code,1,broken.all);
  const body=JSON.parse(broken.stdout);
  assert.equal(body.schemaVersion,'1.0.0');
  assert.ok(body.error);
});
