// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse} from 'yaml';
import {compileSteps,deterministic} from '../dist/journey/compile.js';

const corpus=parse(readFileSync('test/fixtures/journey-golden.yaml','utf8'));

for(const item of corpus) test(item.id+' '+item.line, async t=>{
  const root=mkdtempSync(join(tmpdir(),'journey-golden-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const file=join(root,'golden.yaml');
  writeFileSync(file,'scenarios: {}');
  const options={file,scenario:'golden',frozen:false,signal:new AbortController().signal};
  let calls=0;
  const provider=async()=>{calls++;return item.reply??item.expect;};
  const steps=[{ai:item.line}];
  const actions=result=>result.flatMap(step=>step.steps??[step]).map(({transaction,id,...action})=>action);
  assert.deepEqual(actions(await compileSteps(steps,{...options,provider})),item.expect);
  // A pause that the line spells out is written without a model.
  const plain=deterministic(item.line);
  assert.equal(calls,plain?.length===1&&'pauseFor' in plain[0]?0:1);
  // The same revision replays frozen with no provider at all.
  assert.deepEqual(actions(await compileSteps(steps,{...options,frozen:true})),item.expect);
});

test('a provider cannot add pacing or invent a timeout the instruction did not ask for', async t=>{
  const root=mkdtempSync(join(tmpdir(),'journey-golden-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const file=join(root,'golden.yaml');
  writeFileSync(file,'scenarios: {}');
  const options={file,scenario:'golden',frozen:false,signal:new AbortController().signal};
  for(const [line,reply] of [
    ['Open the cart',[{pauseFor:'30s'}]],
    ['Wait up to 45 seconds for the results',[{wait:{css:'#results',condition:'visible',timeout:'46s'}}]],
    ['Read 45 rows',[{wait:{css:'#results',condition:'visible',timeout:'45s'}}]],
  ]) await assert.rejects(compileSteps([{ai:line,...(line.startsWith('Read')&&{save:'rows'})}],{...options,provider:async()=>reply}),/invalid or unsafe|expected one storeText action/);
});
