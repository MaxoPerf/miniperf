import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {LineCounter,parse,parseDocument} from 'yaml';
import {editJourney,inspectJourney} from '../dist/journey/edits.js';
import {checkSourceActions} from '../dist/journey/source-actions.js';
import {readSnapshot} from '../dist/journey/flow-storage.js';
import {pinJourneyFlows,previewFlowSnapshot,previewPageElement,pinPageElement} from '../dist/journey/pin-flows.js';

// feature: stepActions/doubleClick
test('alias steps remain editable at their authored paths without rewriting data keys',()=>{
  const text=[
    'scenarios:',
    '  assert-text:',
    '    steps:',
    '      - forEach: items',
    '        do:',
    '          - assert-text: {css: "#total", expected: old} # keep',
    '          - reset-variables: [cart]',
    '          - double-click:',
    '              css: "#buy"',
    '      - request: {json: {assertText: literal, assert-text: other}}',
    '      - {assert-text: old, click: x}',
    ''
  ].join('\r\n');
  const {steps}=inspectJourney(text);
  assert.deepEqual(steps.map(s=>[s.line,s.column,s.readOnly]),[
    [4,9,false],[6,13,false],[7,13,false],[8,13,false],[10,9,false],[11,9,true]
  ]);
  assert.deepEqual(steps[1].path,['scenarios','assert-text','steps',0,'do',0]);
  assert.equal(editJourney(text,[
    {path:[...steps[1].path,'assert-text','expected'],value:'new'},
    {path:[...steps[2].path,'reset-variables',0],value:'basket'},
    {path:[...steps[3].path,'double-click','css'],value:'#order'},
  ]),text.replace('expected: old','expected: new').replace('[cart]','[basket]').replace('#buy','#order'));
});

test('source diagnostics report original spellings and positions inside forEach in projects and flows',()=>{
  for(const scenario of [undefined,'shop']){
    const lines=new LineCounter();
    const prefix=scenario?'scenarios:\n  shop:\n':'';
    const body='steps:\n  - forEach: items\n    steps:\n      - assert-text: private\n        resetVariables: [cart]\n';
    const doc=parseDocument(prefix+(scenario?body.replace(/^./gm,'    $&'):body),{lineCounter:lines});
    assert.throws(()=>checkSourceActions(doc,'input.yaml',lines,scenario),error=>{
      const diagnostic=error.diagnostic;
      assert.equal(diagnostic.source,scenario?'project':'flow');
      assert.deepEqual(diagnostic.first,scenario?{line:6,column:13}:{line:4,column:9});
      assert.equal(diagnostic.line,diagnostic.first.line+1);
      assert.equal(diagnostic.column,diagnostic.first.column);
      assert.match(diagnostic.message,/resetVariables conflicts with assert-text/);
      assert.doesNotMatch(error.message,/private|cart/);
      return true;
    });
  }
});

test('reviewing a pinned flow updates the existing flow-snapshot token in place',async t=>{
  const dir=await mkdtemp(join(process.cwd(),'.alias-snapshot-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'miniperf.yaml'), flow=join(dir,'form.yaml');
  await writeFile(file,'scenarios:\n  shop:\n    steps: [{use: ./form.yaml}]\n');
  await writeFile(flow,'steps: [{click: "#first"}]\n');
  const first=previewFlowSnapshot(file,'shop');
  await pinJourneyFlows(file,'shop',first.revision);
  const text='scenarios:\n  shop:\n    flow-snapshot: "'+first.snapshot+'" # preserve\n    steps: [{use: ./form.yaml}]\n';
  await writeFile(file,text);
  await writeFile(flow,'steps: [{click: "#second"}]\n');
  const next=previewFlowSnapshot(file,'shop',undefined,'form.yaml');
  assert.equal(next.previous,first.snapshot);
  assert.notEqual(next.snapshot,first.snapshot);
  await pinJourneyFlows(file,'shop',next.revision,undefined,'form.yaml');
  assert.equal(await readFile(file,'utf8'),text.replace(first.snapshot,next.snapshot));
  await writeFile(file,text.replace('    steps:', '    flowSnapshot: "'+first.snapshot+'"\n    steps:'));
  assert.throws(()=>previewFlowSnapshot(file,'shop'),/flowSnapshot.*flow-snapshot/);
});

test('page repair validates test-id while retaining its spelling and the pinned siblings',async t=>{
  const dir=await mkdtemp(join(process.cwd(),'.alias-element-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'miniperf.yaml'), page=join(dir,'page.yaml');
  await writeFile(file,'pages: {shop: page.yaml}\nscenarios: {shop: {steps: [{click: shop.buy}]}}\n');
  await writeFile(page,'elements: {buy: {test-id: first}, other: {css: keep}}\n');
  const first=previewFlowSnapshot(file,'shop');
  await pinJourneyFlows(file,'shop',first.revision);
  await writeFile(page,'elements: {buy: {test-id: second}, other: {css: changed}}\n');
  const repair=previewPageElement(file,'shop','shop.buy');
  await pinPageElement(file,'shop','shop.buy',repair.revision);
  const {pins}=readSnapshot(dir,repair.snapshot);
  assert.deepEqual(parse(pins['page.yaml'].content).elements,{buy:{'test-id':'second'},other:{css:'keep'}});
});

// Planner check: a second change after a green run.
