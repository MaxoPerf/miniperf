// tier: unit
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {parseArguments} from '../dist/arguments.js';
import {loadConfig} from '../dist/config.js';
import {defaults} from '../dist/defaults.js';
import {planJourney} from '../dist/journey/api.js';
import {read} from '../scripts/features.mjs';

const map=JSON.parse(read('docs/guided-projects.json'));
const path=file=>fileURLToPath(new URL('../'+file,import.meta.url));
const required=['http','browser','mixed','scheduling','scaling','headers','session-transfer','extraction','datasets','user-isolation',
  'shared-state','secrets','tunnels','browser-families','failure-criteria','filtered-hdr','ldjson','error-body-diagnosis','timing'];
const load=async file=>/^version: 1$/m.test(read(file))?planJourney(path(file)):
  loadConfig(parseArguments([path(file)]).configFiles,{defaults,env:{}});

test('every required topic has a guide heading and a project that MiniPerf accepts',async()=>{
  assert.deepEqual(Object.keys(map.topics).sort(),[...required].sort());
  for(const [topic,{guide,projects,proof=[]}] of Object.entries(map.topics)){
    const [doc,heading]=guide.split('#');
    assert.ok(read(doc).split('\n').some(line=>/^#{2,4} /.test(line)&&line.replace(/^#+ /,'')===heading),topic+': '+guide);
    assert.ok(projects.length,topic+' needs a project');
    assert.ok(proof.length,topic+' needs a test that executes its project');
    for(const file of projects)await assert.doesNotReject(async()=>load(file),topic+': '+file);
    for(const file of proof)assert.ok(projects.some(project=>read(file).includes(basename(project))),
      topic+': '+file+' does not use the project');
  }
});

test('every browser family plans a guided browser project',()=>{
  for(const browser of map.browsers)
    assert.equal(planJourney(path('examples/api/journey/browse.yaml'),{browsers:[browser]}).length>0,true,browser);
});

test('every executor has a guided project that loads and selects it',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'guided-executors-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const guides=JSON.parse(read(map.executors));
  for(const [name,guide] of Object.entries(guides)){
    const block=(typeof guide==='string'?guide:JSON.stringify(guide)).match(/```yaml\n([\s\S]*?)```/)?.[1];
    assert.ok(block,name+' needs a YAML project');
    const file=join(dir,name+'.yaml');
    await writeFile(file,block);
    const config=await loadConfig(parseArguments([file]).configFiles,{defaults,env:{}});
    const rows=[config.execution].flat();
    assert.ok(rows.some(row=>(row.executor??config.settings?.['default-executor'])===name),name+': the project does not select it');
  }
});
