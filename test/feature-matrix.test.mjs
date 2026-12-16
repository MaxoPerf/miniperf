import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {areas,documented,markers,read,tests} from '../scripts/features.mjs';

const matrix=JSON.parse(read('docs/feature-matrix.json'));
test('every feature has an owner, a document that names it and a test marked for it',async()=>{
  const found=await areas();
  assert.deepEqual(Object.keys(matrix.areas),Object.keys(found));
  const marked=new Map(tests.map(file=>[file,markers(read(file))]));
  for(const [area,names] of Object.entries(found)){
    assert.ok(names.length,area+': the source scan found nothing');
    const {owner,features,audience,fixture,recovery,qualification,expected}=matrix.areas[area];
    assert.ok(owner&&audience,area+' needs an owner and an audience');
    assert.ok(typeof expected==='string'&&expected.length>20,area+' needs an expected result');
    for(const [label,path] of Object.entries({fixture,recovery,qualification}))
      assert.ok(path&&existsSync(new URL('../'+path,import.meta.url)),area+': '+label+' must name an existing file');
    assert.match(read(qualification),/^## Qualification scope$/m,area+': qualification must link the scope document');
    assert.deepEqual(Object.keys(features).sort(),[...names].sort(),
      area+' changed. Add or remove the entry in docs/feature-matrix.json with its guide and test.');
    for(const [name,{doc,test:check}] of Object.entries(features)){
      const key=area+'/'+name;
      assert.ok(doc&&existsSync(new URL('../'+doc,import.meta.url)),key+' needs a document');
      assert.ok(documented(area,name,read(doc)),key+' needs a heading or code span in '+doc);
      assert.ok(marked.get(check)?.has(key),key+' needs "// feature: '+key+'" above its test in '+check);
    }
  }
  for(const [file,keys] of marked)for(const key of keys){
    const [area,name]=key.split('/');
    assert.equal(matrix.areas[area]?.features[name]?.test,file,file+' marks '+key+', which the matrix does not link to it');
  }
});

test('every feature links to concepts, a how-to and a reference entry that exist',()=>{
  for(const [area,{concepts,reference,features}] of Object.entries(matrix.areas)){
    const [file,heading]=(concepts??'').split('#');
    assert.ok(file&&heading&&read(file).split('\n').some(line=>/^#{1,4} /.test(line)&&line.replace(/^#+ /,'')===heading),area+': concepts must name a heading');
    assert.ok(reference?.length,area+' needs reference files');
    const texts=reference.map(path=>[path,read(path)]);
    for(const name of Object.keys(features))
      assert.ok(texts.some(([path,text])=>path.endsWith('.json')?JSON.parse(text)[name]:documented(area,name,text)),
        area+'/'+name+' has no reference entry in '+reference.join(', '));
  }
});

test('the matrix is keyed to the package version it describes',()=>{
  const [major,minor]=JSON.parse(read('package.json')).version.split('.');
  assert.equal(matrix.version,major+'.'+minor,'bump docs/feature-matrix.json version after reviewing the features');
});

test('only headings, anchors and code spans document a feature',()=>{
  for(const text of ['## The repeat step','Use `repeat` here.','<a id="repeat"></a>'])
    assert.ok(documented('stepActions','repeat',text),text);
  for(const text of ['We repeat the request.','```yaml\nrepeat: 2\n```','`repeated`'])
    assert.ok(!documented('stepActions','repeat',text),text);
  assert.ok(documented('commands','run','```sh\nminiperf run a.yaml\n```'));
  assert.ok(!documented('commands','run','Then `run` it.'));
  assert.ok(documented('cliFlags','json','```sh\nminiperf run a.yaml --json\n```'));
});

test('a heading documents a feature only by naming it in code or being just its name',()=>{
  for(const text of ['## What to do if it fails','## If you are unsure'])assert.ok(!documented('stepActions','if',text),text);
  assert.ok(!documented('stepActions','wait','## Wait for the page'));
  for(const text of ['## The if step','## `if`','## if'])assert.ok(documented('stepActions','if',text),text);
});

test('a marker counts only directly above a test',()=>{
  const mark='// feature: stepActions/if';
  for(const next of ["test('a',()=>{});","live('a',async()=>{});","for(const a of b)test(a,()=>{});","// why\ntest('a');"])
    assert.ok(markers(mark+'\n'+next).has('stepActions/if'),next);
  for(const next of ['','const a=1;',"test.skip('a');"])assert.equal(markers(mark+'\n'+next).size,0,next);
});

test('every startup flag of `miniperf mcp` is in the source scan',async()=>{
  const {mcpUsage}=await import('../dist/mcp.js');
  const {cliFlags}=await areas();
  for(const [,flag] of mcpUsage.matchAll(/--([a-z-]+)/g))assert.ok(cliFlags.includes(flag),flag+' is in the usage text but not scanned');
});

import {docs} from '../scripts/features.mjs';
const blanket=(text,phrases)=>phrases.filter(phrase=>text.toLowerCase().includes(phrase));

test('no document makes a blanket support claim',()=>{
  const {forbiddenUnqualified,rule}=matrix.claimGate;
  assert.ok(forbiddenUnqualified.length&&rule);
  for(const file of docs)assert.deepEqual(blanket(read(file),forbiddenUnqualified),[],file+' makes a blanket support claim; name the version, platform and qualification');
  // Negative control: the gate does fire on a misleading sentence.
  assert.deepEqual(blanket('Every executor is Fully Supported.',forbiddenUnqualified),['fully supported']);
});
