// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runSession} from '../dist/session.js';
import {compilePlan} from '../dist/plan.js';

// The fixture plugins are unsigned and these tests are not about signing. Each test file runs in its own process.
process.env.MINIPERF_ALLOW_UNSIGNED_PLUGINS='1';

async function project(t,contributions,configSchema){
 const dir=await mkdtemp(join(tmpdir(),'plugin-options-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const plugin=join(dir,'node_modules','opt-fixture');await mkdir(plugin,{recursive:true});
 await writeFile(join(plugin,'package.json'),JSON.stringify({name:'opt-fixture',version:'1.0.0',type:'module',exports:'./index.js'}));
 await writeFile(join(plugin,'index.js'),`export const seen=globalThis.__optSeen??=[]; export default {manifest:{id:'opt',packageVersion:'1.0.0',sdkVersion:'^0.1.0',configSchema:${JSON.stringify(configSchema)},hooks:[],sampleKinds:[],controls:[],capabilities:[]},contributions:${contributions}};`);
 return dir;
}
const run=(dir,config)=>runSession(compilePlan(config),config,{projectDir:dir,runId:'run',sessionId:'session',runnerId:'r'});
const strict={type:'object',properties:{target:{type:'string'}},additionalProperties:false};

test('a strict-schema executor accepts a real execution carrying its load shape',async t=>{
 const dir=await project(t,`{executors:{worker:{create(c){globalThis.__optSeen.push(c);return {check:()=>true};}}}}`,strict);
 const config={settings:{plugins:['opt-fixture'],'check-interval':'20ms'},modules:{'opt:worker':{target:'x'}},
  execution:[{executor:'opt:worker',scenario:{},concurrency:2,iterations:1,'hold-for':'1s','ramp-up':'1s',throughput:5,delay:'0s',steps:1}]};
 await run(dir,config);
 assert.equal(globalThis.__optSeen.at(-1).moduleSettings.target,'x');
});

for (const [name,reporting,error] of [
 ['a reporter with create() gets its own validated options per session',[{module:'opt:out',target:'a'}],undefined],
 ['a reporter with create() rejects invalid options',[{module:'opt:out',bogus:1}],/Invalid configuration for opt:out.*bogus|additional properties/],
 ['a reporter without create() refuses options it can never receive',[{module:'opt:plain',target:'a'}],/takes no options/],
]) test(name,async t=>{
 const dir=await project(t,`{executors:{worker:{create(){return {check:()=>true};}}},reporters:{out:{create(c){globalThis.__optSeen.push({reporter:c.target});return {onSample(){}};}},plain:{onSample(){}}}}`,strict);
 const config={settings:{plugins:['opt-fixture'],'check-interval':'20ms'},execution:[{executor:'opt:worker',scenario:{}}],reporting};
 globalThis.__optSeen=[];
 if(error) await assert.rejects(run(dir,config),error); else {
  await run(dir,config);await run(dir,{...config,reporting:[{module:'opt:out',target:'b'}]});
  assert.deepEqual(globalThis.__optSeen.map(x=>x.reporter),['a','b']);
 }
});
