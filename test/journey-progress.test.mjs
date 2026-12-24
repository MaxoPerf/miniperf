// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {stringify} from 'yaml';
import {compileJourney} from '@maxoperf/miniperf';
import {reader,readerEnv} from './helpers-reader.mjs';

// feature: cliFlags/progress
test('SDK and CLI explain compile decisions without echoing instructions',async t=>{
  const cwd=await mkdtemp(join(process.cwd(),'.journey-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const file=join(cwd,'miniperf.yaml');
  await writeFile(file,stringify({scenarios:{cart:{steps:[
    {ai:'Click #private'},
    {ai:'Choose order'},
    {ai:{instruction:'Check order',mode:'runtime',action:'assert'}}
  ]}}}));
  const {env,calls}=await readerEnv(t);
  const events=[];
  await compileJourney(file,{signal:new AbortController().signal,onProgress:event=>events.push(event),
    provider:{compile:async()=>{
      assert.equal(events.at(-1)?.decision,'inferring');
      return [{click:{css:'#private'}}];
    }}});
  assert.deepEqual(events.map(e=>e.decision),['inferring','generated','inferring','generated','runtime']);
  assert.doesNotMatch(JSON.stringify(events),/private|Choose|Check/);
  const {stdout,stderr}=await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'compile','--frozen','--progress','--json'],{cwd,env});
  assert.equal(JSON.parse(stdout).steps,3);
  const stream=stderr.trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(stream.map(e=>e.decision),['cached','cached','runtime']);
  assert.deepEqual(stream.map(e=>e.path),['steps[0]','steps[1]','steps[2]']);
  assert.doesNotMatch(stderr,/private|Choose|Check/);
  assert.equal(calls().length,0);
});

test('pinned steps report once in source order among other compilation decisions',async t=>{
  const root=await mkdtemp(join(process.cwd(),'.journey-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'shop.yaml');
  await writeFile(file,stringify({scenarios:{cart:{steps:[
    {ai:'Click #start'},
    {repeat:2,steps:[{ai:{instruction:'Check',mode:'compiled',action:'assert',compiled:{assertTitle:{expected:'Ready'}}}}]},
    {ai:'Click #finish'}
  ]}}}));
  const decisions=[];
  await compileJourney(file,{signal:AbortSignal.timeout(5000),provider:reader,onProgress:event=>decisions.push(event.decision)});
  assert.deepEqual(decisions,['inferring','generated','pinned','inferring','generated']);
});
