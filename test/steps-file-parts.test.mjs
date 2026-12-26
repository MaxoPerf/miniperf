// tier: unit
// The parts of a steps file that a load run needs, without a run: what a failure does, reserved names, labels and the step events.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stringify} from 'yaml';
import {labelProblems} from '../dist/journey/labels.js';
import {parseProject} from '../dist/journey/project.js';
import {stepEventWriter} from '../dist/journey/step-events.js';

const parse=(execution,rest={})=>parseProject(stringify({version:1,...rest,execution:[{scenario:'shop',...execution}],scenarios:{shop:{steps:[{request:'http://localhost/'}]}}}),'/shop.yaml');

// feature: executionKeys/onFailure
test('onFailure is read in both spellings and refuses another value',()=>{
  for(const key of ['onFailure','on-failure']){
    const got=parse({executor:'http',[key]:'next-transaction'});
    assert.deepEqual(got.problems,[]);
    assert.equal(got.plans[0].onFailure,'next-transaction');
  }
  assert.notEqual(parse({executor:'http'}).plans[0].onFailure,'next-transaction');
  assert.throws(()=>parse({executor:'http',onFailure:'retry'}),/onFailure must be stop or next-transaction/);
});

// feature: errorCodes/reserved_variable
test('a variable with a reserved name is a problem at its line',()=>{
  assert.deepEqual(parse({},{variables:{data:'x'}}).problems.map(problem=>[problem.code,problem.line]),[['reserved_variable',3]]);
  assert.deepEqual(parse({},{variables:{token:'x'}}).problems,[]);
});

// feature: errorCodes/invalid_label
test('a label may name a known variable, never a secret, an unknown dataset or an unknown name',()=>{
  const problems=label=>labelProblems(label,new Set(['order']),new Set(['items']));
  for(const good of ['Order','Order ${order}','Item ${data.items.id}','Round ${iteration.id}'])assert.deepEqual(problems(good),[],good);
  for(const [bad,text] of [['${secret.token}',/cannot hold/],['${data.other.id}',/does not declare/],['${nothing}',/not set anywhere/]]){
    assert.equal(problems(bad).length,1,bad);
    assert.match(problems(bad)[0],text);
  }
});

// feature: cliFlags/step-events
test('the step event file has one JSON line for each event, in order',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'step-events-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'events.jsonl'),writer=stepEventWriter(file);
  const event=state=>({v:1,ts:1,user:'1',iteration:1,transaction:'Pay',step:'1.1',label:'Open',state});
  writer.event(event('started'));
  writer.event(event('passed'));
  await writer.close();
  assert.deepEqual((await readFile(file,'utf8')).trim().split('\n').map(line=>JSON.parse(line).state),['started','passed']);
});
