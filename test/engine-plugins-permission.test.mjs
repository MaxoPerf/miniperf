// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {compileJourney,inspectFrozenPlan} from '../dist/journey/api.js';

// A plugin module that leaves a marker when it is imported.
const plugin=`import {writeFileSync} from 'node:fs';
writeFileSync(new URL('../imported.txt',import.meta.url),'x');
export const contributions={transports:{t:{create:()=>({send:async()=>({status:200,headers:{},body:[]})})}}};
`;
function project(t,top,step=''){
  const root=mkdtempSync(join(tmpdir(),'engine-permission-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const files={
    'plugins/burst.mjs':plugin,
    'buy.yaml':`${top}execution:\n  - scenario: buy\nscenarios:\n  buy:${step}\n    steps:\n    - request: {url: "http://127.0.0.1:9/", status: 200}\n`,
  };
  for(const [name,text] of Object.entries(files)){
    mkdirSync(dirname(join(root,name)),{recursive:true});
    writeFileSync(join(root,name),text);
  }
  return root;
}
async function inspect(root){
  const file=join(root,'buy.yaml'),signal=new AbortController().signal;
  await compileJourney(file,{signal});
  return inspectFrozenPlan(file,signal);
}

test('the plan report lists plugins for a plugin list and for a plugin part, and loads neither',async t=>{
  for(const root of [project(t,'plugins: [./plugins/burst.mjs]\n'),project(t,'','\n    transport: {plugin: "burst:t"}')]){
    const plan=await inspect(root);
    assert.deepEqual(plan.permissions,['plugins']);
    assert.equal(existsSync(join(root,'imported.txt')),false,'the plugin file was imported');
  }
});

test('the plan report of a journey without plugins lists no plugins permission',async t=>{
  assert.deepEqual((await inspect(project(t,''))).permissions,[]);
});
