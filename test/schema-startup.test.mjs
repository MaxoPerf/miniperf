// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Ajv2020} from 'ajv/dist/2020.js';

test('loading the catalog is metadata only and each requested schema compiles once', async t=>{
  const compiled=[];
  const compile=Ajv2020.prototype.compile;
  t.mock.method(Ajv2020.prototype,'compile',function(schema,...rest){
    compiled.push(schema);
    return compile.call(this,schema,...rest);
  });
  const {catalog,validate}=await import('../dist/schemas/index.js');
  const schemas=new Set(catalog.map(entry=>entry.schema));
  const calls=()=>compiled.filter(schema=>schemas.has(schema)).length;
  assert.equal(calls(),0);
  assert.throws(()=>validate('journey-project','9.9.9',{}),/Unknown schema/);
  assert.equal(calls(),0);
  const project={scenarios:{shop:{steps:[{ai:{mode:'runtime',instruction:'Check the photo'}}]}}};
  assert.deepEqual(validate('journey-project','1.10.0',project),[]);
  assert.ok(validate('journey-project','1.10.0',null).length);
  assert.deepEqual(validate('journey-project','1.10.0',project),[]);
  assert.equal(calls(),1);
  assert.ok(validate('journey-project','1.9.0',project).length);
  assert.equal(calls(),2);
  const {validateLiveControlConfig}=await import('../dist/schemas/control-config.js');
  const workload={executor:'k6',scenario:{requests:['/']},'hold-for':'1m','live-control':{}};
  assert.deepEqual(validateLiveControlConfig(workload,'linux'),[]);
  assert.ok(validateLiveControlConfig({...workload,'live-control':false},'linux').length);
  assert.equal(calls(),3);
});
