// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,relative,resolve} from 'node:path';
import {classicExecutors} from '../dist/executors/classic.js';

test('vegeta rejects concurrency as a misleading rate override',async t=>{const dir=await mkdtemp(join(tmpdir(),'vegeta-'));t.after(()=>rm(dir,{recursive:true,force:true}));const ctx={signal:new AbortController().signal,emit:async()=>{},reportFailure:()=>{}};const instance=classicExecutors.vegeta.create({scenarioId:'s',artifactsDir:dir,concurrency:2,throughput:2,'hold-for':'1s',scenario:{requests:['http://example.test']}},ctx);await assert.rejects(instance.prepare(ctx),/concurrency/i);});

test('actual vegeta produces scoped success and response failure observations', {skip:!process.env.MINIPERF_VEGETA_PATH},async t=>{
 let hits=0;const server=createServer((_req,res)=>{hits++;res.writeHead(hits===1?200:503,{'Content-Length':'2'});res.end('ok');});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const dir=await mkdtemp(join(tmpdir(),'vegeta-'));t.after(()=>rm(dir,{recursive:true,force:true}));const events=[];const ctx={signal:new AbortController().signal,emit:async e=>events.push(e),reportFailure:()=>{}};
 const instance=classicExecutors.vegeta.create({scenarioId:'s',scenarioName:'ref',artifactsDir:dir,throughput:2,'hold-for':'1s',scenario:{requests:[`http://127.0.0.1:${server.address().port}/case`]}},ctx);
 try{await instance.prepare(ctx);await instance.startup(ctx);let done=false;for(let n=0;n<400&&!done;n++){done=await instance.check(ctx);if(!done)await new Promise(r=>setTimeout(r,20));}assert.equal(done,true);}finally{await instance.shutdown(ctx);}
 assert.equal(hits,2);const samples=events.filter(e=>e.kind==='observation');assert.equal(samples.length,2);assert.deepEqual(samples.map(e=>e.outcome),['passed','failed_error_code']);assert.deepEqual(samples.map(e=>e.responseCode),['200','503']);assert.equal(samples[1].error.code,'503');assert.ok(samples.every(e=>e.evidenceAvailability==='unavailable'));
});

const native = {skip:!process.env.MINIPERF_VEGETA_PATH,timeout:30000};
test('native HTTP targets resolve @body from the project, record status and fail closed on missing assets',native,async t=>{
  const root=await mkdtemp(join(tmpdir(),'vegeta-native-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const project=join(root,'suite'), assets=join(project,'assets'), scratch=join(root,'tmp');
  await mkdir(assets,{recursive:true});
  await mkdir(scratch);
  const hits=[];
  const server=createServer(async(req,res)=>{
    const chunks=[];
    for await (const chunk of req) chunks.push(chunk);
    hits.push({method:req.method,url:req.url,type:req.headers['content-type'],body:Buffer.concat(chunks)});
    res.writeHead(req.url==='/stock'?201:503).end();
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin='http://127.0.0.1:'+server.address().port;
  const payload=Buffer.concat([Buffer.from('native-payload'),Buffer.from([0,255,10])]);
  const bodyFile=join(assets,'book.bin'), targetsFile=join(assets,'targets.http');
  const targets=`POST ${origin}/stock\nContent-Type: application/octet-stream\n@assets/book.bin\n\nGET ${origin}/missing\n`;
  await writeFile(bodyFile,payload);
  await writeFile(targetsFile,targets);
  async function run(name) {
    const out=join(root,name);
    const file=join(project,'run.json');
    await writeFile(file,JSON.stringify({
      settings:{'artifacts-dir':out,'check-interval':'25ms'},
      execution:[{executor:'vegeta',scenario:'shop',throughput:2,'hold-for':'1s'}],
      scenarios:{shop:{script:'assets/targets.http'}},
      reporting:[{module:'passfail',criteria:[{tier:'request',subject:'fail',condition:'>',threshold:0,stop:false}]}],
    }));
    const result=await promisify(execFile)(process.execPath,[resolve(import.meta.dirname,'../dist/cli.js'),'-n',file],{
      cwd:root,env:{...process.env,TMPDIR:scratch,TEMP:scratch,TMP:scratch},signal:t.signal,timeout:10000,
    }).then(data=>({...data,code:0}),error=>error);
    const log=result.stdout+result.stderr;
    assert.doesNotMatch(log,/native-payload/);
    assert.deepEqual(await readdir(scratch),[]);
    assert.equal(await readFile(targetsFile,'utf8'),targets);
    return {out,log,code:result.code};
  }
  const measured=await run('measured');
  assert.equal(measured.code,3,measured.log);
  assert.deepEqual(hits,[
    {method:'POST',url:'/stock',type:'application/octet-stream',body:payload},
    {method:'GET',url:'/missing',type:undefined,body:Buffer.alloc(0)},
  ]);
  assert.deepEqual(await readFile(bodyFile),payload);
  const rows=(await readFile(join(measured.out,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
  const named=rows.filter(r=>r.executor==='vegeta' && r.sample_kind==='request' && r.label!=='COMBINED' && r.outcome!=='all');
  assert.deepEqual(named.map(r=>[r.label,r.outcome,r.count]).sort(),[
    [origin+'/missing','failed_error_code',1],[origin+'/stock','passed',1],
  ]);
  await rm(bodyFile);
  const missing=await run('missing');
  assert.equal(missing.code,1,missing.log);
  assert.match(missing.log,/vegeta exited/i);
  assert.equal(hits.length,2);
});

test('native target format cannot silently fall back to HTTP on a malformed setting',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'vegeta-format-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'targets'),'GET http://127.0.0.1/\n');
  const ctx={signal:t.signal,emit:async()=>{},reportFailure:err=>{throw err;}};
  for (const format of [false,null,{},'yaml']) {
    const instance=classicExecutors.vegeta.create({
      scenarioId:'suite',projectDir:dir,throughput:1,'hold-for':'1s',
      moduleSettings:{format},scenario:{script:'targets'},
    },ctx);
    try {await assert.rejects(instance.prepare(ctx),/Unsupported vegeta target format/);}
    finally {await instance.shutdown(ctx);await instance.postProcess(ctx);}
  }
});

test('project-relative Vegeta executable resolves for both attack and decode',native,async t=>{
  const root=await mkdtemp(join(tmpdir(),'vegeta-bin-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const project=join(root,'nested','suite');
  await mkdir(project,{recursive:true});
  const server=createServer((req,res)=>res.writeHead(204).end());
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  await writeFile(join(project,'targets.jsonl'),JSON.stringify({
    method:'GET',url:'http://127.0.0.1:'+server.address().port+'/',
  })+'\n');
  const events=[];
  const ctx={signal:t.signal,emit:async e=>events.push(e),reportFailure:err=>{throw err;}};
  const instance=classicExecutors.vegeta.create({
    scenarioId:'suite',projectDir:project,throughput:1,'hold-for':'1s',
    moduleSettings:{format:'json',path:relative(project,resolve(process.env.MINIPERF_VEGETA_PATH))},
    scenario:{script:'targets.jsonl'},
  },ctx);
  try {
    await instance.prepare(ctx);
    await instance.startup(ctx);
    while (!await instance.check(ctx)) {
      t.signal.throwIfAborted();
      await new Promise(resolve=>setTimeout(resolve,25));
    }
  } finally {await instance.shutdown(ctx);await instance.postProcess(ctx);}
  assert.deepEqual(events.map(e=>e.responseCode),['204']);
});
