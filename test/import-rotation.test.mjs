// tier: unit
import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,realpath,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readShards} from '../dist/executors/import-shards.js';
import {replayFormats} from '../dist/executors/import-snapshot.js';

test('manifest discovery describes split reports and directory bounds',()=>{
  const {manifest}=replayFormats();
  assert.deepEqual(manifest.sources,['file','files','pattern']);
  assert.equal(manifest.maxParts,256);
  assert.equal(manifest.maxDirectoryEntries,4096);
});

test('a late segment appearing while a different worker loads invalidates the whole snapshot',async t=>{
  const dir=await mkdtemp(join(await realpath(tmpdir()),'late-part-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const save=(name,data)=>writeFile(join(dir,name),data);
  await save('index.json',JSON.stringify({version:1,format:'k6-json',shards:[
    {worker:'first',pattern:'part-*.log'},{worker:'second',file:'last'},
  ]}));
  await save('part-01.log','first');
  await save('last',Buffer.alloc(1024*1024));
  const {signal}=new AbortController();
  const fs=(await import('node:fs/promises')).default;
  const {syncBuiltinESMExports}=await import('node:module');
  const open=fs.open;
  const spy=t.mock.method(fs,'open',async(path,...args)=>{
    if(path===join(dir,'last'))await save('part-02.log','second');
    return open(path,...args);
  });
  syncBuiltinESMExports();
  t.after(()=>{spy.mock.restore();syncBuiltinESMExports();});
  await assert.rejects(readShards(dir,'index.json',signal),/changed/);

});

test('directory limit counts unrelated entries and aborts even if the wanted part exists',async t=>{
  const dir=await mkdtemp(join(await realpath(tmpdir()),'scan-limit-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'index.json'),JSON.stringify({
    version:1,format:'k6-json',shards:[{worker:'west',pattern:'part-*.log'}],
  }));
  await writeFile(join(dir,'part-1.log'),'bytes');
  for(let i=0;i<4094;i+=64){
    await Promise.all(Array.from({length:Math.min(4094-i,64)},(_,j)=>
      writeFile(join(dir,'other-'+(i+j)),'')));
  }
  assert.equal((await readShards(dir,'index.json',t.signal))[0].data.toString(),'bytes');
  await writeFile(join(dir,'unrelated'),'');
  await assert.rejects(readShards(dir,'index.json',t.signal),/4096 entries/);
});
