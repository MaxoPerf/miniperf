// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {catalog,checkCompatibility,inferVersion,validate} from '../dist/schemas/index.js';

const id='journey-project';
test('runtime forms widen the prior reader without hiding narrowing',()=>{
  const old=catalog.find(row=>row.id===id&&row.version==='1.32.0');
  const next=catalog.find(row=>row.id===id&&row.version==='1.33.0');
  assert.deepEqual(checkCompatibility(old.schema,next.schema,old.version,next.version,next.changes),[]);
  const broken=structuredClone(next.schema);
  broken.$defs.ai.anyOf[0].properties.instruction={type:'number'};
  assert.ok(checkCompatibility(old.schema,broken,old.version,next.version,next.changes).length);
});
test('compile lookups and read-only declarations require the 1.26 reader',()=>{
  const project={tools:{stock:{module:'stock.mjs',functions:{find:{ai:true,readOnly:true}}}},
    scenarios:{shop:{steps:[{ai:{instruction:'Check stock',mode:'compiled',tools:[{call:'stock.find',with:{id:'book'}}]}}]}}};
  assert.equal(inferVersion(id,project),'1.33.0');
  assert.ok(validate(id,'1.32.0',project).length);
  assert.deepEqual(validate(id,'1.33.0',project),[]);
});

test('read-only spellings are equivalent and cannot be combined',()=>{
  for(const key of ['readOnly','read-only']){
    const project={tools:{stock:{module:'stock.mjs',functions:{find:{ai:true,[key]:true}}}},scenarios:{shop:{steps:[]}}};
    assert.equal(inferVersion(id,project),'1.33.0');
    assert.ok(validate(id,'1.32.0',project).length);
    assert.deepEqual(validate(id,'1.33.0',project),[]);
    project.tools.stock.functions.find[key==='readOnly'?'read-only':'readOnly']=true;
    assert.ok(validate(id,'1.33.0',project).length);
  }
});
