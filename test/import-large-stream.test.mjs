// tier: unit
import assert from 'node:assert/strict';
import fs, {mkdtemp, writeFile, appendFile, realpath, rm, truncate} from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {setImmediate as tick} from 'node:timers/promises';
import {replayExecutors} from '../dist/executors/replay.js';
import {replayFormats} from '@maxoperf/miniperf';

const MiB=1024*1024;
const header='timeStamp,elapsed,label,responseCode,success,responseMessage\n';
const sample='1710000000000,25,"Cart 📚",200,true,';
const row=sample+'x'.repeat(2048)+'\n';

async function fixture(t,shards=[{worker:'west',file:'large'}]){
  const dir=await mkdtemp(join(await realpath(tmpdir()),'mp-stream-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const save=(file,data)=>writeFile(join(dir,file),data);
  await save('index.json',JSON.stringify({version:1,format:'jmeter-csv',shards}));
  const reader=replayExecutors['external-results-loader'].create({projectDir:dir,scenarioId:'shop',
    scenario:{'data-file':'index.json','data-format':'manifest-v1'}});
  t.after(()=>reader.shutdown());
  async function large(){
    await save('large',header);
    const chunk=Buffer.from(row.repeat(512));
    for(let i=0;i<18;i++)await appendFile(join(dir,'large'),chunk);
  }
  return {dir,save,reader,large};
}

// Observe actual descriptor reads without changing their bytes or completion.
function observe(t,file,onRead){
  const open=fs.open;
  const spy=t.mock.method(fs,'open',async(path,...args)=>{
    const fd=await open(path,...args);
    if(path===file){
      const read=fd.read.bind(fd);
      fd.read=async(...params)=>{
        const result=await read(...params);
        await onRead(result);
        return result;
      };
    }
    return fd;
  });
  syncBuiltinESMExports();
  t.after(()=>{spy.mock.restore();syncBuiltinESMExports();});
}

test('large split CSV preserves UTF-8, ordering and backpressure without a whole-file buffer',async t=>{
  const {dir,reader,save,large}=await fixture(t,[
    {worker:'west',files:['large','end'],offsetMs:50},{worker:'east',file:'earlier'},
  ]);
  await large();
  const split=Buffer.from(row);
  const mid=split.indexOf('📚')+2;
  await appendFile(join(dir,'large'),split.subarray(0,mid));
  await save('end',split.subarray(mid));
  await save('earlier',header+row);
  let bytes=0,maxReadBuffer=0;
  observe(t,join(dir,'large'),({bytesRead,buffer})=>{
    bytes+=bytesRead;
    maxReadBuffer=Math.max(maxReadBuffer,buffer.length);
  });
  const blocked=Promise.withResolvers(),ready=Promise.withResolvers();
  let count=0;
  const ctx={signal:t.signal,async emit(event){
    count++;
    assert.equal(event.label,'Cart 📚');
    assert.equal(event.timestamp,1710000000000+(count===1?0:50));
    if(count===1){ready.resolve();await blocked.promise;}
  }};
  const first=reader.check(ctx);
  await Promise.race([ready.promise,first]);
  try{
    await tick();
    assert.equal(count,1);
    assert.ok(bytes>16*MiB);
    assert.ok(maxReadBuffer<=64*1024);
    await save('large','changed after validation');
  }finally{blocked.resolve();}
  assert.equal(await first,false);
  assert.equal(count,256);
  while(!await reader.check(ctx))t.signal.throwIfAborted();
  assert.equal(count,18*512+2);
});

test('cancellation during large input stops reading before the next block and publishes nothing',async t=>{
  const {dir,large,reader}=await fixture(t);
  await large();
  const control=new AbortController();
  let reads=0,events=0;
  observe(t,join(dir,'large'),()=>{if(++reads===5)control.abort();});
  await assert.rejects(reader.check({signal:control.signal,async emit(){events++;}}),{name:'AbortError'});
  assert.equal(reads,5);
  assert.equal(events,0);
});

test('a late malformed record invalidates an otherwise complete large report',async t=>{
  const {dir,large,reader}=await fixture(t);
  await large();
  await appendFile(join(dir,'large'),'1710000000000,25,"private-value');
  let events=0;
  await assert.rejects(reader.check({signal:t.signal,async emit(){events++;}}),/Incomplete CSV/);
  assert.equal(events,0);
});

test('streamed inputs share a finite byte budget distinct from snapshot inputs',async t=>{
  const {manifest}=replayFormats();
  assert.equal(manifest.maxBytes,16*MiB);
  assert.equal(manifest.streaming.maxBytes,4096*MiB);
  assert.equal(manifest.streaming.maxTextRecordBytes,16*MiB);
  assert.equal(manifest.streaming.maxEventBytes,64*MiB);
  assert.deepEqual(manifest.streaming.formats,[
    'jmeter-csv','jmeter-xml','k6-json','k6-csv','ab-tsv','gatling-text','functional-ldjson',
  ]);
  const {dir,save,reader}=await fixture(t,[{worker:'west',files:['large','end']}]);
  await save('large',header);
  await save('end',row);
  await truncate(join(dir,'large'),manifest.streaming.maxBytes);
  await assert.rejects(reader.check({signal:t.signal,async emit(){assert.fail();}}),/oversized/);
});

test('a rotation cannot change an earlier input while another worker streams',async t=>{
  const {dir,save,reader}=await fixture(t,[{worker:'west',file:'first'},{worker:'east',file:'second'}]);
  await save('first',header+row);
  await save('second',header+row);
  observe(t,join(dir,'second'),()=>save('first','changed'));
  await assert.rejects(reader.check({signal:t.signal,async emit(){assert.fail();}}),/changed/);
});

test('one oversized completed record cannot slip through as the last short block',async t=>{
  const {dir,save,reader}=await fixture(t,[{worker:'west',format:'ab-tsv',file:'large'}]);
  await save('large','starttime\tseconds\tctime\tdtime\tttime\twait\n');
  const chunk=Buffer.alloc(MiB,97);
  for(let i=0;i<16;i++)await appendFile(join(dir,'large'),chunk);
  await appendFile(join(dir,'large'),'\t1710000000\t10\t20\t30\t19\n');
  await assert.rejects(reader.check({signal:t.signal,async emit(){assert.fail();}}),/record exceeds 16 MiB/);
});

test('large fields cannot accumulate unbounded normalized event payloads',async t=>{
  const {dir,save,reader}=await fixture(t);
  await save('large',header);
  const bytes=Buffer.from(('1710000000000,25,'+'\u0001'.repeat(12288)+',200,true,OK\n').repeat(64));
  for(let i=0;i<16;i++)await appendFile(join(dir,'large'),bytes);
  await assert.rejects(reader.check({signal:t.signal,async emit(){assert.fail();}}),/events exceed 64 MiB/);
});

test('cancellation at the end of a full batch is reported to that check',async t=>{
  const {save,reader}=await fixture(t);
  await save('large',header+row.repeat(257));
  const control=new AbortController();
  let count=0;
  await assert.rejects(reader.check({signal:control.signal,async emit(){
    if(++count===256)control.abort();
  }}),{name:'AbortError'});
  assert.equal(count,256);
});

test('split and single CSV agree across quoted newlines, escapes and exact block boundaries',async t=>{
  const {reader,save}=await fixture(t,[
    {worker:'first',file:'one'},
    {worker:'second',format:'jmeter-csv',files:['two','three']},
  ]);
  const start=header+'1710000000000,25,"Cart ""one"",\n📚",503,false,"';
  const suffix='"\n';
  const message='x'.repeat(65536-Buffer.byteLength(start+suffix));
  const body=Buffer.from(start+message+suffix);
  const mid=body.indexOf('""')+1;
  await save('one',body);
  await save('two',body.subarray(0,mid));
  await save('three',body.subarray(mid));
  const events=[];
  assert.equal(await reader.check({signal:t.signal,async emit(event){events.push(event);}}),true);
  assert.deepEqual(events.map(event=>event.workerId),['first','second']);
  for(const event of events){
    assert.equal(event.label,'Cart "one",\n📚');
    assert.equal(event.error.message,message);
    assert.equal(event.failureObserved,true);
  }
});
