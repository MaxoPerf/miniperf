// tier: e2e
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {promisify} from 'node:util';

const command=process.env.MINIPERF_TEST_MOCHA;
const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const lines=async path=>(await readFile(path,'utf8')).trim().split('\n').map(line=>JSON.parse(line));

async function run(t,profile) {
  const dir=await mkdtemp(join(tmpdir(),'mocha-platform-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'suite.js'),"describe('Math',()=>{it('adds two',()=>{});it('adds two badly',()=>{throw new Error('wrong sum')});});");
  await writeFile(join(dir,'config.json'),JSON.stringify({settings:{'artifacts-dir':'out','check-interval':'25ms'},modules:{mocha:{command}},
    execution:[{executor:'mocha',scenario:'m',iterations:2}],scenarios:{m:{script:'suite.js'}}}));
  const env={...process.env};
  if(profile)env.MINIPERF_RESULT_PROFILE='platform';else delete env.MINIPERF_RESULT_PROFILE;
  await promisify(execFile)(process.execPath,[cli,'-n','config.json'],{cwd:dir,env,signal:t.signal,timeout:25000});
  const kpis=(await lines(join(dir,'out','maxoperf-kpis.ldjson'))).filter(row=>row.outcome==='all'&&row.label!=='COMBINED');
  // Two iterations can fall into two seconds, and each second has its own row.
  return {labels:[...new Set(kpis.map(row=>row.label))].sort(),errors:await readFile(join(dir,'out','maxoperf-errors.ldjson'),'utf8')};
}

// feature: executors/mocha
test('mocha results carry the test title and an error code on the platform profile',{skip:!command&&'Set MINIPERF_TEST_MOCHA',timeout:60000},async t=>{
  const on=await run(t,true);
  assert.deepEqual(on.labels,['adds two','adds two badly']);
  assert.match(on.errors,/wrong sum/);
  assert.match(on.errors,/400/);
  const off=await run(t,false);
  assert.deepEqual(off.labels,['Math adds two','Math adds two badly']);
});
