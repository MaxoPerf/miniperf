import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {gzipSync} from 'node:zlib';
import {nativeReportFormats,readNativeReport} from '../dist/executors/import-snapshot.js';
import {replayExecutors} from '../dist/executors/replay.js';

// Matrix-wide hostile-input suite (TASK-1956 AC6/V2): every native reader
// must either reject or ignore hostile input, never leak a local file, never
// hang and never throw a non-Error.
const secret='TOP-SECRET-SENTINEL-4f1c';
const leaks=value=>JSON.stringify(value,(_,v)=>typeof v==='bigint'?String(v):v).includes(secret);

function drain(format,data){
  const started=Date.now();
  const events=[];
  try{for(const e of readNativeReport(format,data,'scenario-1'))events.push(e);}
  catch(error){assert.ok(error instanceof Error,`${format}: thrown value must be an Error`);}
  assert.ok(Date.now()-started<10_000,`${format}: hostile input must not stall the reader`);
  return events;
}

const hostile=(file)=>({
  xxe:`<?xml version="1.0"?><!DOCTYPE r [<!ENTITY x SYSTEM "file://${file}">]><testsuites><testsuite name="&x;" tests="1"><testcase name="&x;" classname="&x;" time="1"/></testsuite></testsuites>`,
  xxeJson:JSON.stringify({name:`file://${file}`,path:file,url:file,'$ref':file}),
  gzipBomb:gzipSync(Buffer.alloc(64*1024*1024,0x41)),
  nulls:Buffer.alloc(4096,0),
  deep:'['.repeat(50_000)+']'.repeat(50_000),
  longLine:'x'.repeat(8*1024*1024),
});

test('leak detector fires on a payload containing the sentinel',()=>{
  assert.equal(leaks([{label:`prefix ${secret}`}]),true);
  assert.equal(leaks([{label:'clean'}]),false);
});

test('every native reader survives hostile input without leaking a local file',async t=>{
  const cwd=await mkdtemp(join(tmpdir(),'hostile-matrix-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const file=join(cwd,'secret.txt');
  await writeFile(file,secret);
  assert.ok(nativeReportFormats.length>=20,'matrix must cover every registered native format');
  for(const format of nativeReportFormats){
    for(const [name,payload] of Object.entries(hostile(file))){
      const events=drain(format,Buffer.isBuffer(payload)?payload:Buffer.from(payload));
      assert.equal(leaks(events),false,`${format}/${name} leaked a local file through the reader`);
    }
  }
});

test('XML readers reject DTD and entity declarations instead of expanding them',async t=>{
  const cwd=await mkdtemp(join(tmpdir(),'hostile-xml-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const file=join(cwd,'secret.txt');
  await writeFile(file,secret);
  const payload=Buffer.from(hostile(file).xxe);
  for(const format of ['junit-xml','nunit-xml','xunit-xml','trx','robot-xml']){
    assert.throws(()=>[...readNativeReport(format,payload,'scenario-1')],Error,`${format} must reject DOCTYPE/ENTITY`);
  }
});

test('manifest shards cannot escape the results directory',async t=>{
  const cwd=await mkdtemp(join(tmpdir(),'hostile-manifest-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const projectDir=join(cwd,'project');
  await mkdir(join(projectDir,'results'),{recursive:true});
  const outside=join(cwd,'outside.jsonl');
  await writeFile(outside,JSON.stringify({kind:'request',label:secret,timestampMs:1710000000000,elapsedMs:1,outcome:'passed',code:'200',message:secret,users:1,status:200}));
  for(const escape of ['../../outside.jsonl',outside,'results/../../outside.jsonl']){
    await writeFile(join(projectDir,'results','index.json'),JSON.stringify({version:1,shards:[{worker:'w',format:'locust-requests',file:escape}]}));
    const events=[];
    const context={signal:t.signal,async emit(row){events.push(row);}};
    await assert.rejects(async()=>{
      const reader=await replayExecutors['external-results-loader'].create({
        scenarioId:'s',scenarioName:'s',projectDir,
        scenario:{'data-file':'results/index.json','data-format':'manifest-v1'},
      },context);
      try{
        await reader.prepare?.(context);
        await reader.startup?.(context);
        while(!await reader.check(context))context.signal.throwIfAborted();
      }finally{await reader.shutdown?.(context);}
    },Error,`shard path ${escape} must be rejected`);
    assert.equal(leaks(events),false,`shard path ${escape} leaked an outside file`);
  }
});
