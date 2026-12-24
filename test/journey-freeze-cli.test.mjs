// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {exchangeCommand,previewJourneyBundle} from '../dist/journey/exchange.js';
import {readerEnv} from './helpers-reader.mjs';

// feature: commands/compile commands/project
test('project freeze previews the locked input and writes only the reviewed frozen copy',async t=>{
  const dir=await mkdtemp(join(process.cwd(),'.freeze-cli-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const {env}=await readerEnv(t);
  const cli=(...args)=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),...args],{cwd:dir,timeout:20000,env});
  const file=join(dir,'miniperf.yaml');
  const lock=join(dir,'miniperf.lock.yaml');
  const source=`scenarios:
  browse:
    steps:
      - id: select
        ai:
          mode: compile-on-run
          action: [click]
          instruction: "Click CSS #private-item"
`;
  await writeFile(file,source);
  await cli('compile','--json');
  const before=await readFile(lock,'utf8');
  const initial=await readdir(dir);
  const preview=await cli('project','freeze','--json');
  assert.doesNotMatch(preview.stdout+preview.stderr,/private-item|Click CSS/);
  const report=JSON.parse(preview.stdout);
  assert.match(report.frozenRevision,/^[a-f0-9]{64}$/);
  assert.deepEqual(report,{
    revision:previewJourneyBundle(file).revision,entry:'miniperf.yaml',
    instructions:1,actions:1,frozenRevision:report.frozenRevision
  });
  assert.notEqual(report.frozenRevision,report.revision);
  const args=['project','freeze','miniperf.yaml','--output','copy','--revision'];
  await assert.rejects(cli(...args,report.frozenRevision),/revision/i);
  assert.deepEqual(await readdir(dir),initial);
  const saved=await cli(...args,report.revision);
  assert.doesNotMatch(saved.stdout+saved.stderr,/private-item|Click CSS/);
  assert.deepEqual(JSON.parse(saved.stdout),report);
  const copy=join(dir,'copy','miniperf.yaml');
  assert.equal(previewJourneyBundle(copy).revision,report.frozenRevision);
  await cli('compile',copy,'--frozen','--json');
  assert.equal(await readFile(file,'utf8'),source);
  assert.equal(await readFile(lock,'utf8'),before);
});

// integration feature: cliFlags/only cliFlags/show-source
test('project freeze rejects unrelated, incomplete or ambiguous options before reading the project',async()=>{
  const revision='a'.repeat(64);
  for(const flags of [
    ['--show-source'],['--apply'],['--scenario','one'],['--frozen'],['--workers','2'],
    ['--backup','old'],['--only','flow'],['--restore','old'],['--element','one'],
    ['--output','copy'],['--revision',revision],['--output','copy','--revision','bad'],
    ['--output','copy','--revision',revision,'--revision',revision],
    ['-o','copy','--revision',revision],['other.yaml']
  ]) await assert.rejects(exchangeCommand(['freeze','missing.yaml',...flags]),/miniperf project freeze/);
});
