// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {copyFileSync,readdirSync} from 'node:fs';
import {mkdir,mkdtemp,readFile,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {basename,join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {stringify} from 'yaml';
import {runNativeApi} from '@maxoperf/miniperf';

// The samples a runtime run streams are application requests only, and importing the engine's own
// result file later counts the same. Locust writes no per-request file that MiniPerf imports.
const engines={
  jmeter:{variable:'JMETER_PATH',file:'results.jtl',format:'jmeter-xml'},
  gatling:{variable:'GATLING_PROJECT',file:'simulation.log',format:'gatling-binary'},
  locust:{variable:'LOCUST_PATH'},
};
for(const [engine,{variable,file,format}] of Object.entries(engines))
  test(engine+' streams only application samples from a runtime run'+(file?' and they match offline import':''),
    {skip:!process.env['MINIPERF_'+variable]&&!(engine==='gatling'&&process.env.MINIPERF_GATLING_PATH)&&'Requires MINIPERF_'+variable,timeout:120000},async t=>{
    const root=await mkdtemp(join(tmpdir(),'api-samples-')),work=join(root,'work');
    await mkdir(work);
    const previous=process.env.TMPDIR;
    // The run directory is removed on return; keep a private parent to copy its result file from.
    process.env.TMPDIR=work;
    t.after(async()=>{
      if(previous===undefined)delete process.env.TMPDIR;else process.env.TMPDIR=previous;
      await rm(root,{recursive:true,force:true});
    });
    let hits=0,decisions=0;
    const server=createServer((req,res)=>{hits++;res.writeHead(200,{'content-type':'application/json'}).end('{"order":"accepted"}');});
    server.listen(0,'127.0.0.1');await once(server,'listening');
    t.after(()=>{server.closeAllConnections();server.close();});
    const url='http://127.0.0.1:'+server.address().port+'/order';
    const yaml=stringify({version:1,execution:[{executor:'http',scenario:'shop',concurrency:2,iterations:2}],
      scenarios:{shop:{steps:[{id:'order',request:{url,status:200}},{id:'review',mode:'runtime',ai:'Was the order accepted?'}]}}});
    const rows=[],copy=join(root,file??'none');
    const provider={async decideApi(_,{observationId}){
      decisions++;
      return {kind:'assertion',schemaVersion:2,observationId,outcome:'pass'};
    }};
    const result=await runNativeApi(yaml,engine,{allowGenerated:true,signal:t.signal,timeoutMs:90000,
      runtime:{allowRuntime:true,maxCalls:4,provider},
      sample:row=>{
        rows.push(row);
        if(file)for(const name of readdirSync(work,{recursive:true}))
          if(basename(name)===file)copyFileSync(join(work,name),copy);
      }}).catch(error=>{
        // The message names only the phase. The place matters when this fails once in many CI runs.
        t.diagnostic('cause: '+error.cause?.stack);
        throw error;
      });
    assert.equal(result.ok,true,JSON.stringify(result));
    assert.deepEqual([hits,decisions,rows.length],[4,4,4]);
    assert.deepEqual(rows.map(row=>[row.label,row.passed]),Array(4).fill(['order',true]));
    if(!file)return;
    const output=join(root,'imported');
    await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'import',copy,'--format',format,'--output',output,'--json'],{cwd:root,timeout:30000});
    const imported=(await readFile(join(output,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(line=>JSON.parse(line))
      .filter(row=>row.label!=='COMBINED'&&row.outcome==='all');
    const total=key=>imported.reduce((sum,row)=>sum+row[key],0);
    assert.deepEqual([...new Set(imported.map(row=>row.label))],['order']);
    assert.deepEqual([total('count'),total('succ'),total('sum_rt_ms')],
      [rows.length,rows.filter(row=>row.passed).length,rows.reduce((sum,row)=>sum+row.elapsedMs,0)]);
  });
