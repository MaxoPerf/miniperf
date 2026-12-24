// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';

const env=process.env;
const engines={
  // ApacheBench sends the first request of a workload only.
  ab:{skip:!env.MINIPERF_AB_PATH,load:{concurrency:2,iterations:3},hits:{'/slow':6}},
  siege:{skip:!env.MINIPERF_SIEGE_PATH,load:{concurrency:1,iterations:4},hits:{'/slow':2,'/fast':2}},
  // Tsung starts users at a rate, so the server decides how many there were.
  tsung:{skip:!env.MINIPERF_TSUNG_PATH,load:{concurrency:4,'hold-for':'2s'},tier:'request'},
};
// feature: executors/ab executors/siege executors/tsung
for(const [name,{skip,load,hits,tier='transaction'}] of Object.entries(engines)) test(name+': sends its workload and a failing criterion decides the exit code',
  {skip:skip&&'Requires native '+name,timeout:60000},async t=>{
  const seen={};
  const server=createServer((req,res)=>{
    seen[req.url]=(seen[req.url]??0)+1;
    setTimeout(()=>res.writeHead(200,{'Content-Length':'2'}).end('ok'),req.url==='/slow'?400:0);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const dir=await mkdtemp(join(tmpdir(),'engine-'));
  t.after(()=>{server.closeAllConnections();server.close();return rm(dir,{recursive:true,force:true});});
  const url='http://127.0.0.1:'+server.address().port;
  await writeFile(join(dir,'plan.json'),JSON.stringify({
    settings:{'artifacts-dir':'out'},execution:[{executor:name,scenario:'shop',...load}],
    scenarios:{shop:{requests:[url+'/slow',url+'/fast']}},
    reporting:[{module:'passfail',criteria:[
      {subject:'fail',condition:'>',threshold:'0%',tier},{subject:'avg-rt',condition:'>',threshold:'100ms',tier}]}],
  }));
  const {code,output}=await new Promise(done=>execFile(process.execPath,[resolve('dist/cli.js'),'-n','plan.json'],
    {cwd:dir,env:{...env,HOME:dir},timeout:50000},(error,stdout,stderr)=>done({code:error?error.code:0,output:stdout+stderr})));
  assert.equal(code,3,output);
  assert.match(output,/ok\s+fail > 0%/);
  assert.match(output,/FAILED\s+avg-rt > 100ms/);
  if(hits)assert.deepEqual(seen,hits);
  assert.ok(seen['/slow']>1);
  const rows=(await readFile(join(dir,'out/maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
  const measured={};
  for(const {label,outcome,sample_kind,count} of rows)if(outcome==='passed'&&sample_kind===tier&&label!=='COMBINED') {
    const path=label.slice(label.lastIndexOf('/'));
    measured[path]=(measured[path]??0)+count;
  }
  assert.deepEqual(measured,seen);
});
