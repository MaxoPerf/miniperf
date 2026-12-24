// tier: e2e
import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {errorTotals,runApiritifCapture} from './fixtures/apiritif-capture.mjs';

for (const kind of ['generated','authored','isolated']) test('native Apiritif transport evidence for '+kind+' cases',{
  skip:!process.env.MINIPERF_TEST_APIRITIF_PYTEST || process.platform==='win32' ? 'requires POSIX and pytest with Apiritif' : false,
},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'apiritif-capture-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const enabled=await runApiritifCapture(join(dir,'on'),kind,true);
  const disabled=await runApiritifCapture(join(dir,'off'),kind,false);
  for(const key of ['target','sums','errors','exit']) assert.deepEqual(enabled[key],disabled[key],key);
  assert.equal(enabled.exit,1);
  if(kind==='generated')assert.deepEqual(enabled.errors,[{label:'test_generated::test_requests',type:'assertion',count:2}]);
  assert.deepEqual(enabled.sums,{all:2,passed:kind==='generated'?0:1});
  assert.deepEqual(disabled.evidence,[]);
  for(const run of [enabled,disabled]) {assert.deepEqual(run.workDirectories,[]);assert.equal(run.rawResponseSecretsInArtifacts,false);}
  const rows=enabled.evidence;
  assert.deepEqual(rows.map(x=>[x.path,x.status,x.code]),kind==='generated' ? [['/redirect',404,'404']] : [['/redirect',404,'404'],['/stream',503,'503'],['/transport',null,'999']]);
  assert.equal(rows[0].response,'{"public":"/missing","password":"[REDACTED]"}');assert.equal(rows[0].cookie,'[REDACTED]');
  assert.equal(enabled.roles,kind==='generated'?4:9);
  for(const x of rows) assert.deepEqual([x.label,x.source,x.scenario,x.ref,x.hasMeasuredTimestamp,x.duration],[x.path,'apiritif-hook','scn-0000000001','checkout',true,null]);
  if(kind!=='generated') {
    assert.ok(enabled.target.some(([p])=>p==='/caller-finished'));
    assert.ok(enabled.target.some(([p,status])=>p==='/assert'&&status===200));
    assert.ok(enabled.errors.some(e=>e.label.includes('test_content')&&e.type==='assertion'));
    for(const x of rows.slice(1)) assert.deepEqual([x.response,x.available],[null,'unavailable']);
  }
});

test('native Apiritif with private runtime values retains measured status without resolved secrets',{
  skip:!process.env.MINIPERF_TEST_APIRITIF_PYTEST || process.platform==='win32' ? 'requires POSIX and pytest with Apiritif' : false,
},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'apiritif-private-capture-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const observed=await runApiritifCapture(dir,'private',true);
  assert.deepEqual(observed.target,[['/runtime-secret-marker',503]]);
  assert.equal(observed.rawResponseSecretsInArtifacts,false);
  assert.equal(observed.runtimeValueInArtifacts,false);
  assert.deepEqual(observed.workDirectories,[]);
  assert.deepEqual(observed.evidence.map(x=>[x.label,x.code,x.status,x.path,x.response,x.available]),[
    ['test_generated::test_requests','503',503,null,null,'unavailable']]);
});

test('Apiritif comparison counts repeated failures across seconds and keeps distinct labels and types',()=>{
  const row={label:'cart',errorType:'assertion',sample_count:1,timestamp:1};
  assert.deepEqual(errorTotals([row,{...row,timestamp:2},{...row,label:'COMBINED'},
    {...row,label:'order'},{...row,errorType:'error'}]),[
    {label:'cart',type:'assertion',count:2},{label:'cart',type:'error',count:1},
    {label:'order',type:'assertion',count:1}]);
});
