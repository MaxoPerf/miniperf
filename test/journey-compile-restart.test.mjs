// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {stringify} from 'yaml';
import {compileJourney} from '@maxoperf/miniperf';

test('a restarted compile publishes nothing from the interrupted run and ignores its late reply',async t=>{
  const root=await mkdtemp(join(tmpdir(),'compile-restart-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'shop.yaml'),lockFile=join(root,'shop.lock.yaml');
  const source=steps=>writeFile(file,stringify({scenarios:{shop:{steps}}}));
  const asked=[];
  const provider={compile:async instruction=>{asked.push(instruction.split('\n').pop());return [{click:{css:'#'+instruction.split('\n').pop().split(' ')[1]}}];}};
  // The provider answers the second line only after the run was interrupted.
  const interrupted=async()=>{
    const stop=new AbortController();
    await assert.rejects(compileJourney(file,{signal:stop.signal,provider:{compile:async instruction=>{
      if(instruction.endsWith('Click pay'))stop.abort(Error('interrupted'));
      return [{click:{css:'#late'}}];
    }}}),/interrupted/);
  };

  await source([{ai:'Click cart'},{ai:'Click pay'}]);
  await interrupted();
  assert.equal(existsSync(lockFile),false);

  await source([{ai:'Click cart'}]);
  await compileJourney(file,{signal:t.signal,provider});
  const reviewed=await readFile(lockFile,'utf8');
  await source([{ai:'Click cart'},{ai:'Click pay'}]);
  await interrupted();
  assert.equal(await readFile(lockFile,'utf8'),reviewed);

  asked.length=0;
  await compileJourney(file,{signal:t.signal,provider});
  assert.deepEqual(asked,['Click pay']);
  const restarted=await readFile(lockFile,'utf8');
  assert.ok(restarted.includes('#pay')&&!restarted.includes('#late'));
  await compileJourney(file,{signal:t.signal,frozen:true});
});
