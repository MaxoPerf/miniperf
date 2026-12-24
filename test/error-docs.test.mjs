// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {errorDocsLink,errorAnchor} from '../dist/error-docs.js';
import {normalizeProjectKeys} from '../dist/journey/yaml-keys.js';
import {actionSequence} from '../dist/journey/twin.js';

async function sources(dir){
  const files=[];
  for(const entry of await readdir(dir,{withFileTypes:true})){
    const path=join(dir,entry.name);
    if(entry.isDirectory()) files.push(...await sources(path));
    else if(entry.name.endsWith('.ts')) files.push(path);
  }
  return files;
}

test('every emitted runtime AI code has an anchor in docs/errors.md and a deep link',async()=>{
  const docs=await readFile('docs/errors.md','utf8');
  const emitted=new Set();
  for(const file of await sources('src')) for(const [code] of (await readFile(file,'utf8')).matchAll(/\bRUNTIME_AI_[A-Z_]+\b/g)) emitted.add(code);
  assert.ok(emitted.size>15);
  for(const code of emitted){
    assert.ok(docs.includes(`<a id="${errorAnchor(code)}"></a>`),`${code} has no anchor`);
    assert.equal(errorDocsLink(`failed with ${code}`),`https://github.com/MaxoPerf/miniperf/blob/main/docs/errors.md#${errorAnchor(code)}`);
  }
  for(const code of ['STEP_FAILED','TIMED_OUT','UNCERTAIN','invalid_step_action','invalid_action_sequence','invalid_runtime_action','conflicting_yaml_keys','dataset_exhausted','free_exhausted'])
    assert.ok(docs.includes(`<a id="${code.toLowerCase()}"></a>`),code);
  assert.equal(errorDocsLink('plain failure'),undefined);
});

test('the CLI appends the deep link to a failure that names a documented code',()=>{
  const cmd=spawnSync(process.execPath,[resolve('dist/cli.js'),'run','/missing/RUNTIME_AI_TIMEOUT.yaml'],{encoding:'utf8'});
  assert.equal(cmd.status,1);
  assert.match(cmd.stderr,/docs\/errors\.md#runtime_ai_timeout\)/);
});

// integration feature: errorCodes/conflicting_yaml_keys
test('both spellings of one YAML key are refused as conflicting_yaml_keys',()=>{
  assert.throws(()=>normalizeProjectKeys({browser:{baseURL:'https://a.test','base-url':'https://b.test'}}),
    error=>error.diagnostic.code==='conflicting_yaml_keys');
});

// integration feature: errorCodes/invalid_action_sequence
test('an action sequence in runtime mode is refused as invalid_action_sequence',()=>{
  assert.deepEqual(actionSequence({action:['click']},undefined,'step 1'),['click']);
  assert.throws(()=>actionSequence({action:['click']},'runtime','step 1'),
    error=>error.diagnostic.code==='invalid_action_sequence');
});
