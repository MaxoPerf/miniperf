// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {stringify} from 'yaml';
import {planJourney} from '@maxoperf/miniperf';
import {inferVersion,validate} from '../dist/schemas/index.js';
import {parseProject} from '../dist/journey/project.js';

const project=()=>({
  version:1,
  execution:[{scenario:'books',browser:'chrome',concurrency:3},{scenario:'books',browser:'firefox',concurrency:1}],
  scenarios:{books:{steps:[{go:'https://books.example/'}]}},
});
const plan=value=>parseProject(stringify(value),'demo.yaml').plans;

test('allocate different user counts to the same steps without expanding a browser matrix',async t=>{
  const value=project();
  const cwd=await mkdtemp(join(tmpdir(),'browser-rows-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const file=join(cwd,'books.yaml');
  await writeFile(file,stringify(value));
  const expected=[[['chrome'],3],[['firefox'],1]];
  const sizes=rows=>rows.map(r=>[r.browsers,r.concurrency]);
  assert.deepEqual(sizes(planJourney(file)),expected);
  const cli=promisify(execFile);
  const args=[resolve('dist/cli.js'),'plan',file,'--json'];
  const {stdout}=await cli(process.execPath,args,{cwd});
  assert.deepEqual(sizes(JSON.parse(stdout).scenarios),expected);
  await assert.rejects(cli(process.execPath,[...args,'--browsers','chrome,edge'],{cwd}),/execution.*browser/i);
  assert.throws(()=>planJourney(file,{browsers:['edge']}),/execution.*browser/i);
  assert.equal(inferVersion('journey-project',value),'1.19.0');
  assert.deepEqual(validate('journey-project','1.19.0',value),[]);
  assert.ok(validate('journey-project','1.18.0',value).length);
});

test('reject ambiguous allocations before opening a page and preserve legacy per-browser concurrency',()=>{
  const value=project();
  value.scenarios.books.browsers=['chrome','webkit'];
  assert.throws(()=>plan(value),/execution.*browser/i);
  value.execution=[{scenario:'books',concurrency:3}];
  const [matrix]=plan(value);
  assert.deepEqual(matrix.browsers,['chrome','webkit']);
  assert.equal(matrix.concurrency,3);
  assert.notEqual(inferVersion('journey-project',value),'1.19.0');
  for(const browser of [null,{},[],false,'','unknown']){
    const bad=project();
    bad.execution[0].browser=browser;
    assert.throws(()=>plan(bad));
    assert.ok(validate('journey-project','1.19.0',bad).length);
  }
});

// integration feature: projectKeys/browser executionKeys/browser scenarioKeys/browser
test('one AI lock binds every authored browser choice while changes to user counts preserve it',async t=>{
  const {compileJourney}=await import('@maxoperf/miniperf');
  const root=await mkdtemp(join(tmpdir(),'row-lock-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'shop.yaml');
  const value=project();
  value.scenarios.books.steps=[{ai:'Choose a book'}];
  const save=()=>writeFile(file,stringify(value));
  await save();
  let calls=0;
  await compileJourney(file,{signal:t.signal,compileProvider:{compile:async()=>{
    calls++;
    return [{click:{css:'#book'}}];
  }}});
  assert.equal(calls,1);
  value.execution[0].concurrency=2;
  await save();
  await compileJourney(file,{signal:t.signal,frozen:true});
  value.execution[1].browser='webkit';
  await save();
  await assert.rejects(compileJourney(file,{signal:t.signal,frozen:true}),/stale|drift/i);
});
