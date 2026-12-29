// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {copyFile,mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';

test('a timed Playwright run in which no test finishes says so',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'playwright-timed-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const pkg=join(dir,'node_modules','@playwright','test');
  await mkdir(pkg,{recursive:true});
  await writeFile(join(pkg,'package.json'),'{"name":"@playwright/test","exports":{"./cli":"./cli.js"}}');
  // Never finishes a test: it waits for the end of the run's time.
  await writeFile(join(pkg,'cli.js'),'setInterval(()=>{},1000);');
  await copyFile(new URL('../dist/executors/remote/playwright-timed.cjs',import.meta.url),join(dir,'timed.cjs'));
  const failed=await promisify(execFile)(process.execPath,['timed.cjs','500','repeat'],{cwd:dir}).then(()=>assert.fail('passed'),error=>error);
  assert.equal(failed.code,124);
  assert.match(failed.stderr,/No test finished within the time of the run/);
});

test('a timed Playwright run whose tests are all skipped does not blame the time',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'playwright-timed-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const pkg=join(dir,'node_modules','@playwright','test');
  await mkdir(pkg,{recursive:true});
  await writeFile(join(pkg,'package.json'),'{"name":"@playwright/test","exports":{"./cli":"./cli.js"}}');
  const report={errors:[],suites:[{specs:[{tests:[{expectedStatus:'skipped',results:[{status:'skipped',workerIndex:0,startTime:'2026-01-01T00:00:00Z',duration:1}]}]}]}]};
  await writeFile(join(pkg,'cli.js'),`require('node:fs').writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_NAME,${JSON.stringify(JSON.stringify(report))});`);
  await copyFile(new URL('../dist/executors/remote/playwright-timed.cjs',import.meta.url),join(dir,'timed.cjs'));
  const failed=await promisify(execFile)(process.execPath,['timed.cjs','60000','bounded'],{cwd:dir}).then(()=>assert.fail('passed'),error=>error);
  assert.equal(failed.code,124);
  assert.match(failed.stderr,/every selected test was skipped/);
  assert.doesNotMatch(failed.stderr,/time of the run/);
});
