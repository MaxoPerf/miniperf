// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {checkCompatible,fetchIndex,findIndexEntry,loadCachedIndex} from '../dist/plugin-registry.js';
import {validate} from '../dist/schemas/index.js';

const entry=(over={})=>({name:'checkout-asserts',package:'@acme/checkout-asserts',publisher:'acme',summary:'Assertion hooks for checkout funnels.',
  kinds:['hooks'],capabilities:['results:read'],compatible:'^0.1.0',deprecated:false,...over});
const index=(...plugins)=>({schemaVersion:'1.0.0',generated:'2026-12-20T00:00:00Z',plugins});
const tmp=async t=>{const d=await mkdtemp(join(tmpdir(),'plugin-registry-'));t.after(()=>rm(d,{recursive:true,force:true}));return d;};
const serve=async(t,body)=>{
  const s=createServer((_,res)=>res.end(JSON.stringify(body)));
  await new Promise(r=>s.listen(0,'127.0.0.1',r));t.after(()=>s.close());
  return `http://127.0.0.1:${s.address().port}/index.json`;
};

test('the shipped seed index satisfies its schema',()=>{
  assert.deepEqual(validate('plugin-registry-index','1.0.0',JSON.parse(readFileSync('registry/index.json','utf8'))),[]);
});
test('findIndexEntry matches by catalog name only',()=>{
  const i=index(entry());
  assert.equal(findIndexEntry(i,'checkout-asserts').package,'@acme/checkout-asserts');
  assert.equal(findIndexEntry(i,'nope'),undefined);
});
test('checkCompatible accepts a satisfied range and names both versions on mismatch',()=>{
  checkCompatible(entry(),'0.1.0');
  assert.throws(()=>checkCompatible(entry({compatible:'^2.0.0'}),'0.1.0'),/checkout-asserts.*\^2\.0\.0.*0\.1\.0/s);
  assert.throws(()=>checkCompatible(entry({compatible:'not a range'}),'0.1.0'),/not a range/);
});
test('loadCachedIndex returns undefined when nothing is cached',async t=>{
  assert.equal(await loadCachedIndex(join(await tmp(t),'missing.json')),undefined);
});
test('fetchIndex parses a served index and writes the cache',async t=>{
  const dir=await tmp(t),cache=join(dir,'sub','index.json'),i=index(entry());
  assert.deepEqual(await fetchIndex(await serve(t,i),cache),i);
  assert.deepEqual(JSON.parse(await readFile(cache,'utf8')),i);
  assert.deepEqual(await loadCachedIndex(cache),i);
});
test('fetchIndex rejects a schema-invalid response and leaves the cache untouched',async t=>{
  const cache=join(await tmp(t),'index.json');
  await writeFile(cache,'old');
  await assert.rejects(fetchIndex(await serve(t,{schemaVersion:'1.0.0',plugins:'x'}),cache),/registry index/i);
  assert.equal(await readFile(cache,'utf8'),'old');
});
