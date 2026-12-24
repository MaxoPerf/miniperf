// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {executeProject} from '../dist/journey/engine.js';
import {parseProject} from '../dist/journey/project.js';

for(const driver of ['k6-browser','playwright','selenium']){
  test(driver+' preserves source seconds across lagged parallel browser iterations',async t=>{
    const directory=await mkdtemp(join(tmpdir(),'journey-watermark-'));
    t.after(()=>rm(directory,{recursive:true,force:true}));
    t.mock.timers.enable({apis:['Date','setInterval'],now:60000});
    const plan=parseProject(JSON.stringify({version:1,
      execution:[{scenario:'shop',executor:'browser',driver,concurrency:2,iterations:1}],
      scenarios:{shop:{steps:[{go:'https://example.invalid/'},{decide:{ai:'Ready?'},save:'ready'}]}}
    }),join(directory,'shop.yaml'));
    let kpiPath;
    async function runWorkers(_plan,_options,_assignment,_runId,writer){
      kpiPath=writer.kpiPath;
      const sample=(timestampMs,elapsedMs)=>writer.add({timestampMs,elapsedMs,executor:driver,
        scenarioId:'shop',scenarioRef:'shop',sampleKind:'request',stepLabel:'browser',label:'shop',outcome:'passed'});
      const published=Promise.withResolvers();
      // The first worker delivered recent events while the second worker's output was in transit.
      const first=async()=>{
        await sample(10000,10);
        await sample(20000,20);
        t.mock.timers.tick(1000);
        published.resolve();
      };
      const second=async()=>{
        await published.promise;
        assert.equal(await sample(9000,9),9000);
        assert.equal(await sample(10999,30),10999);
      };
      await Promise.all([first(),second()]);
      return {users:2,completed:2,failed:0,directory};
    }
    await executeProject(plan,{directory,signal:t.signal,provider:{decideControl:()=>assert.fail()}},
      undefined,undefined,undefined,runWorkers);
    const rows=(await readFile(kpiPath,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
    assert.deepEqual(rows.filter(row=>row.label==='shop'&&row.outcome==='all')
      .map(row=>[row.timestamp,row.count,row.sum_rt_ms]),[[9,1,9],[10,2,40],[20,1,20]]);
  });
}
