// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {k6ApiExport} from '../dist/executors/load/k6-api-export.js';
import {locustApiExport} from '../dist/executors/load/locust-api-export.js';
import {serve} from './api-intent-fixture.mjs';

const step={id:'reserve',method:'POST',url:'https://example.test/items',status:201,authorize:true,assertions:[]};
const plan={scenario:'shop',users:1,iterations:1};
for(const [engine,emit,binary,args] of [
  ['k6',k6ApiExport,process.env.MINIPERF_K6_PATH,['run','--quiet','--no-usage-report','--address','','main.js']],
  ['locust',locustApiExport,process.env.MINIPERF_LOCUST_PATH,['-f','locustfile.py','--headless','--only-summary']],
]){
  test(engine+' rejects plans that could change or repeat a granted request',()=>{
    for(const extra of [{data:{id:'items.id'}},{query:{id:'item'}},{body:'unreviewed'},
      {retry:{attempts:2,statuses:[503],delayMs:1}},{when:{var:'id',equals:'1'}},{cleanup:true}])
      assert.throws(()=>emit({...plan,steps:[{...step,...extra}]},5000),/authorization/);
  });

  test(engine+' refuses a stale acknowledgement even with an authorized response', {timeout:30000,skip:!binary}, async t=>{
    const token=randomBytes(32).toString('base64url');
    const {base,log}=await serve(t,(req,res)=>{
      if(req.url!=='/v2/authorize')return res.writeHead(201).end();
      const stale=req.headers['x-miniperf-attempt']==='0'.repeat(32)?'1':'0';
      res.writeHead(200,{'X-MiniPerf-Attempt':stale.repeat(32)}).end('{"outcome":"authorized"}');
    });
    const files=emit({...plan,steps:[{...step,url:base+'/items'}]},5000);
    const cwd=await mkdtemp(join(tmpdir(),'grant-'));
    t.after(()=>rm(cwd,{recursive:true,force:true}));
    for(const [file,text] of Object.entries(files))await writeFile(join(cwd,file),text);
    const env={PATH:process.env.PATH,HOME:cwd,TMPDIR:cwd,MINIPERF_RUNTIME_PORT:new URL(base).port,
      MINIPERF_RUNTIME_TOKEN:token,MINIPERF_RUNTIME_PROTOCOL:'2'};
    await assert.rejects(promisify(execFile)(binary,args,{cwd,env,timeout:25000,signal:t.signal}),
      error=>Number.isInteger(error.code)&&error.code>0&&!error.killed&&!(error.stdout+error.stderr).includes(token));
    assert.deepEqual(log,[['POST','/v2/authorize',200]]);
  });
}
