// tier: e2e
import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runGatlingKo} from './fixtures/gatling-ko.mjs';
import {errorSignature} from '../dist/error-identity.js';

for(const mode of ['default','custom','java-opts','off']) test('native Gatling KO evidence with '+mode+' logging',{
  skip:process.env.MINIPERF_GATLING_PROJECT ? false : 'requires the offline Gatling Maven bundle', timeout:120000,
},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'gatling-ko-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const observed=await runGatlingKo(dir,mode);
  assert.deepEqual(observed.target.map(x=>[x.path,x.status]),[['/pass',200],['/assert',200],['/missing',404],['/binary',503]]);
  assert.deepEqual(observed.sums,{all:4,passed:1});
  assert.equal(observed.nativeBodyLeakedToConsole,false);
  assert.equal(observed.customLoggingDiagnostic,mode==='custom'||mode==='java-opts');
  if(mode!=='default') {assert.deepEqual(observed.evidence,[]);return;}
  assert.deepEqual(observed.evidence.map(x=>[x.label,x.status,x.body,x.availability]),[
    ['assertion',200,'native reply /assert','captured'],['binary',503,null,'unavailable'],['missing',404,'native reply /missing','captured']]);
  assert.equal(observed.roles,9);
  for(const item of observed.evidence) {
    const error=observed.errors.find(x=>x.label===item.label);
    assert.equal(item.message,error.message);assert.equal(item.code,error.code);
    assert.equal(item.key,errorSignature(error.code,error.message));
    assert.deepEqual([item.scenario,item.ref,item.source,item.sampledAtNativeTime,item.duration],['scn-0000000001','checkout','gatling-log',true,null]);
  }
  assert.equal(observed.evidence[0].request,'authored payload');
  assert.equal(observed.evidence[0].auth,'[REDACTED]');
});
