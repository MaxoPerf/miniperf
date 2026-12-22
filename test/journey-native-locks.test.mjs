import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cpSync,mkdtempSync,readFileSync,rmSync,writeFileSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse,stringify} from 'yaml';
import {compileJourney} from '../dist/journey/api.js';

// Locks written by the published 0.1.1 and 0.1.15 packages for every sentence form those versions read without AI.
const fixtures=new URL('fixtures/native-locks/',import.meta.url);
function copy(t,name){
  const dir=mkdtempSync(join(tmpdir(),'native-locks-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  cpSync(new URL(name+'/',fixtures),dir,{recursive:true});
  return {file:join(dir,'shop.yaml'),lock:join(dir,'shop.lock.yaml')};
}

// feature: compile/replay
test('old native locks replay without a provider, frozen or not, and stay byte for byte',async t=>{
  for(const name of readdirSync(fixtures))for(const frozen of [true,false]){
    const {file,lock}=copy(t,name),before=readFileSync(lock,'utf8');
    await compileJourney(file,{signal:t.signal,frozen});
    assert.equal(readFileSync(lock,'utf8'),before,name+' frozen='+frozen);
  }
});
