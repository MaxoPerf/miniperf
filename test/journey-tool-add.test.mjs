// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

async function add(t,...args){
  const cwd=await mkdtemp(resolve('.tool-add-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const project='scenarios:\n  shop:\n    steps: []\n';
  await writeFile(join(cwd,'miniperf.yaml'),project);
  await writeFile(join(cwd,'helpers.py'),'def total():\n    return 1\n');
  const {stdout}=await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),
    'project','tools','add','helpers','--function','total','--json',...args],{cwd,timeout:15000});
  assert.equal(await readFile(join(cwd,'miniperf.yaml'),'utf8'),project,'a preview must not write');
  return JSON.parse(stdout).declaration;
}

// feature: cliFlags/python
test('project tools add --python declares the Python file as the tool source',async t=>{
  assert.equal((await add(t,'--python','helpers.py')).python,'helpers.py');
});

// feature: cliFlags/command
test('project tools add --command declares a command tool',async t=>{
  assert.equal((await add(t,'--command','node')).command,'node');
});

// feature: cliFlags/arg
test('project tools add repeats --arg into the command argument list in order',async t=>{
  assert.deepEqual((await add(t,'--command','node','--arg','server.mjs','--arg','stdio')).args,['server.mjs','stdio']);
});
