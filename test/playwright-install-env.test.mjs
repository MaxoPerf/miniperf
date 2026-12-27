// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chmod,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {installPlaywrightBrowsers} from '../dist/executors/functional/browser-names.js';
import {playwrightInstallEnv} from '../dist/installers/runtimes.js';

test('the install environment keeps every variable and stops Playwright from removing other versions browsers',()=>{
  const env={A:'1'};
  assert.deepEqual(playwrightInstallEnv(env),{A:'1',PLAYWRIGHT_SKIP_BROWSER_GC:'1'});
  assert.deepEqual(env,{A:'1'});
});

test('the project playwright command runs with the variable set',async t=>{
  if(process.platform==='win32')return t.skip('shell script program');
  const dir=await mkdtemp(join(tmpdir(),'playwright-env-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const command=join(dir,'playwright');
  await writeFile(command,'#!/bin/sh\nprintf "%s" "$PLAYWRIGHT_SKIP_BROWSER_GC" > "$(dirname "$0")/seen.txt"\n');
  await chmod(command,0o755);
  await installPlaywrightBrowsers(command,dir,{...process.env,MINIPERF_DISABLE_DOWNLOADS:''});
  assert.equal(await readFile(join(dir,'seen.txt'),'utf8'),'1');
});
