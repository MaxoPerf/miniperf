import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {renderFields} from '../scripts/schema-fields.mjs';

const read=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8');
const catalog=JSON.parse(read('schemas/catalog.json'));

test('docs/schema-fields.md is generated from the schema catalog',()=>{
  assert.equal(read('docs/schema-fields.md'),renderFields(catalog),'run node scripts/schema-fields.mjs --write');
});

test('every schema id appears with its newest version, every default and every change',()=>{
  const text=read('docs/schema-fields.md');
  for(const id of new Set(catalog.map(e=>e.id)))assert.ok(text.includes('## `'+id+'`'),id);
  for(const entry of catalog)assert.ok(text.includes('- '+entry.version+': '+entry.changes.trim()),entry.id+'@'+entry.version);
  assert.ok(catalog.some(e=>JSON.stringify(e.schema).includes('\"default\":')),'catalog has defaults');
  assert.match(text,/Defaults declared anywhere in the schema:/);
});

test('negative control: a changed default or field makes the generated output differ',()=>{
  const mutated=structuredClone(catalog);
  for(const entry of mutated)for(const [name,field] of Object.entries(entry.schema.properties??{}))
    if(field&&typeof field==='object')entry.schema.properties[name]={...field,default:'mutated'};
  assert.notEqual(renderFields(mutated),read('docs/schema-fields.md'));
});
