// tier: unit
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {readShards} from '../dist/executors/import-shards.js';
import {replayExecutors} from '../dist/executors/replay.js';

const epoch=1710000000000;
const json=JSON.stringify({kind:'request',label:'Books 📚',timestampMs:epoch,elapsedMs:12.5,
  outcome:'passed',code:'200',message:'',status:200})+'\r\n';
const jtl='timeStamp,elapsed,label,responseCode,success,responseMessage\r\n'+
  epoch+',25,Cart,200,true,"first line,\r\nsecond ""line"""\r\n'+
  (epoch+500)+',30,Pay,200,true,OK';

async function fixture(t){
  const projectDir=await mkdtemp(join(await realpath(tmpdir()),'mp-parts-'));
  t.after(()=>rm(projectDir,{recursive:true,force:true}));
  const file='reports/index.json';
  await mkdir(join(projectDir,'reports'));
  const save=(name,body)=>writeFile(join(projectDir,'reports',name),body);
  const manifest=shards=>save('index.json',JSON.stringify({version:1,format:'locust-requests',shards}));
  const read=()=>readShards(projectDir,file,t.signal);
  const events=[];
  const ctx={signal:t.signal,async emit(row){events.push(row);}};
  async function replay(){
    const reader=await replayExecutors['external-results-loader'].create({
      projectDir,scenarioId:'cart-1',scenarioName:'shop',
      scenario:{'data-file':file,'data-format':'manifest-v1'},
    },ctx);
    try{
      while(!await reader.check(ctx))t.signal.throwIfAborted();
    }finally{
      await reader.shutdown(ctx);
    }
    return events.splice(0);
  }
  return {save,manifest,read,replay,events};
}

for(const [format,text,cuts,labels] of [
  ['locust-requests',json+json,[Buffer.byteLength(json.split('📚')[0])+2,Buffer.byteLength(json)-1],['Books 📚','Books 📚']],
  ['jmeter-csv',jtl,[jtl.indexOf('first line')+3,jtl.indexOf('\r\nsecond')+1],['Cart','Pay']],
]){
  test(format+' reassembles ordered bytes before decoding records or applying worker offsets',async t=>{
    const {save,manifest,read,replay}=await fixture(t);
    const worker={worker:'west',format,'offset-ms':100};
    const bytes=Buffer.from(text);
    await save('whole',bytes);
    await manifest([{...worker,file:'whole'}]);
    const original=await replay();
    assert.deepEqual(original.map(row=>row.label),labels);
    assert.equal(original[0].timestampMs,epoch+100);
    const files=['z','a','m'];
    for(const [i,name] of files.entries())await save(name,bytes.subarray(i?cuts[i-1]:0,cuts[i]));
    await manifest([{...worker,files}]);
    assert.deepEqual(await read(),[{worker:'west',format,offsetMs:100,data:bytes}]);
    // The JTL criteria reader attaches a run-specific source UUID via a
    // private symbol. Compare every public event field, including worker IDs.
    const fields=row=>Object.fromEntries(Object.entries(row));
    assert.deepEqual((await replay()).map(fields),original.map(fields));
  });
}

test('invalid later segments expose no payload, path or earlier observations',async t=>{
  const {save,manifest,replay,events}=await fixture(t);
  await save('whole',json);
  await save('initial',json.repeat(300));
  await manifest([{worker:'east',file:'whole'},{worker:'west',files:['initial','private-path']}]);
  await assert.rejects(replay(),error=>!error.message.includes('private-path'));
  assert.deepEqual(events,[]);
  await save('private-path','{"private-value":');
  await assert.rejects(replay(),error=>{
    assert.match(error.message,/Locust JSON on line 301/);
    assert.doesNotMatch(error.message,/private-/);
    return true;
  });
  assert.deepEqual(events,[]);
});

test('one worker owns each part and cannot be declared again',async t=>{
  const {save,manifest,replay,events}=await fixture(t);
  for(const name of ['one','two','three','four'])await save(name,json);
  const west={worker:'west',files:['one','two']};
  await manifest([west,{worker:'west',files:['three','four']}]);
  await assert.rejects(replay(),/unique.*worker/i);
  for(const other of [{file:'./two'},{files:['three','./one']}]){
    await manifest([west,{worker:'east',...other}]);
    await assert.rejects(replay(),/duplicate.*path/i);
  }
  assert.deepEqual(events,[]);
});
