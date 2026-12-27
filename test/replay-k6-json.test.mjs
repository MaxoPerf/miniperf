// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import {appendFile, mkdtemp, readFile, readdir, rename, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {promisify} from 'node:util';
import {createReplayReader, replayExecutors} from '../dist/executors/replay.js';

const duration='http_req_duration';
const metric=JSON.stringify({type:'Metric',metric:duration,data:{name:duration,type:'trend',contains:'time'}});
const timestamp='2025-01-03T03:04:05.123456789+02:00';
const tags={name:'Read 📖',status:'418',expected_response:'true',scenario:'books'};
function point(metric=duration,value=12.5,labels=tags,time=timestamp) {
  return JSON.stringify({type:'Point',metric,data:{time,value,tags:labels}});
}
async function fixture(t) {
  const dir=await mkdtemp(join(tmpdir(),'k6-import-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'native.points'), events=[];
  const controller=new AbortController();
  const ctx={signal:controller.signal,async emit(e){events.push(e);}};
  const reader=(extra={})=>createReplayReader({scenarioId:'cart',scenarioName:'shop',scenario:{},'data-file':file,...extra});
  return {dir,file,events,ctx,controller,reader};
}

test('streamed k6 JSON detects Metric records, buffers split UTF-8 and counts only HTTP duration points',async t=>{
  const {file,events,ctx,reader}=await fixture(t);
  const input=reader();
  const lines=Buffer.from(['',metric,point('http_reqs',1),point(),point(),point('vus',4),point('vus',6),
    point('data_received',200),point('checks',0),point(duration,27,{url:'fallback',status:'503'},'2025-01-03T01:04:08Z')].join('\r\n'));
  const offset=lines.indexOf('📖')+1;
  await writeFile(file,lines.subarray(0,offset));
  await input.poll(ctx);
  assert.equal(input.format,'k6-json');
  assert.equal(input.seen,0);
  await appendFile(file,lines.subarray(offset,lines.length-3));
  await input.poll(ctx);
  assert.ok(input.seen);
  assert.equal(events.length,0);
  await appendFile(file,lines.subarray(-3));
  await input.poll(ctx,true);
  await input.poll(ctx,true);
  assert.equal(events.length,3);
  assert.deepEqual(events[0],events[1]);
  assert.deepEqual(events[0],{
    kind:'observation',executor:'external-results-loader',scenarioId:'cart',scenarioRef:'shop',
    timestamp:Date.parse(timestamp),timestampMs:Date.parse(timestamp),responseCode:'418',
    elapsedMs:12.5,label:'Read 📖',sampleKind:'transaction',outcome:'passed',concurrency:4,
    evidenceAvailability:'unavailable',partitionId:events[0].partitionId,
    // data_received is per window and spreads evenly over the window's two requests.
    bytes:100
  });
  assert.equal(events[2].label,'fallback');
  assert.equal(events[2].kind,'replay-unclassified');
  assert.equal(events[2].concurrency,0);
});

test('point-only k6 JSON rotates the producer without dropping its last complete record',async t=>{
  const {file,ctx,reader,events}=await fixture(t);
  const input=reader();
  await writeFile(file,point());
  await input.poll(ctx);
  await rename(file,file+'.1');
  await writeFile(file,point(duration,13,{name:'failed',error:'timeout',status:'0'})+'\n');
  await input.poll(ctx);
  assert.equal(events.length,1);
  await input.poll(ctx,true);
  assert.equal(events.length,2);
  assert.deepEqual(events[1].error,{code:'0',message:'timeout'});
  assert.equal(events[1].outcome,'failed_error_code');
  assert.equal(events[1].concurrency,0);
  assert.notEqual(events[0].partitionId,events[1].partitionId);
});

test('replay rejects invalid k6 JSON without disclosing record contents or losing earlier points',async t=>{
  const {file,events,ctx,reader}=await fixture(t);
  for(const invalid of ['{"type":"Point","secret":"never-print"', 'null','{}', '{"source_kind":"kpi"}',
    point(duration,-1),point(duration,'3'),point('vus',1.5),point(duration,10,[]),
    point(duration,10,{status:200}),point(duration,10,tags,'not-a-time'),point(duration,10,tags,'42'),
    point(duration,10,tags,'2025-02-29T13:00:00Z'),point(duration,10,tags,'2025-01-03T24:00:00Z')]){
    events.length=0;
    await writeFile(file,point()+'\n'+invalid);
    await assert.rejects(reader().poll(ctx,true),error=>{
      assert.match(error.message,/k6/);
      assert.doesNotMatch(error.message,/never-print/);
      return true;
    });
    assert.equal(events.length,1,invalid);
  }
  for(const invalid of ['',metric,point('http_reqs',1),'{"metrics":{}}','timeStamp,elapsed,label\n0,4,x']){
    await writeFile(file,invalid);
    await assert.rejects(reader({'data-format':'k6-json'}).poll(ctx,true),/k6/);
  }
  await writeFile(file,point());
  await assert.rejects(async()=>reader({'errors-file':'unrelated.xml'}).poll(ctx,true),/errors-file/);
});

test('tail waits through a partial k6 point and finalizes complete JSON without a final newline',async t=>{
  t.mock.timers.enable({apis:['Date'],now:1000});
  const {dir,file,ctx,events}=await fixture(t);
  const loader=replayExecutors['external-results-loader'].create({
    projectDir:dir,scenarioId:'cart',scenario:{'data-file-pattern':'*.points'},
    tail:true,'results-timeout':'50ms','wait-for-file':'250ms'
  });
  const first=point();
  await writeFile(file,metric+'\n'+first.slice(0,20));
  assert.equal(await loader.check(ctx),false);
  t.mock.timers.tick(100);
  await appendFile(file,first.slice(20)+'\n'+point(duration,11).slice(0,-1));
  assert.equal(await loader.check(ctx),false);
  assert.equal(events.length,0);
  t.mock.timers.tick(25);
  await appendFile(file,'}');
  assert.equal(await loader.check(ctx),false);
  t.mock.timers.tick(51);
  assert.equal(await loader.check(ctx),true);
  await loader.postProcess(ctx);
  assert.deepEqual(events.map(event=>event.elapsedMs),[12.5,11]);
});

test('a final point without a newline is counted once and a malformed tail keeps the earlier points',async t=>{
  const {file,events,ctx,reader}=await fixture(t);
  await writeFile(file,[metric,point(),point(duration,7)].join('\n'));
  await reader().poll(ctx,true);
  assert.deepEqual(events.map(event=>event.elapsedMs),[12.5,7]);
  events.length=0;
  await writeFile(file,[metric,point(),point(duration,7)].join('\n')+'\n{"type":"Point"');
  await assert.rejects(reader().poll(ctx,true),/Invalid k6 JSON/);
  assert.deepEqual(events.map(event=>event.elapsedMs),[12.5,7]);
});

test('a lone duration point without a newline can complete on the idle timeout',async t=>{
  t.mock.timers.enable({apis:['Date'],now:1000});
  const {file,ctx,events}=await fixture(t);
  const loader=replayExecutors['external-results-loader'].create({
    scenarioId:'cart',scenario:{'data-file':file},tail:true,'results-timeout':'20ms','wait-for-file':'500ms'
  });
  await writeFile(file,point());
  assert.equal(await loader.check(ctx),false);
  assert.equal(events.length,0);
  t.mock.timers.tick(30);
  assert.equal(await loader.check(ctx),true);
  assert.equal(events.length,1);
});

test('k6 JSON rejects an incomplete tail on rotation and cannot act as an error sidecar',async t=>{
  const {file,reader,ctx,events}=await fixture(t);
  await writeFile(file,point()+'\n'+point().slice(0,-5));
  const input=reader();
  await input.poll(ctx);
  await rename(file,file+'.1');
  await writeFile(file,point()+'\n');
  await assert.rejects(input.poll(ctx),/Invalid k6 JSON/);
  assert.equal(events.length,1);
  await writeFile(file+'.csv','timeStamp,elapsed,label,success\n1000,1,book,true\n');
  const loader=replayExecutors['external-results-loader'].create({
    scenarioId:'cart',scenario:{},'data-file':file+'.csv','errors-file':file
  });
  await assert.rejects(loader.check(ctx),/errors-file/);
});

test('k6 replay stops on cancellation during delivery',async t=>{
  const {file,ctx,controller,reader}=await fixture(t);
  await writeFile(file,[point(),point(),point()].join('\n'));
  let received=0;
  ctx.emit=async()=>{received++;await new Promise(resolve=>setImmediate(resolve));controller.abort(new Error('cancel fixture'));};
  await assert.rejects(reader().poll(ctx,true),/cancel fixture/);
  assert.equal(received,1);
});

test('native k6 JSON and offline CLI replay produce identical KPI and error rows and criteria exits',
  {skip:!process.env.MINIPERF_K6_PATH && 'requires native k6'},async t=>{
  const {dir}=await fixture(t);
  const hits=[];
  const server=createServer((req,res)=>{
    hits.push(req.url);
    res.writeHead(req.url==='/accepted'?418:req.url==='/unavailable'?503:200);
    res.end('books');
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>server.close());
  const endpoint='http://127.0.0.1:'+server.address().port;
  const cli=resolve('dist/cli.js');
  const script=resolve('test/fixtures/k6/gauge-phases.js');
  async function run(name,execution,scenario,criteria,expected){
    const out=join(dir,name),config=join(dir,name+'.json');
    await writeFile(config,JSON.stringify({
      settings:{artifactsDir:out,captureErrorBodies:false},
      execution:[{scenario:'books',...execution}],scenarios:{books:scenario},reporting:[{module:'passfail',criteria}]
    }));
    const env={...process.env,...(name!=='live' && {MINIPERF_K6_PATH:join(dir,'no-engine')})};
    const result=await promisify(execFile)(process.execPath,[cli,'-n',config],{cwd:dir,env,timeout:30000})
      .then(()=>({code:0}),error=>error);
    assert.equal(result.code,expected,result.stderr+result.stdout);
    // Every invocation creates fresh runner and partition IDs. Preserve their grouping.
    const ids=new Map();
    function normalize(key,value) {
      if(key!=='partition_id' && key!=='runner_id') return value;
      if(!ids.has(value)) ids.set(value,ids.size);
      return ids.get(value);
    }
    const rows=async file=>(await readFile(join(out,file),'utf8')).trim().split('\n').map(line=>{
      const {executor,...metrics}=JSON.parse(line,normalize);
      assert.equal(executor,name==='live'?'k6':'external-results-loader');
      return metrics;
    });
    return {kpis:await rows('maxoperf-kpis.ldjson'),errors:await rows('maxoperf-errors.ldjson')};
  }
  const fail=['fail>0, continue as failed'];
  const live=await run('live',{executor:'k6',env:{TARGET:endpoint}},{script},fail,3);
  assert.deepEqual(hits,['/setup','/success','/unavailable','/accepted','/teardown']);
  server.closeAllConnections();
  await new Promise(done=>server.close(done));
  const path=(await readdir(join(dir,'live'),{recursive:true})).find(f=>f.endsWith('samples.jsonl'));
  assert.ok(path);
  const dataFile=join('live',path);
  const replay={executor:'external-results-loader'};
  const totals=live.kpis.filter(row=>row.label==='COMBINED'&&row.outcome==='all');
  assert.equal(totals.reduce((sum,row)=>sum+row.count,0),5);
  assert.equal(totals.reduce((sum,row)=>sum+row.fail,0),1);
  assert.deepEqual(await run('auto',{...replay,dataFile},{},fail,3),live);
  assert.deepEqual(await run('camel',{...replay,dataFile,dataFormat:'k6-json'},{},['fail>1'],0),live);
  assert.deepEqual(await run('kebab',replay,{'data-file':dataFile,'data-format':'k6-json'},fail,3),live);
});

test('only the dual runtime bridge marker with loopback or native masked URL is excluded in JSON and CSV',async t=>{
  const {file,ctx,reader,events}=await fixture(t);
  const marker='__miniperf_runtime', local='http://127.0.0.1:8123/evaluate';
  const cases=[
    [marker,'runtime',local],
    [marker,'runtime',marker],
    [marker,'runtime',''],
    [marker,'runtime','http://[::1]:8123/evaluate'],
    [marker,'runtime','https://127.0.0.1.example.org/evaluate'],
    [marker,'runtime','not a URL'],
    [marker,'another',local],
    [marker,undefined,local],
    ['customer','runtime',local],
    ['customer',undefined,local],
  ];
  for (const json of [true,false]) {
    const lines=json?[]:['metric_name,timestamp,metric_value,name,url,expected_response,extra_tags'];
    for(const [index,[name,internal,url]] of cases.entries()){
      const extra=internal?'a=b&miniperf_internal='+internal+'&c=d':'x_miniperf_internal=runtime';
      for(const metric of ['http_reqs',duration]){
        const value=metric===duration?index+1:1;
        lines.push(json?point(metric,value,{name,miniperf_internal:internal,url,expected_response:'true',
          extra_tags:'miniperf_internal=runtime'}):
          [metric,1710000000,value,name,url,'true',extra].join(','));
      }
    }
    events.length=0;
    await writeFile(file,lines.join('\n'));
    await reader().poll(ctx,true);
    assert.deepEqual(events.map(e=>e.elapsedMs),[5,6,7,8,9,10]);
  }
});

test('native k6 JSON and CSV keep a user lookup sharing the runtime label and drop the tagged POST',
  {skip:!process.env.MINIPERF_K6_PATH && 'requires native k6'},async t=>{
  const {dir,reader,ctx,events}=await fixture(t);
  const hits=[];
  const server=createServer((req,res)=>{hits.push(req.url);res.end('ok');});
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>server.close());
  const target='http://127.0.0.1:'+server.address().port;
  await writeFile(join(dir,'lookup.js'),[
    "import http from 'k6/http';",
    "export default function(){",
    "  const name='__miniperf_runtime';",
    "  http.get('"+target+"/book',{tags:{name}});",
    "  http.post('"+target+"/evaluate','{}',{tags:{name,miniperf_internal:'runtime'}});",
    "}"
  ].join('\n'));
  await promisify(execFile)(process.env.MINIPERF_K6_PATH,
    ['run','--quiet','--no-usage-report','--address','','--out','json=raw.json','--out','csv=raw.csv','lookup.js'],
    {cwd:dir,timeout:20000});
  assert.deepEqual(hits,['/book','/evaluate']);
  for (const file of ['raw.json','raw.csv']){
    events.length=0;
    await reader({'data-file':join(dir,file)}).poll(ctx,true);
    assert.deepEqual(events.map(e=>[e.label,e.outcome]),[['__miniperf_runtime','passed']]);
  }
});

test('the documented offline replay accepts both YAML spellings and fails closed on a truncated point',async t=>{
  const {dir}=await fixture(t);
  const docs=await readFile(new URL('../docs/native-reports.md',import.meta.url),'utf8');
  const yaml=docs.split('## Replay native k6 JSON')[1].split('```yaml')[1].split('```')[0];
  const cli=resolve('dist/cli.js');
  const failed=point(duration,25,{name:'lookup',status:'503',expected_response:'false'});
  for(const name of ['camel','kebab','corrupt']){
    const content=name==='kebab'?yaml.replace('dataFile:','data-file:').replace('dataFormat:','data-format:'):yaml;
    await writeFile(join(dir,'replay.yaml'),content);
    await writeFile(join(dir,'points.json'),[metric,point(),failed].join('\n')+(name==='corrupt'?'\n{"secret":"never-print"':''));
    const env={...process.env,MINIPERF_K6_PATH:join(dir,'no-engine')};
    await assert.rejects(promisify(execFile)(process.execPath,
      [cli,'-n','-o','settings.artifactsDir='+name,'replay.yaml'],{cwd:dir,env,timeout:15000}),error=>{
      const output=error.stdout+error.stderr;
      assert.equal(error.code,name==='corrupt'?1:3,output);
      if(name==='corrupt') assert.match(output,/Invalid k6 JSON result/);
      assert.doesNotMatch(output,/never-print|no-script-or-requests/);
      return true;
    });
    const rows=(await readFile(join(dir,name,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
    const total=rows.find(row=>row.label==='COMBINED'&&row.outcome==='all');
    assert.equal(total.count,2);
    assert.equal(total.fail,1);
  }
});

test('the CSV of a live k6 run imports with the live request outcomes, labels and codes',
  {skip:(!process.env.MINIPERF_K6_PATH||process.platform==='win32') && 'requires native k6 on a POSIX host'},async t=>{
  const {dir}=await fixture(t);
  const server=createServer((req,res)=>{
    res.writeHead(req.url==='/accepted'?418:req.url==='/unavailable'?503:200);
    res.end('books');
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>{server.closeAllConnections();server.close();});
  // Ask the same native run for a CSV next to the JSON MiniPerf reads live.
  const wrapper=join(dir,'k6-with-csv');
  await writeFile(wrapper,'#!/bin/sh\ncase " $* " in *" run "*) exec "'+process.env.MINIPERF_K6_PATH+'" "$@" --out "csv='+join(dir,'native.csv')+'";; esac\nexec "'+process.env.MINIPERF_K6_PATH+'" "$@"\n',{mode:0o700});
  const cli=resolve('dist/cli.js');
  async function run(name,execution,scenario){
    const out=join(dir,name),config=join(dir,name+'.json');
    await writeFile(config,JSON.stringify({settings:{artifactsDir:out,captureErrorBodies:false},
      execution:[{scenario:'books',...execution}],scenarios:{books:scenario}}));
    await promisify(execFile)(process.execPath,[cli,'-n',config],{cwd:dir,env:{...process.env,MINIPERF_K6_PATH:wrapper},timeout:60000});
    const totals={};
    for(const line of (await readFile(join(out,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n')){
      const row=JSON.parse(line);
      const key=[row.label,row.sample_kind,row.outcome,row.response_code??row.rc??''].join(' ');
      const sum=totals[key]??={count:0,fail:0};
      sum.count+=row.count;sum.fail+=row.fail;
    }
    return totals;
  }
  const live=await run('live',{executor:'k6',env:{TARGET:'http://127.0.0.1:'+server.address().port}},{script:resolve('test/fixtures/k6/gauge-phases.js')});
  server.closeAllConnections();
  await new Promise(done=>server.close(done));
  assert.ok(Object.keys(live).length);
  assert.deepEqual(await run('csv',{executor:'external-results-loader','data-file':'native.csv','data-format':'k6-csv'},{}),live);
});
