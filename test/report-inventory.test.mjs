import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {replayFormats} from '@maxoperf/miniperf';
import {builtinExecutors} from '../dist/session.js';
import {builtinClasses} from '../dist/builtin-modules.js';

test('installed report inventory covers every registered adapter, class alias and import reader',()=>{
  const {producers,detected,explicit}=replayFormats();
  const formats=[...detected,...explicit].sort();
  const adapters=Object.keys(builtinExecutors);
  assert.deepEqual(Object.keys(producers).sort(),[...adapters,'journey','sdk','monitoring','phantom'].sort());
  assert.deepEqual([...new Set(Object.values(producers).flatMap(p=>p.formats))].sort(),formats);
  for(const [id,p] of Object.entries(producers)){
    assert.deepEqual(p.classes,Object.keys(builtinClasses).filter(key=>builtinClasses[key]===id));
    assert.ok(p.files.length && p.note.length,id);
  }
  assert.deepEqual(producers.robot.files,['output.xml']);
  assert.match(producers.mocha.note,/Scheduled passes/);
  assert.deepEqual(producers.external.formats,[]);
  assert.deepEqual(producers.monitoring.formats,[]);
  assert.ok(producers.selenium.formats.includes('testng-tsv'));
  producers.k6.formats.push('bogus');
  assert.ok(!replayFormats().producers.k6.formats.includes('bogus'));
});

test('the published format table is generated from current SDK discovery',async()=>{
  const {table}=await import('../scripts/report-inventory.mjs');
  const docs=await readFile('docs/executors.md','utf8');
  assert.ok(docs.includes(table()),'run node scripts/report-inventory.mjs after building');
});
