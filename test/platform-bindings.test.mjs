// tier: unit
// The parts of a platform run: its config values and its secrets.
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {parseSecretBindings,takePublicEnv} from '../dist/journey/managed.js';
import {interpolate} from '../dist/journey/variables.js';

const pem='-----BEGIN CERTIFICATE-----\nabc\tdef\n-----END CERTIFICATE-----\n';
const long='N'.repeat(128);

async function fromFile(t,values){
  const dir=await mkdtemp(join(tmpdir(),'platform-bindings-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'env.json');
  await writeFile(file,JSON.stringify(values),{mode:0o600});
  process.env.MAXOPERF_PUBLIC_ENV_FILE=file;
  return takePublicEnv(true);
}

// feature: cliFlags/platform-run
test('config values of a platform run: line breaks, 128-character names and 512 KiB arrive unchanged',async t=>{
  const big=Object.fromEntries(Array.from({length:8},(_,i)=>['B'+i,'x'.repeat(65536)]));
  const values={...big,CERT:pem,[long]:'found'};
  assert.deepEqual(await fromFile(t,values),values);
  for(const bad of [{A:''},{A:'a\0b'},{[long+'N']:'v'},{'a-b':'v'}])
    await assert.rejects(fromFile(t,bad),/Invalid managed public environment/);
});

test('secrets of a platform run: the same names and texts, reviewed runs keep 64 characters',()=>{
  const bytes=Buffer.from(JSON.stringify({CERT:pem,[long]:'found'}));
  assert.deepEqual(parseSecretBindings(bytes,true),{CERT:pem,[long]:'found'});
  assert.throws(()=>parseSecretBindings(bytes),/Invalid managed secret bindings/);
});

test('a step can use a 128-character name',()=>{
  const scope={env:{[long]:'found'},secret:{[long]:pem}};
  assert.equal(interpolate('/a?b=${env.'+long+'}',scope),'/a?b=found');
  assert.equal(interpolate('${secret.'+long+'}',scope),pem);
});
