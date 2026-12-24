// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stringify} from 'yaml';
import {compilationInputs} from '../dist/journey/dependencies.js';
import {readProject} from '../dist/journey/project.js';

test('every extractor key marks its destination as replaceable in authored inputs',async t=>{
  const root=await mkdtemp(join(tmpdir(),'mp-extract-inputs-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'shop.yaml');
  // The scenario header map hides the project default until an extraction can replace it.
  const inputs=async(extract,hidden)=>{
    await writeFile(file,stringify({headers:{'x-a':hidden},scenarios:{shop:{variables:{h:{'x-a':'2'}},headers:'${h}',
      steps:[{request:{url:'http://127.0.0.1/',...extract}},{ai:{instruction:'Check'}}]}}}));
    const project=readProject(file);
    return JSON.stringify(compilationInputs(project,project.plans[0]).dependencies);
  };
  assert.equal(await inputs({},'1'),await inputs({},'3'));
  for(const extract of [{extract:{h:'$.a'}},{'extract-jsonpath':{h:'$.a'}},{'extract-regexp':{h:'a=(\\w+)'}},
    {'extract-xpath':{h:'//a'}},{'extract-css-jquery':{h:'a'}}])
    assert.notEqual(await inputs(extract,'1'),await inputs(extract,'3'),Object.keys(extract)[0]);
});
