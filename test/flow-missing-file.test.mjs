// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,mkdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// feature: stepActions/use
test('a missing flow is named by its project path, with or without a flows folder',async t=>{
  const root=await mkdtemp(join(tmpdir(),'miniperf-flow-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(join(root,'shop.yaml'),'version: 1\nexecution: [{scenario: shop, executor: http}]\nscenarios:\n  shop:\n    steps:\n      - use: login\n');
  const check=command=>new Promise(done=>execFile(process.execPath,[new URL('../dist/cli.js',import.meta.url).pathname,command,'shop.yaml'],{cwd:root},
    (error,stdout,stderr)=>done({code:error?.code??0,text:stdout+stderr})));
  for(const folder of [false,true]){
    if(folder)await mkdir(join(root,'flows'));
    for(const command of ['check','plan']){
      const {code,text}=await check(command);
      assert.notEqual(code,0);
      assert.match(text,/Missing file flows\/login\.yaml/);
      assert.doesNotMatch(text,/ENOENT|lstat/);
      assert.ok(!text.includes(join(root,'flows')));
    }
  }
});
