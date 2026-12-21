import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cp,mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// TASK-2019 AC6: every UNCERTAIN producer site in src/ is registered with the test that proves both sides.
// Counts are compared per file:marker, so a second site in a registered file is red too.
const markers=["'UncertainError'",'"UncertainError"',"'UNCERTAIN'","_UNCERTAIN'",'uncertain:true',':{uncertain',"'uncertain'"];
const browser='test/journey-uncertain-browser.test.mjs',runtime='test/journey-runtime.test.mjs',producers='test/journey-uncertain-producers.test.mjs';
const sites=(id,test,file,counts)=>Object.entries(counts).map(([marker,count])=>({id,file,marker,count,test}));
const registry=[
  ...sites('P1',browser,'src/journey/browser.ts',{"'UncertainError'":1}),
  ...sites('P2',runtime,'src/journey/runtime.ts',{"_UNCERTAIN'":4,"'uncertain'":4}),
  ...sites('P3',producers,'src/journey/runtime-step.ts',{"'UncertainError'":1,"_UNCERTAIN'":2}),
  ...sites('P3',producers,'src/journey/broker.ts',{"_UNCERTAIN'":8,"'uncertain'":1}),
  ...sites('P3',producers,'src/journey/api-runtime.ts',{"_UNCERTAIN'":2,"'uncertain'":1}),
  ...sites('P4',producers,'src/journey/tools.ts',{"'UncertainError'":2,'uncertain:true':1}),
  ...sites('P5',producers,'src/journey/http.ts',{"'UncertainError'":1}),
  ...sites('P6',producers,'src/journey/protocols.ts',{"'UncertainError'":1}),
  ...sites('P7',producers,'src/journey/engine.ts',{"'UncertainError'":1,"_UNCERTAIN'":2,"'uncertain'":1}),
  ...sites('P8',producers,'src/journey/native-journey.ts',{"'UNCERTAIN'":1}),
  ...sites('P9',producers,'src/connect.ts',{"'uncertain'":2}),
  ...sites('P10',producers,'src/journey/outcomes.ts',{"'UncertainError'":1,"_UNCERTAIN'":1,"'uncertain'":3}),
];
// Data-only mentions: they name the outcome or a code, they never produce one.
const allowed=[
  {file:'src/schemas/journey-output.ts',marker:"'uncertain'",count:1,reason:'outcome enum of the published output schema'},
  {file:'src/assistant/runtime-assertion.ts',marker:"_UNCERTAIN'",count:1,reason:'receipt code list of the assertion parser'},
];

const walk=async dir=>(await readdir(dir,{withFileTypes:true,recursive:true})).filter(e=>e.isFile()&&e.name.endsWith('.ts'))
  .map(e=>join(e.parentPath,e.name));
async function scan(root) {
  const found={};
  for(const path of await walk(join(root,'src'))){
    const text=await readFile(path,'utf8'),file=path.slice(root.length+1);
    for(const marker of markers){const count=text.split(marker).length-1;if(count)found[file+' '+marker]=count;}
  }
  return found;
}
const expected=Object.fromEntries([...registry,...allowed].map(e=>[e.file+' '+e.marker,e.count]));
const diff=found=>[...new Set([...Object.keys(found),...Object.keys(expected)])].sort()
  .filter(key=>found[key]!==expected[key]).map(key=>`${key}: found ${found[key]??0}, registered ${expected[key]??0}`);
const missingTitles=read=>registry.filter((e,i)=>registry.findIndex(o=>o.id===e.id&&o.test===e.test)===i)
  .filter(e=>!new RegExp('[\'"`]'+e.id+' ').test(read(e.test))).map(e=>`${e.id} has no case titled "${e.id} ..." in ${e.test}`);

test('every UNCERTAIN producer site is registered with its count',async()=>{
  assert.deepEqual(diff(await scan(process.cwd())),[]);
});

test('every registered producer has a test case titled with its id',async()=>{
  const texts=new Map();
  for(const e of registry)if(!texts.has(e.test))texts.set(e.test,await readFile(e.test,'utf8'));
  assert.deepEqual(missingTitles(file=>texts.get(file)),[]);
  assert.deepEqual([...new Set(registry.map(e=>e.id))],['P1','P2','P3','P4','P5','P6','P7','P8','P9','P10']);
});

test('the guard is red for an unregistered site, a vanished site and a missing title',async t=>{
  const root=await mkdtemp(join(process.env.TMPDIR??tmpdir(),'uncertain-registry-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await cp('src',join(root,'src'),{recursive:true});
  const file=join(root,'src/journey/http.ts');
  const original=await readFile(file,'utf8');
  await writeFile(file,original+"\nexport const stray=()=>new DOMException('x','UncertainError');\n");
  assert.deepEqual(diff(await scan(root)),["src/journey/http.ts 'UncertainError': found 2, registered 1"]);
  await writeFile(file,original.replace("'UncertainError'","'OtherError'"));
  assert.deepEqual(diff(await scan(root)),["src/journey/http.ts 'UncertainError': found 0, registered 1"]);
  await writeFile(file,original);
  assert.deepEqual(diff(await scan(root)),[]);
  assert.deepEqual(missingTitles(()=>"test('P1 x')"),registry.filter((e,i)=>e.id!=='P1'&&registry.findIndex(o=>o.id===e.id)===i)
    .map(e=>`${e.id} has no case titled "${e.id} ..." in ${e.test}`));
});
