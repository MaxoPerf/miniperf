// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {copyFile,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';

const exec=promisify(execFile);
const cli=resolve(import.meta.dirname,'../../../dist/cli.js');

test('the Git library example installs at a pinned commit, runs and fails on a wrong greeting',async t=>{
  const root=await mkdtemp(join(tmpdir(),'git-library-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const repo=join(root,'repo'),project=join(root,'project');
  await mkdir(join(repo,'library'),{recursive:true});
  await mkdir(project);
  await copyFile(join(import.meta.dirname,'library/login.mjs'),join(repo,'library/login.mjs'));
  const git=async(...args)=>(await exec('git',['-C',repo,'-c','user.name=fixture','-c','user.email=fixture@example.test',...args])).stdout.trim();
  await git('init','-q');await git('add','-A');await git('commit','-qm','one');
  // The README block is the test that runs, so the published text cannot drift.
  const yaml=(await readFile(join(import.meta.dirname,'README.md'),'utf8')).split('Save this as `run.yaml`.')[1].split('```yaml\n')[1].split('```')[0];
  // The tool is bound only after the library exists.
  await writeFile(join(project,'miniperf.yaml'),'scenarios: {}\n');
  const miniperf=args=>exec(process.execPath,[cli,...args],{cwd:project,timeout:60000,env:{...process.env,MAXOPERF_API_KEY:''}});
  const select=['project','add-library','auth','--git','file://'+repo,'--commit',await git('rev-parse','HEAD'),'--path','library','--json'];
  const preview=JSON.parse((await miniperf(select)).stdout);
  await miniperf([...select,'--apply','--revision',preview.revision]);
  await writeFile(join(project,'run.yaml'),yaml);
  await miniperf(['run','run.yaml','--trust-tools','--json']);
  await writeFile(join(project,'run.yaml'),yaml.replace("'hello ada'","'hello bob'"));
  await assert.rejects(miniperf(['run','run.yaml','--trust-tools','--json']),error=>error.code!==0);
});
