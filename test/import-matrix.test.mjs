// tier: integration
// Per-format import matrix (TASK-1956): every registered reader imports a saved native file
// with the network and process spawning disabled.
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import {copyFile,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import net from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {replayFormats} from '@maxoperf/miniperf';
import {replayExecutors} from '../dist/executors/replay.js';

const root=new URL('./fixtures/import-matrix/',import.meta.url);
const matrix=JSON.parse(await readFile(new URL('matrix.json',root),'utf8'));

// Any attempt to reach a target or start an engine fails the import and is recorded.
const forbidden=[];
const deny=what=>()=>{forbidden.push(what);throw Error('forbidden during import: '+what);};
test.before(()=>{
  for(const name of ['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork'])test.mock.method(childProcess,name,deny('child_process.'+name));
  test.mock.method(net.Socket.prototype,'connect',deny('socket connect'));
  test.mock.method(globalThis,'fetch',deny('fetch'));
  syncBuiltinESMExports();
});

async function replay(t,row,body){
  const projectDir=await mkdtemp(join(await realpath(tmpdir()),'import-matrix-'));
  t.after(()=>rm(projectDir,{recursive:true,force:true}));
  if(body===undefined)await copyFile(new URL(row.file,root),join(projectDir,row.file));
  else await writeFile(join(projectDir,row.file),body);
  const events=[];
  const ctx={signal:t.signal,async emit(event){events.push(event);}};
  const reader=await replayExecutors['external-results-loader'].create({projectDir,artifactsDir:projectDir,scenarioId:'matrix',scenarioName:'shop',
    scenario:{'data-file':row.file,'data-format':row.format}},ctx);
  try{
    await reader.prepare?.(ctx);
    await reader.startup?.(ctx);
    while(!await reader.check(ctx))t.signal.throwIfAborted();
  }finally{
    await reader.shutdown?.(ctx);
    await reader.postProcess?.(ctx);
  }
  return events;
}

function totals(events){
  // Saved reports carry host aggregates rather than individual observations.
  // A report repeats each label as outcome segments plus an "all" total and a COMBINED rollup.
  const aggregates=events.filter(event=>event.kind==='replay-aggregate'&&event.row.label!=='COMBINED').map(event=>event.row);
  if(aggregates.length){
    const count=rows=>rows.reduce((n,row)=>n+row.count,0);
    return {samples:count(aggregates.filter(row=>row.outcome==='all')),failed:count(aggregates.filter(row=>row.outcome!=='all'&&row.outcome!=='passed')),
      unclassified:0,labels:[...new Set(aggregates.map(row=>row.label.slice(0,12)))].sort()};
  }
  const samples=events.filter(event=>event.kind==='observation'||event.kind===undefined&&event.label!==undefined);
  const unclassified=events.filter(event=>event.kind==='replay-unclassified');
  const failed=samples.filter(event=>event.outcome!==undefined?event.outcome!=='passed':event.success===false);
  return {samples:samples.length,failed:failed.length,unclassified:unclassified.length,labels:[...new Set(samples.map(event=>event.label))].sort()};
}

test('every registered reader has a saved file in the matrix or a named test',async()=>{
  const {detected,explicit}=replayFormats();
  const covered=new Set(matrix.rows.map(row=>row.format));
  for(const [format,file] of Object.entries(matrix.coveredElsewhere)){
    assert.ok((await readFile(new URL('../'+file,import.meta.url),'utf8')).includes(format),file+' does not exercise '+format);
    covered.add(format);
  }
  assert.deepEqual([...detected,...explicit].filter(format=>!covered.has(format)),[],
    'Register a saved file for each new reader in test/fixtures/import-matrix/matrix.json');
});

// feature: executors/external-results-loader
for(const row of matrix.rows)test(row.format+' imports its saved file offline, repeatably and without doubling',async t=>{
  const first=await replay(t,row);
  assert.deepEqual(totals(first),row.expect);
  assert.deepEqual(totals(await replay(t,row)),row.expect);
  // Negative control: half a file must be rejected or give different totals, never the same success.
  const bytes=await readFile(new URL(row.file,root));
  let half;
  try{half=totals(await replay(t,row,bytes.subarray(0,bytes.length>>1)));}catch{half=undefined;}
  if(half)assert.notDeepEqual(half,row.expect);
  assert.deepEqual(forbidden,[]);
});

test('the published import format page is generated from this matrix',async()=>{
  const {page}=await import('../scripts/import-formats.mjs');
  assert.equal(await readFile('docs/import-formats.md','utf8'),await page(),'run node scripts/import-formats.mjs after building');
});

// Empty output must never read as a successful run with nothing in it (TASK-1956 V2).
for(const row of matrix.rows)test(row.format+' rejects an empty file',async t=>{
  for(const body of ['','\n'])await assert.rejects(replay(t,row,body),Error,JSON.stringify(body));
});
