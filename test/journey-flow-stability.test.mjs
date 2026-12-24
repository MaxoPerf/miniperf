// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,mkdir,rm,stat,utimes} from 'node:fs/promises';
import {join} from 'node:path';
import * as sdk from '@maxoperf/miniperf';
import {resolveFlows} from '../dist/journey/flows.js';
import {reader} from './helpers-reader.mjs';

async function fixture(t){
  const root=await mkdtemp(join(process.cwd(),'.stable-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(join(root,'flows'));
  await writeFile(join(root,'miniperf.yaml'),['# keep me','scenarios:','  main: # inline note','    steps: [{use: login}] # trailing',''].join('\n'));
  await writeFile(join(root,'flows/login.yaml'),'steps: [{ai: {instruction: "Click #go", action: act}}]');
  return {root,file:join(root,'miniperf.yaml')};
}

test('repeat pin and compile leave the project and lock files untouched',async t=>{
  const {file}=await fixture(t);
  const signal=new AbortController().signal;
  const first=await sdk.previewFlowSnapshot(file,'main');
  await sdk.pinJourneyFlows(file,'main',first.revision);
  const pinned=await readFile(file,'utf8');
  assert.match(pinned,/# keep me/);assert.match(pinned,/# inline note/);assert.match(pinned,/# trailing/);
  const old=new Date(2020,0,1);
  await utimes(file,old,old);
  const again=await sdk.previewFlowSnapshot(file,'main');
  assert.equal(again.previous,again.snapshot);
  await sdk.pinJourneyFlows(file,'main',again.revision);
  assert.equal((await stat(file)).mtimeMs,old.getTime());
  assert.equal(await readFile(file,'utf8'),pinned);
  await sdk.compileJourney(file,{signal,provider:reader});
  
  const lockPath=(await import('node:fs')).readdirSync(join(file,'..')).find(n=>/lock/.test(n));
  assert.ok(lockPath,'lock written');
  const full=join(file,'..',lockPath);
  await utimes(full,old,old);
  const bytes=await readFile(full,'utf8');
  await sdk.compileJourney(file,{signal,provider:reader});
  assert.equal((await stat(full)).mtimeMs,old.getTime(),'unchanged compile must not rewrite the lock');
  assert.equal(await readFile(full,'utf8'),bytes);
});

test('flow parameters used only inside conditional branches bind per call',async t=>{
  const root=await mkdtemp(join(process.cwd(),'.cond-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(join(root,'flows'));
  await writeFile(join(root,'flows/pick.yaml'),[
    'parameters: {mode: string, name: {type: string, default: guest}}',
    'steps:',
    '  - if: "${mode} == admin"',
    '    then: [{type: {css: "#u", value: "${name}"}}]',
    '    else: [{type: {css: "#u", value: "anonymous"}}]'].join('\n'));
  const a=resolveFlows([{use:'pick',with:{mode:'admin',name:'Ann'}}],root,{});
  const b=resolveFlows([{use:'pick',with:{mode:'user'}}],root,{});
  const text=x=>JSON.stringify(x.steps);
  assert.match(text(a),/"value":"Ann"/);
  assert.match(text(b),/"value":"guest"/);
  assert.match(text(a),/\$\{mode\}|admin/);
  assert.notEqual(text(a),text(b));
  assert.throws(()=>resolveFlows([{use:'pick',with:{name:'x'}}],root,{}),/mode/);
  assert.throws(()=>resolveFlows([{use:'pick',with:{mode:'a',extra:1}}],root,{}),/extra|Unknown|unexpected/i);
});
