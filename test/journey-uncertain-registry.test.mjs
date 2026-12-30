// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cp,mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// TASK-2019 AC6: every UNCERTAIN producer site in src/ is registered with the test that proves both sides.
// Counts are compared per file:marker, so a second site in a registered file is red too.
// 'uncertain()' counts the call sites of the local helper, so a second `throw uncertain()` in a registered file is red.
const markers=["'UncertainError'",'uncertain()','"UncertainError"',"'UNCERTAIN'","_UNCERTAIN'",'uncertain:true',':{uncertain',"'uncertain'"];
const browser='test/journey-uncertain-browser.test.mjs',runtime='test/journey-runtime.test.mjs',producers='test/journey-uncertain-producers.test.mjs';
// needle: for a file reached by a named existing test instead of a "Pn ..." titled case, the text that test must still contain.
const sites=(id,test,file,counts,needle)=>Object.entries(counts).map(([marker,count])=>({id,file,marker,count,test,needle}));
const brokerTest='test/journey-api-broker.test.mjs',apiRuntimeTest='test/journey-api-runtime.test.mjs';
const registry=[
  ...sites('P1',browser,'src/journey/browser.ts',{"'UncertainError'":1}),
  // 7 _UNCERTAIN' sites: pre-dispatch (nothing sent) are the ASSERTION_UNCERTAIN and TARGET_UNCERTAIN throws and the DECISION_UNCERTAIN and TARGET_UNCERTAIN list entries; dispatched are the 3 ACTION_UNCERTAIN.
  ...sites('P2',runtime,'src/journey/runtime.ts',{"_UNCERTAIN'":7,"'uncertain'":4}),
  ...sites('P3',producers,'src/journey/runtime-step.ts',{"'UncertainError'":1,"_UNCERTAIN'":2,'uncertain()':2}),
  ...sites('P3',brokerTest,'src/journey/broker.ts',{"_UNCERTAIN'":8,"'uncertain'":1},'a managed API step keeps an uncertain tool outcome'),
  ...sites('P3',apiRuntimeTest,'src/journey/api-runtime.ts',{"_UNCERTAIN'":2,"'uncertain'":1},'one reservation per attempted call, including uncertainty'),
  ...sites('P4',producers,'src/journey/tools.ts',{"'UncertainError'":2,'uncertain:true':1}),
  ...sites('P5',producers,'src/journey/http.ts',{"'UncertainError'":1}),
  ...sites('P6',producers,'src/journey/protocols.ts',{"'UncertainError'":1,'uncertain()':5}),
  ...sites('P7',producers,'src/journey/engine.ts',{"'UncertainError'":1,"_UNCERTAIN'":2,"'uncertain'":1}),
  ...sites('P8',producers,'src/journey/native-journey.ts',{"'UNCERTAIN'":1}),
  ...sites('P9',producers,'src/connect.ts',{"'uncertain'":2}),
  ...sites('P10',producers,'src/journey/outcomes.ts',{"'UncertainError'":2,"_UNCERTAIN'":1,"'uncertain'":3}),
  // A plugin step that was cut off by its time limit may already have applied its effect.
  ...sites('P11','test/engine-plugin-request.test.mjs','src/journey/protocols.ts',{'uncertain:true':1},'a plugin step fails like a tool call, masked and bounded'),
];
// Data-only mentions: they name the outcome or a code, they never produce one.
const allowed=[
  {file:'src/schemas/journey-output.ts',marker:"'uncertain'",count:1,reason:'outcome enum of the published output schema'},
  {file:'src/assistant/runtime-assertion.ts',marker:"_UNCERTAIN'",count:1,reason:'receipt code list of the assertion parser'},
  {file:'src/journey/failures.ts',marker:"'uncertain'",count:2,reason:'words the reason of an already-classified interruption; it produces none'},
  {file:'src/journey/live-compile.ts',marker:"'uncertain'",count:3,reason:'re-throws or maps an interruption an engine already classified; it produces none'},
  {file:'src/journey/live-compile.ts',marker:"_UNCERTAIN'",count:1,reason:'receipt reason code for an already-classified interruption'},
  {file:'src/journey/provider.ts',marker:"'uncertain'",count:2,reason:'runtime-AI decision verdict: DECISION_UNCERTAIN is pre-dispatch, no action was sent; the engine maps it to UNCERTAIN through interruption()'},
  {file:'src/journey/provider.ts',marker:"_UNCERTAIN'",count:1,reason:'failure code for that pre-dispatch verdict'},
  {file:'src/error-docs.ts',marker:"'UNCERTAIN'",count:1,reason:'list of the documented error codes'},
  {file:'src/error-docs.ts',marker:"_UNCERTAIN'",count:4,reason:'list of the documented error codes'},
  {file:'src/terminal/report.ts',marker:"_UNCERTAIN'",count:1,reason:'report hint text for a receipt code'},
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
const missingTitles=read=>registry.filter((e,i)=>registry.findIndex(o=>o.id===e.id&&o.test===e.test&&o.needle===e.needle)===i)
  .filter(e=>!(e.needle?read(e.test).includes(e.needle):new RegExp('[\'"`]'+e.id+' ').test(read(e.test))))
  .map(e=>e.needle?`${e.id} proof "${e.needle}" is gone from ${e.test}`:`${e.id} has no case titled "${e.id} ..." in ${e.test}`);

test('every UNCERTAIN producer site is registered with its count',async()=>{
  assert.deepEqual(diff(await scan(process.cwd())),[]);
});

test('every registered producer has a test case titled with its id, or a named existing proof',async()=>{
  const texts=new Map();
  for(const e of registry)if(!texts.has(e.test))texts.set(e.test,await readFile(e.test,'utf8'));
  assert.deepEqual(missingTitles(file=>texts.get(file)),[]);
  assert.deepEqual([...new Set(registry.map(e=>e.id))],['P1','P2','P3','P4','P5','P6','P7','P8','P9','P10','P11']);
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
  const protocols=join(root,'src/journey/protocols.ts'),protocolsText=await readFile(protocols,'utf8');
  await writeFile(protocols,protocolsText+"\nexport const stray=()=>{throw uncertain();};\n");
  assert.deepEqual(diff(await scan(root)),["src/journey/protocols.ts uncertain(): found 6, registered 5"]);
  await writeFile(protocols,protocolsText);
  assert.deepEqual(diff(await scan(root)),[]);
  const titled=missingTitles(()=>"test('P1 x')");
  assert.ok(titled.every(line=>!line.startsWith('P1 ')));
  assert.ok(titled.includes('P2 has no case titled "P2 ..." in test/journey-runtime.test.mjs'));
  assert.ok(titled.includes(`P3 proof "a managed API step keeps an uncertain tool outcome" is gone from ${brokerTest}`));
  assert.ok(titled.includes(`P3 proof "one reservation per attempted call, including uncertainty" is gone from ${apiRuntimeTest}`));
});
