// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {previewImport} from '../dist/import-preview.js';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {validate} from '../dist/schemas/index.js';
import {monitorRecording} from '../dist/monitor-recording.js';

test('a shard manifest is described by its published schema, and drift is rejected',()=>{
  const ok={version:1,format:'csv',shards:[{worker:'a',file:'a.jtl'},{worker:'b',format:'xml',files:['b.xml'],offsetMs:-5},{worker:'c',pattern:'parts/*.jtl','offset-ms':3}]};
  assert.deepEqual(validate('result-manifest','1.0.0',ok),[]);
  for(const bad of [{...ok,version:2},{...ok,extra:1},{...ok,shards:[]},{...ok,shards:[{worker:'a'}]},
    {...ok,shards:[{worker:'a',file:'a',files:['a']}]},{version:1,shards:[{worker:'a',file:'a'}]},
    {...ok,shards:[{worker:'a',file:'a',offsetMs:1,'offset-ms':1}]}])
    assert.notDeepEqual(validate('result-manifest','1.0.0',bad),[],JSON.stringify(bad));
});

// feature: modules/monitoring
test('the saved monitoring recording matches its published schema',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'monitor-schema-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const recording=monitorRecording({services:[{module:'monitoring',replay:true,criteria:[{source:'local',metric:'cpu',above:90}]}]},dir);
  assert.ok(recording,'expected a recorder');
  recording.add(0,{source:'local',metric:'cpu',ts:1,value:2,unit:'percent'});
  recording.gap(0,'local','cpu');
  await recording.save(1000);
  const saved=JSON.parse(await readFile(join(dir,'monitor-replay.json'),'utf8'));
  assert.deepEqual(validate('monitor-recording','1.0.0',saved),[]);
  assert.notDeepEqual(validate('monitor-recording','1.0.0',{...saved,version:2}),[]);
});

test('the offline import preview matches its published schema',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'preview-schema-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'capture.ndjson');
  await writeFile(file,'{"format":"miniperf-capture","version":1}\n{"timestamp":1,"sampleKind":"transaction","label":"a","outcome":"passed","elapsedMs":2}\n');
  const summary=await previewImport(file,'miniperf-capture');
  assert.deepEqual(validate('import-preview','1.0.0',summary),[]);
  assert.notDeepEqual(validate('import-preview','1.0.0',{...summary,events:0}),[]);
});
