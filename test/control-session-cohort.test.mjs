// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runSession} from '../dist/session.js';
import {compilePlan} from '../dist/plan.js';
import {ActiveControlRegistry} from '../dist/controls/registry.js';

test('session exposes a scoped cohort from plugin lifecycle and removes it after stop',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'cohort-session-'));t.after(()=>rm(dir,{recursive:true,force:true}));const plugin=join(dir,'node_modules','cohort-fixture');await mkdir(plugin,{recursive:true});
 await writeFile(join(plugin,'package.json'),JSON.stringify({name:'cohort-fixture',version:'1.0.0',type:'module',exports:'./index.js'}));
 const control=new URL('../dist/control.js',import.meta.url).href;
 await writeFile(join(plugin,'index.js'),`import {CohortController} from ${JSON.stringify(control)}; export default {manifest:{id:'cohort-fixture',packageVersion:'1.0.0',sdkVersion:'^0.1.0',configSchema:{type:'object'},hooks:[],sampleKinds:[],controls:[],capabilities:[]},contributions:{executors:{worker:{create(c){let cohort;return {async prepare(ctx){cohort=new CohortController({runId:c.runId,sessionId:c.sessionId,runnerId:c.runnerId,scenarioId:c.scenarioId,createWork:i=>i,throughputUnit:'iterations/s',execute:async(_,x)=>new Promise(resolve=>x.signal.addEventListener('abort',resolve,{once:true}))});ctx.registerCohort(cohort,['concurrency','stop']);},async startup(){cohort.start(1);},async check(){return cohort.snapshot().complete;},async shutdown(){if(!cohort.snapshot().complete){const s=cohort.snapshot();await cohort.command({runId:c.runId,sessionId:c.sessionId,revision:s.revision+1,previousRevision:s.revision,correlationId:'shutdown',kind:'stop',mode:'force'});}}};}}}}};`);
 const controls=new ActiveControlRegistry({runId:'run',sessionId:'session'});const config={settings:{plugins:['cohort-fixture'],pluginTrust:{allowUnsigned:true},'check-interval':'20ms'},execution:[{executor:'cohort-fixture:worker',scenario:{}}]};
 const running=runSession(compilePlan(config),config,{projectDir:dir,controls,runId:'run',sessionId:'session',runnerId:'r'});
 for(let i=0;i<200&&!controls.targets().some(x=>x.observed?.workers?.length);i++)await new Promise(r=>setTimeout(r,10));
 const actor=controls.targets()[0];assert.equal(actor.scenarioId,'execution-1');assert.deepEqual(actor.capabilities.map(x=>x.kind),['concurrency','stop']);
 const receipt=await controls.command(actor.actorId,{runId:'run',sessionId:'session',revision:1,previousRevision:0,correlationId:'stop',kind:'stop',mode:'force',deadlineMs:1000});assert.equal(receipt.status,'applied');await running;assert.equal(controls.targets().length,0);
});
