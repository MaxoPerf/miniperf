import test from 'node:test';
import assert from 'node:assert/strict';
import {parse} from 'yaml';
import {editJourney, inspectJourney} from '../dist/journey/edits.js';

const source = [
  '# Keep this', 'version: 1', 'scenarios:', '  store:', '    steps:',
  '      - transaction: cart', '        steps:', "          - click: {css: '#cart'} # keep",
  '          - ai: |- # expected', '              Verify the cart', '              includes a book',
  '      - x-custom: [a, b]', 'x-settings: {timeout: 30, retry: false}', ''
].join('\r\n');
const steps = ['scenarios','store','steps'];
const inner = [...steps,0,'steps'];

test('only touches scalar spans and retains CRLF, comments, quotes and extensions', () => {
  const output = editJourney(source, [
    {path:[...inner,0,'click','css'],value:"[title='cart']"},
    {path:[...steps,0,'transaction'],value:'checkout'},
    {path:[...inner,1,'ai'],value:'Review:\n- cart #1'},
  ]);
  assert.equal(output,source.replace("'#cart'", "'[title=''cart'']'").replace('transaction: cart','transaction: checkout')
    .replace('|- # expected\r\n              Verify the cart\r\n              includes a book','"Review:\\n- cart #1" # expected'));
  assert.equal(parse(output).scenarios.store.steps[0].steps[1].ai,'Review:\n- cart #1');
  assert.equal(editJourney(source,[{path:[...inner,1,'ai'],value:'Verify the cart\nincludes a book'}]),source);
});

test('YAML syntax and implicit types in new values stay data', () => {
  for (const value of ['true','null','*alias','abc, x: 2',' # hi','---','',0,1.5,true,false,null]) {
    const edited=editJourney('name: old # keep\nscenarios: {}\n',[{path:['name'],value}]);
    assert.deepEqual(parse(edited),{name:value,scenarios:{}});
  }
});

test('inspect returns one-based positions, nested paths and read-only unsupported steps', () => {
  const listing=inspectJourney(source,'store.yml');
  assert.equal(listing.file,'store.yml');
  assert.equal(listing.empty,false);
  assert.deepEqual(listing.steps.map(({line,column,path,readOnly})=>[line,column,path,readOnly]),[
    [6,9,[...steps,0],false],[8,13,[...inner,0],false],[9,13,[...inner,1],false],[12,9,[...steps,1],true],
  ]);
  assert.equal(inspectJourney('scenarios: {}').empty,true);
  assert.equal(inspectJourney('scenarios: {a: {steps: []}}').empty,true);
  for (const invalid of ['', 'scenarios: []','scenarios: {a: {steps: {}}}', 'scenarios: [']) {
    assert.throws(()=>inspectJourney(invalid,'bad.yml'),/bad.yml:\d+:\d+/);
  }
});

test('rejects aliases and anchors, duplicate paths, unsupported targets and invalid values', () => {
  const anchored='scenarios: {store: {steps: [&a {go: here}, *a]}}';
  assert.deepEqual(inspectJourney(anchored).steps.map(s=>s.readOnly),[true,true]);
  for (const idx of [0,1]) assert.throws(()=>editJourney(anchored,[{path:[...steps,idx,'go'],value:'away'}]));
  for (const path of [steps,[...steps,'0','transaction'],[...steps,1,'x-custom',0],['missing'],[]]) {
    assert.throws(()=>editJourney(source,[{path,value:1}]));
  }
  const edit={path:['version'],value:1};
  assert.throws(()=>editJourney(source,[edit,edit]));
  for (const value of [Infinity,NaN,{},[],undefined]) assert.throws(()=>editJourney(source,[{...edit,value}]));
  assert.throws(()=>editJourney('scenarios: {}\nscenarios: {}',[]));
});

test('rejects unresolved aliases and unsupported versions with source coordinates', () => {
  assert.throws(()=>inspectJourney('scenarios: {a: {steps: [*missing]}}','x.yml'),/x.yml:1:25/);
  assert.throws(()=>inspectJourney('version: 2\nscenarios: {}','x.yml'),/x.yml:1:10/);
});

test('maps both branches and nested loops without expanding aliases or running tools', () => {
  const branch='scenarios: {store: {steps: [{if: true, then: [{repeat: 2, do: [{go: here}]}], else: [{call: other}]}]}}';
  const listing=inspectJourney(branch);
  assert.deepEqual(listing.steps.map(s=>s.path),[
    [...steps,0],[...steps,0,'then',0],[...steps,0,'then',0,'do',0],[...steps,0,'else',0]
  ]);
  assert.equal(editJourney(branch,[{path:[...listing.steps[2].path,'go'],value:'away'}]),branch.replace('here','away'));
});
