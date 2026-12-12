import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm,stat} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

async function workspace(t){
  const dir=await mkdtemp(join(process.cwd(),'.exchange-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const cli=async(...args)=>JSON.parse((await promisify(execFile)(process.execPath,
    [resolve('dist/cli.js'),...args,'--json'],{cwd:dir,env:{...process.env,PASS:'never-export-this'},timeout:20000})).stdout);
  const source='# keep me\nversion: 1\nscenarios:\n  browse:\n    steps:\n      - use: ./shop.yaml\n';
  await writeFile(join(dir,'miniperf.yaml'),source);
  await writeFile(join(dir,'shop.yaml'),'steps:\n  - request: { url: "http://127.0.0.1:1", headers: { X-Auth: "${secret.PASS}" } }\n');
  await writeFile(join(dir,'ignored.txt'),'private');
  await cli('compile');
  return {dir,cli,source};
}
test('local project exchange preserves source and lock, shows file changes and never runs a test',async t=>{
  const {dir,cli,source}=await workspace(t);
  const preview=await cli('project','pack');
  assert.match(preview.revision,/^[0-9a-f]{64}$/);
  assert.deepEqual(preview.bindings.secret,['PASS']);
  assert.deepEqual(preview.assets.map(item=>item.path),['miniperf.lock.yaml','miniperf.yaml','shop.yaml']);
  const packed=await cli('project','pack','--output','bundle.json','--revision',preview.revision);
  assert.equal(packed.revision,preview.revision);
  assert.doesNotMatch(JSON.stringify(packed),/never-export-this|keep me/);
  const show=await cli('project','inspect','bundle.json');
  assert.equal(show.revision,preview.revision);
  await cli('project','unpack','bundle.json','--output','copy','--revision',show.revision);
  assert.equal(await readFile(join(dir,'copy/miniperf.yaml'),'utf8'),source);
  await cli('compile','copy/miniperf.yaml','--frozen');
  await assert.rejects(cli('project','unpack','bundle.json','--output','copy','--revision',show.revision),/exists/);
  await writeFile(join(dir,'miniperf.yaml'),source+'# edited\n');
  const diff=await cli('project','diff','bundle.json');
  assert.deepEqual(diff.changed,['miniperf.yaml']);
  await assert.rejects(cli('project','pack','--output','next.json','--revision',show.revision),/revision/);
  await assert.rejects(stat(join(dir,'next.json')),{code:'ENOENT'});
});
test('unpack rejects corrupt bytes, unsafe names and wrong review identity without publishing files',async t=>{
  const {dir,cli}=await workspace(t);
  const {revision}=await cli('project','pack');
  await cli('project','pack','--output','bundle.json','--revision',revision);
  const original=JSON.parse(await readFile(join(dir,'bundle.json'),'utf8'));
  await assert.rejects(cli('project','unpack','bundle.json','--output','copy','--revision','0'.repeat(64)),/revision/);
  for(const name of ['../leak','C:\\bad','.git/config','shop.yaml','SHOP.yaml','node_modules/pkg/run.js']){
    const altered=structuredClone(original);
    altered.files[name]='Zm9v';
    await writeFile(join(dir,'bad.json'),JSON.stringify(altered));
    await assert.rejects(cli('project','unpack','bad.json','--output','copy','--revision',revision),/bundle|path|revision/);
  }
  await assert.rejects(stat(join(dir,'copy')),{code:'ENOENT'});
  await assert.rejects(stat(join(dir,'leak')),{code:'ENOENT'});
});

test('report reads an existing directory and leaves execution counts untouched',async t=>{
  const {dir,cli}=await workspace(t);
  await writeFile(join(dir,'tiny.yaml'),'scenarios: { private: { steps: [ { assert: true } ] } }');
  await cli('run','tiny.yaml','--output','results');
  const metrics=join(dir,'results','maxoperf-kpis.ldjson');
  const before=await readFile(metrics);
  const report=await cli('project','report','results','--output','report.json');
  assert.equal(report.trusted,false);
  assert.equal(report.provenance,'external');
  assert.equal(report.transaction.passed,1);
  assert.doesNotMatch(JSON.stringify(report),/private/);
  assert.deepEqual(JSON.parse(await readFile(join(dir,'report.json'),'utf8')),report);
  assert.deepEqual(await readFile(metrics),before);
});
