// tier: unit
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

test('named Use lines and resets remain editable, extensions and ambiguous steps stay read-only',()=>{
  const yaml=[
    'scenarios:', '  store:', '    steps:', '      - Use Sign in # keep',
    '      - resetVariables: [cart]', '      - {action: ai, instruction: x}',
    '      - {click: x, go: y}', '      - {action: unknown, click: x}', '      - {action: [click]}', ''
  ].join('\r\n');
  assert.deepEqual(inspectJourney(yaml).steps.map(s=>s.readOnly),[false,false,true,true,true,true]);
  assert.equal(editJourney(yaml,[{path:[...steps,0],value:'Use Checkout'}]),yaml.replace('Use Sign in','"Use Checkout"'));
  // Any sentence is a step, so only an imported mode line is still refused.
  assert.equal(editJourney(yaml,[{path:[...steps,0],value:'Not a flow'}]),yaml.replace('Use Sign in','"Not a flow"'));
  assert.throws(()=>editJourney(yaml,[{path:[...steps,0],value:'@runtime Click x'}]));
});

test('native parsing reports both action locations before expansion or dispatch and ignores payload keys',async t=>{
  const {parseProject}=await import('../dist/journey/project.js');
  const {mkdtempSync,writeFileSync,rmSync}=await import('node:fs');
  const {resolve,join}=await import('node:path');
  const dir=mkdtempSync(resolve('.action-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const header='version: 1\nscenarios:\n  store:\n    steps:\n';
  const nested='      - if: true\n        then:\n          - click: PRIVATE\n            go: private\n';
  assert.throws(()=>parseProject(header+nested,'source.yaml'),e=>
    /source.yaml:8:13.*go.*click.*7:13/.test(e.message)&&!/private/i.test(e.message));
  assert.throws(()=>parseProject(header+'      - repeat: 2\n        steps: []\n        do: []\n','source.yaml'),/source.yaml:7:9.*do.*steps.*6:9/);
  for(const reference of ['*scenario','{steps: *body}','{steps: [*step]}']) {
    const aliases='config: &scenario {steps: &body [&step {click: PRIVATE, go: private}]}\nscenarios: {store: '+reference+'}';
    assert.throws(()=>parseProject(aliases,'source.yaml'),/source.yaml:1:\d+ go conflicts with click at 1:\d+/);
  }
  const flow='steps:\n  - use: ./missing.yaml\n    request: {url: PRIVATE}\n';
  writeFileSync(join(dir,'flow.yaml'),flow);
  assert.throws(()=>parseProject(header+'      - use: ./flow.yaml\n',join(dir,'source.yaml')),e=>
    /flow.yaml:3:5.*request.*use.*2:5/.test(e.message)&&!/PRIVATE|missing.yaml/.test(e.message));
  assert.throws(()=>parseProject(header+'      - action: click\n        request: {}\n','source.yaml'),/source.yaml:6:9/);
  assert.throws(()=>parseProject(header+'    requests: []\n','source.yaml'),/source.yaml:5:5/);
  assert.doesNotThrow(()=>parseProject(header+'      - request: {url: "https://example.test", json: {steps: [{click: x, go: y}]}}\n','source.yaml'));
});
