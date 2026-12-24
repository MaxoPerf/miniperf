// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {stringify} from 'yaml';

// TASK-1973 SUBTASK-04: `miniperf doctor` reports one row per provider and per distinct problem.
const providers=['browserstack','lambdatest','browserbase','saucelabs','appium'];
async function doctor(t,env,list){
  const cwd=await mkdtemp(resolve('.doctor-prov-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const scenarios=Object.fromEntries(list.map(([id,ref])=>[id,{browser:{provider:id,credentialsRef:'env:'+ref},steps:[{go:'https://example.com'}]}]));
  await writeFile(join(cwd,'p.yaml'),stringify({version:1,scenarios}));
  const run=promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'doctor','p.yaml','--json'],{cwd,env:{...process.env,PATH:cwd,PLAYWRIGHT_BROWSERS_PATH:cwd,...env},timeout:30000});
  try {return JSON.parse((await run).stdout);} catch(e) {return JSON.parse(e.stdout);}
}
const rows=r=>(r.checks??r).filter(c=>c.name.startsWith('provider:'));

test('I5 doctor lists one distinct row per configured provider',async t=>{
  const found=rows(await doctor(t,{MP_DOC_KEY:'x'},providers.map(id=>[id,'MP_DOC_KEY'])));
  assert.deepEqual(found.map(c=>c.name).sort(),providers.map(id=>'provider:'+id).sort());
  assert.ok(found.every(c=>c.status==='ok'));
});

test('I6 two different misconfigurations stay separate rows and leak no value',async t=>{
  const r=await doctor(t,{MP_DOC_SET:'planted-placeholder-secret'},[['browserstack','MP_DOC_MISSING_A'],['lambdatest','MP_DOC_MISSING_B'],['browserbase','MP_DOC_SET']]);
  const found=rows(r),bad=found.filter(c=>c.status==='error');
  assert.equal(found.length,3);
  assert.equal(bad.length,2);
  assert.ok(bad.some(c=>c.detail.includes('MP_DOC_MISSING_A'))&&bad.some(c=>c.detail.includes('MP_DOC_MISSING_B')));
  assert.ok(!JSON.stringify(r).includes('planted-placeholder-secret'));
});
