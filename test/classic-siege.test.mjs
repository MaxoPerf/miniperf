// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {classicExecutors} from '../dist/executors/classic.js';
import {siegeReportLines} from '../dist/executors/classic/siege.js';

test('recognizes the paired native first-run notice and preserves other stdout for validation', () => {
  const home='/tmp/first use';
  const notice='New configuration template added to '+home+'/.siege';
  const guide='Run siege -C to view the current settings in that file';
  const row='   0,HTTP/1.1,200,  0.00,      2,http://127.0.0.1/probe,0,2026-12-11 03:29:32';
  const colored='\x1b[0;34m'+row+'\x1b[0m';
  assert.deepEqual(siegeReportLines([notice,guide,colored].join('\r\n'),home),[row]);
  assert.deepEqual(siegeReportLines(colored,home),[row]);
  assert.deepEqual(siegeReportLines([notice,row].join('\n'),home),[notice,row]);
  assert.deepEqual(siegeReportLines([notice,guide,row].join('\n'),'/tmp/someone'),[notice,guide,row]);
});

test('siege refuses unsupported native request properties', async t => {
  const dir=await mkdtemp(join(tmpdir(),'siege-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const ctx={signal:new AbortController().signal,emit:async()=>{},reportFailure:()=>{}};
  const task=classicExecutors.siege.create({scenarioId:'s',artifactsDir:dir,iterations:1,scenario:{requests:[{url:'http://example.test',method:'POST'}]}},ctx);
  await assert.rejects(task.prepare(ctx),/unsupported/i);
});

test('native siege CSV records preserve observed status and timing', {skip:!process.env.MINIPERF_SIEGE_PATH}, async t => {
  const seen=[];const server=createServer((req,res)=>{seen.push(req.url);res.writeHead(503,{'Content-Length':'2'});res.end('no');});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
  const dir=await mkdtemp(join(tmpdir(),'siege-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const ctx={signal:new AbortController().signal,emit:async e=>events.push(e),reportFailure:()=>{}};const events=[];
  const task=classicExecutors.siege.create({scenarioId:'s',scenarioName:'ref',artifactsDir:dir,iterations:1,concurrency:1,scenario:{requests:[`http://127.0.0.1:${server.address().port}/failure`]}},ctx);
  try {await task.prepare(ctx);await task.startup(ctx);let done=false;for(let i=0;i<200&&!done;i++){done=await task.check(ctx);if(!done)await new Promise(r=>setTimeout(r,20));}assert.equal(done,true);}
  finally{await task.shutdown(ctx);}
  assert.deepEqual(seen,['/failure']);const sample=events.find(e=>e.kind==='observation');assert.equal(sample.outcome,'failed_error_code');assert.equal(sample.error.code,'503');assert.ok(sample.timestampMs>0);assert.ok(sample.elapsedMs>=0);assert.equal(sample.evidenceAvailability,'unavailable');
});

// integration feature: executors/siege
test('native siege distinguishes successful and failed responses on one URL', {skip:!process.env.MINIPERF_SIEGE_PATH}, async t => {
  let hits=0;const server=createServer((_req,res)=>{hits++;res.writeHead(hits===1?200:503,{'Content-Length':'2'});res.end('ok');});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
  const dir=await mkdtemp(join(tmpdir(),'siege-'));t.after(()=>rm(dir,{recursive:true,force:true}));const events=[];const ctx={signal:new AbortController().signal,emit:async e=>events.push(e),reportFailure:()=>{}};
  const task=classicExecutors.siege.create({scenarioId:'s',artifactsDir:dir,iterations:2,concurrency:1,scenario:{requests:[`http://127.0.0.1:${server.address().port}/case`]}},ctx);
  try {await task.prepare(ctx);await task.startup(ctx);let done=false;for(let i=0;i<200&&!done;i++){done=await task.check(ctx);if(!done)await new Promise(r=>setTimeout(r,20));}assert.equal(done,true);}
  finally{await task.shutdown(ctx);}
  assert.equal(hits,2);assert.deepEqual(events.filter(e=>e.kind==='observation').map(e=>[e.outcome,e.responseCode]),[['passed','200'],['failed_error_code','503']]);
});

test('Siege prepares URL-only GETs, preserves scenario delay and reports ignored labels once', async t => {
  const dir=await mkdtemp(join(tmpdir(),'siege-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const events=[];
  const ctx={signal:t.signal,emit:async e=>events.push(e)};
  const first='https://shop.example/one',second='https://shop.example/two';
  const task=classicExecutors.siege.create({
    scenarioId:'s',artifactsDir:dir,concurrency:3,'hold-for':'1500ms',
    scenario:{'think-time':'500ms',requests:[
      {method:'GET',label:'PRIVATE',url:first},{method:'get',label:'PRIVATE2',url:second},
    ]},
  },ctx);
  await task.prepare(ctx);
  const file=join(dir,(await readdir(dir))[0],'urls.txt');
  assert.equal(await readFile(file,'utf8'),first+'\n'+second+'\n');
  assert.deepEqual(task.args,['--concurrent','3','--time','2S','--delay','0.5','--file',file]);
  const warnings=events.filter(e=>e.kind==='diagnostic'&&e.severity==='warning');
  assert.equal(warnings.length,1);
  assert.match(warnings[0].message,/label/i);
  assert.doesNotMatch(warnings[0].message,/PRIVATE|shop\.example/);
});

test('Siege rejects ambiguous native directives and unsupported request semantics before execution', async t => {
  const dir=await mkdtemp(join(tmpdir(),'siege-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const ctx={signal:t.signal,emit:async()=>{}};
  const url='https://shop.example/cart';
  for(const entry of [
    url+' POST payload', url+'\tGET', url+'\0', url+'\\x', 'https:cart',
    {url,method:'HEAD'}, {url,method:null}, {url,label:42}, {url,label:''},
    {url,method:'GET',body:'ignored'}, {url,assert:['ok']}, {transaction:'nested',do:[url]},
  ]){
    const task=classicExecutors.siege.create({scenarioId:'s',iterations:1,artifactsDir:dir,
      scenario:{requests:[url,entry]}},ctx);
    await assert.rejects(task.prepare(ctx),/siege/i,JSON.stringify(entry));
  }
});

test('Siege rejects empty limits and unsafe substitutions instead of launching a default workload', async t => {
  const dir=await mkdtemp(join(tmpdir(),'siege-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const ctx={signal:t.signal,emit:async()=>{}};
  const scenario={requests:['https://shop.example/$(ITEM)'],variables:{ITEM:'books'}};
  for(const [options,reason] of [
    [{'hold-for':'0s'},/hold-for/],
    [{iterations:1,'hold-for':''},/hold-for/],
    [{iterations:null,'hold-for':'10s'},/iterations/],
    [{iterations:1,concurrency:null},/concurrency/],
    [{iterations:1,scenario:{...scenario,variables:{ITEM:'books POST payload'}}},/variable/],
  ]){
    const task=classicExecutors.siege.create({scenarioId:'s',artifactsDir:dir,scenario,...options},ctx);
    await assert.rejects(task.prepare(ctx),reason);
  }
});

// feature: executors/siege
test('Siege CLI runs explicit GET repetitions with a zero hold and keeps the measured URL label',
  {skip:!process.env.MINIPERF_SIEGE_PATH,timeout:20000},async t=>{
    const dir=await mkdtemp(join(tmpdir(),'siege-'));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const hits=[];
    const server=createServer((req,res)=>{
      hits.push([req.method,req.url,req.headers['x-scope']]);
      res.writeHead(200,{'Content-Length':2}).end('ok');
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    t.after(()=>{server.close();server.closeAllConnections();});
    const origin='http://127.0.0.1:'+server.address().port;
    await writeFile(join(dir,'load.yaml'),`settings: {artifactsDir: out}
execution:
  - {executor: siege, scenario: books, concurrency: 2, iterations: 2, holdFor: 0s}
scenarios:
  books:
    headers: {X-Scope: catalog}
    requests:
      - {method: GET, label: Shelf, url: "${origin}/books?sort=title"}
`);
    const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
    await promisify(execFile)(process.execPath,[cli,'-n','load.yaml'],{
      cwd:dir,env:{...process.env,HOME:dir},signal:t.signal,timeout:15000,
    });
    assert.deepEqual(hits,Array(4).fill(['GET','/books?sort=title','catalog']));
    const rows=(await readFile(join(dir,'out','maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse)
      .filter(row=>row.outcome==='all'&&row.label!=='COMBINED');
    assert.equal(rows.reduce((n,row)=>n+row.count,0),4);
    assert.ok(rows.every(row=>row.label===origin+'/books'&&row.concurrency===2&&row.bytes===2*row.count));
    assert.match(await readFile(join(dir,'out','miniperf.log'),'utf8'),/WARNING.*Siege.*label/i);
  });

// integration feature: executors/siege
for(const [name,rows,expected] of [['keeps the saved rows of',1,'warning'],['reports',0,'error']])
  test(`a Siege that does not end by itself is stopped after its time: ${name} a stuck run`,{skip:process.platform==='win32'},async t=>{
    const dir=await mkdtemp(join(tmpdir(),'siege-'));t.after(()=>rm(dir,{recursive:true,force:true}));
    const row='   0,HTTP/1.1,200,  0.05,      2,https://shop.example/one,0,2026-12-28 01:16:36';
    const fake=join(dir,'siege');
    // Like the real one: it ignores SIGINT, and its last row is half written.
    await writeFile(fake,`#!${process.execPath}\nprocess.on('SIGINT',()=>{});process.stdout.write(${JSON.stringify(rows?row+'\n'+row.slice(0,-9):'')});setInterval(()=>{},1000);\n`,{mode:0o755});
    const events=[],ctx={signal:t.signal,emit:async e=>events.push(e)};
    const task=classicExecutors.siege.create({scenarioId:'s',artifactsDir:dir,concurrency:1,'hold-for':'1s',moduleSettings:{path:fake},scenario:{requests:['https://shop.example/one']}},ctx);
    await task.prepare(ctx);const before=performance.now();await task.startup(ctx);t.after(()=>task.shutdown(ctx));
    assert.ok(task.deadline>=before+11_000&&task.deadline<before+13_000,'one planned second and ten more');
    while(rows&&!(await readFile(join(task.dir,'stdout.log'),'utf8')).includes('\n'))await new Promise(r=>setTimeout(r,20));
    assert.equal(await task.check(ctx),false);assert.equal(task.stuck,false,'not before its time');
    task.deadline=0;
    const end=async()=>{while(!await task.check(ctx))await new Promise(r=>setTimeout(r,20));};
    if(expected==='error')return assert.rejects(end(),/did not end 10 seconds after its planned time.*not saved any results/);
    await end();
    assert.equal(events.filter(e=>e.kind==='observation').length,1);
    assert.match(events.find(e=>e.severity==='warning').message,/did not end 10 seconds after its planned time.*can be missing/);
  });
