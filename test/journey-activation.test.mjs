// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm,stat} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {parse} from 'yaml';
import * as sdk from '../dist/index.js';

async function setup(t){
  const dir=await mkdtemp(join(process.cwd(),'.activate-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const cli=async(...args)=>JSON.parse((await promisify(execFile)(process.execPath,
    [resolve('dist/cli.js'),'project','activate',...args,'--json'],{cwd:dir,timeout:20000})).stdout);
  const file=join(dir,'miniperf.yaml'),lock=join(dir,'miniperf.lock.yaml'),archive=join(dir,'first.json');
  const source='# keep this comment\nscenarios:\n  browse:\n    steps:\n      - {id: select, ai: Choose a book}\n  cart:\n    steps:\n      - {id: add, ai: Add my book}\n';
  await writeFile(file,source);
  let calls=0;
  const compile=async(name,options={})=>sdk.compileJourney(file,{signal:AbortSignal.timeout(10000),providerId:name,
    compileProvider:{compile:async()=>{calls++;return [{click:{css:'#private-'+name}}];}},...options});
  await compile('original');
  const first=sdk.previewJourneyBundle(file);
  await sdk.packJourney(file,archive,first.revision);
  await rm(lock);
  await compile('revised');
  return {cli,file,lock,dir,archive,source,compile,calls:()=>calls,first};
}

// feature: cliFlags/scenario
test('preview, activate one scenario, verify its backup and roll back without inference',async t=>{
  const {cli,file,lock,dir,archive,source,calls}=await setup(t);
  const before=await readFile(lock,'utf8');
  const original=sdk.previewJourneyBundle(file);
  const args=['first.json','--scenario','browse'];
  const preview=await cli(...args);
  assert.equal(preview.local,original.revision);
  assert.equal(preview.changes.length,1);
  assert.equal(preview.changes[0].id,'select');
  assert.equal(preview.changes[0].scenario,'browse');
  assert.doesNotMatch(JSON.stringify(preview),/private-|Choose a book/);
  assert.deepEqual(preview,await sdk.compareJourneyCompilation(file,archive,{scenario:'browse'}));
  const details=await cli(...args,'--show-source');
  assert.match(JSON.stringify(details),/#private-original/);
  assert.match(JSON.stringify(details),/#private-revised/);
  assert.equal(details.revision,preview.revision);
  assert.equal(await readFile(lock,'utf8'),before);
  await assert.rejects(cli(...args,'--apply','--revision',preview.revision),/backup/);
  await assert.rejects(cli('first.json','--apply','--revision',preview.revision,'--backup','backup.json'),/revision/);
  await assert.rejects(stat(join(dir,'backup.json')),{code:'ENOENT'});
  const applied=await cli(...args,'--apply','--revision',preview.revision,'--backup','backup.json');
  assert.equal(applied.active,sdk.previewJourneyBundle(file).revision);
  assert.equal((await sdk.inspectJourneyBundle(join(dir,'backup.json'))).revision,original.revision);
  const current=parse(await readFile(lock,'utf8')).scenarios;
  assert.equal(current.browse.steps[0].provider,'original');
  assert.equal(current.cart.steps[0].provider,'revised');
  await sdk.compileJourney(file,{signal:AbortSignal.timeout(10000),frozen:true});
  const restore=await sdk.compareJourneyCompilation(file,join(dir,'backup.json'));
  await sdk.activateJourneyCompilation(file,join(dir,'backup.json'),{revision:restore.revision,backup:join(dir,'next.json')});
  assert.equal(await readFile(lock,'utf8'),before);
  assert.equal(await readFile(file,'utf8'),source);
  assert.equal(calls(),4);
});
// feature: cliFlags/backup
test('refuse stale review, backup collision, partial drafts and source mismatch before replacing a lock',async t=>{
  const {cli,file,lock,dir,source,compile}=await setup(t);
  const before=await readFile(lock,'utf8');
  const {revision}=await cli('first.json');
  const apply=['--apply','--revision',revision,'--backup'];
  await assert.rejects(cli('first.json',...apply,'first.json'),/already exists/);
  await assert.rejects(cli('first.json','--scenario','unknown'),/scenario/i);
  await writeFile(file,source+'# edited\n');
  await assert.rejects(cli('first.json',...apply,'old.json'),/revision/);
  await writeFile(file,source.replace('Choose a book','Choose another book'));
  await assert.rejects(cli('first.json'),/stale|incompatible/i);
  assert.equal(await readFile(lock,'utf8'),before);
  await assert.rejects(stat(join(dir,'old.json')),{code:'ENOENT'});
  await writeFile(file,source.replace('  cart:', '      - {ai: Pick a second book}\n  cart:'));
  await compile('partial',{scenario:'browse',until:'select'});
  const partial=sdk.previewJourneyBundle(file);
  await sdk.packJourney(file,join(dir,'partial.json'),partial.revision);
  await assert.rejects(cli('partial.json'),/stale|partial/);
});
