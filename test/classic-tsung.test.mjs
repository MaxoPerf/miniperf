// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {classicExecutors} from '../dist/executors/classic.js';
import {compileConfig} from '../dist/config.js';
import {ResultAggregator} from '../dist/results.js';

async function fixture(t) {
  const dir=await mkdtemp(join(process.env.MINIPERF_QUAL_TMP??tmpdir(),'tsung-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const events=[];
  const ctx={signal:t.signal,emit:async e=>events.push(e),reportFailure:()=>{}};
  const prepare=async (scenario,load={})=>{
    const task=classicExecutors.tsung.create({scenarioId:'s',scenarioName:'ref',projectDir:dir,artifactsDir:dir,
      'hold-for':'1s',...load,scenario},ctx);
    await task.prepare(ctx);
    return task;
  };
  return {dir,prepare,ctx,events};
}

test('Tsung rejects invalid session inputs before running',async t=>{
  const {prepare}=await fixture(t);
  const url='http://example.test';
  for (const request of [{method:'TRACE'}, {method:'GET',body:'lost'}, {method:'POST',body:{}},
    {headers:{'X-Invalid':'text\r\nnext'}}, {headers:{Host:'other.test'}}, {headers:{'Content-Length':'2'}},
    {headers:{'X-Duplicate':'a','x-duplicate':'b'}}, {'think-time':'500ms'}, {unknown:true}]) {
    await assert.rejects(prepare({requests:[{url,...request}]}),/tsung/i);
  }
  for(const load of [{'ramp-up':'1s'}, {throughput:5}, {'hold-for':undefined}, {concurrency:0}])
    await assert.rejects(prepare({requests:[url]},load),/tsung/i);
});

// feature: executors/tsung
test('Tsung YAML accepts either think-time spelling and rejects duplicate settings',async t=>{
  const {prepare}=await fixture(t);
  const load=async (defaults,local)=>{
    const source=`execution: [{executor: tsung, scenario: books, holdFor: 1s}]
scenarios:
  books:
    ${defaults}
    requests:
      - url: http://example.test/one
      - url: http://example.test/two
        ${local}
      - url: http://example.test/three
        thinkTime: 0s
`;
    const {config}=await compileConfig(['books.yaml'],{readSource:async()=>({path:'books.yaml',content:source})});
    return prepare(config.scenarios.books);
  };
  for(const [scenario,request] of [['thinkTime','think-time'],['think-time','thinkTime']]){
    const task=await load(scenario+': 3s',request+': 1s');
    const xml=await readFile(task.file,'utf8');
    assert.deepEqual([...xml.matchAll(/<thinktime value="(\d+)"/g)].map(m=>m[1]),['3','1']);
  }
  await assert.rejects(load('thinkTime: 1s','thinkTime: 2s\n        think-time: 2s'),/thinkTime/);
  await assert.rejects(load('thinkTime: 2s\n    think-time: 2s','thinkTime: 1s'),/thinkTime/);
});

test('native Tsung overrides replace only the direct load and preserve the original',async t=>{
  const {prepare,dir}=await fixture(t);
  const script='scenario.xml';
  const prefix='<?xml version="1.0"?><tsung dumptraffic="protocol" backend="text"><clients/><servers/><!-- <load/> --><monitoring/>';
  const suffix='<sessions><session name="preserved"><![CDATA[<load/>]]></session></sessions></tsung>';
  const load='<load><arrivalphase duration="300"/></load>';
  for (const old of [load, '', '<load/>']) {
    const source=prefix+old+suffix;
    await writeFile(join(dir,script),source);
    const task=await prepare({script},{concurrency:4,'hold-for':'2s'});
    const rewritten=await readFile(task.file,'utf8');
    assert.equal(rewritten,prefix+'<load><arrivalphase phase="1" duration="2" unit="second"><users interarrival="0.25" unit="second"/></arrivalphase></load>'+suffix);
    assert.equal(await readFile(join(dir,script),'utf8'),source);
  }
  await writeFile(join(dir,script),prefix+load+suffix);
  assert.equal((await prepare({script},{'hold-for':undefined})).file,join(dir,script));
  await assert.rejects(prepare({script},{concurrency:1,'hold-for':undefined}),/hold-for/);
  for(const source of [prefix+load+load+suffix,prefix+load,prefix.replace('<servers/>','')+suffix,
    '<!-- <tsung dumptraffic="protocol" backend="text"> --><tsung><servers/>'+suffix]) {
    await writeFile(join(dir,script),source);
    await assert.rejects(prepare({script}),/tsung/i);
  }
});

test('Tsung uses local protocol dumps only for a single controller client',async t=>{
  const {dir,prepare}=await fixture(t);
  const generated=await prepare({requests:['http://example.test/ok']});
  const xml=await readFile(generated.file,'utf8');
  assert.match(xml,/dumptraffic="protocol_local"/);
  const script='local.xml';
  await writeFile(join(dir,script),xml);
  assert.equal((await prepare({script},{'hold-for':undefined})).file,join(dir,script));
  for(const unsafe of [
    xml.replace('localhost','remote'),
    xml.replace('use_controller_vm="true"','use_controller_vm="false"'),
    xml.replace('host="localhost"','host="localhost" type="batch"'),
    xml.replace('</clients>','<client host="localhost" use_controller_vm="true"/></clients>'),
    xml.replace(/<clients>.*?<\/clients>/,'<clients/>'),
  ]){
    await writeFile(join(dir,script),unsafe);
    await assert.rejects(prepare({script}),/protocol_local/);
  }
});

test('Tsung rejects a generated session missing its final protocol record',{skip:process.platform==='win32'},async t=>{
  const {dir,prepare,ctx}=await fixture(t);
  const path=join(dir,'incomplete.mjs');
  await writeFile(path,`#!/usr/bin/env node
import {mkdirSync,writeFileSync} from 'node:fs';
mkdirSync('logs/session');
writeFileSync('logs/session/tsung.log','stats: users_count 1 1\\n');
writeFileSync('logs/session/tsung-123456.dump','1797258305.444039;<0.175.0>;1;get;127.0.0.1;/ok;200;124;10.752;-;;;\\n');
`,{mode:0o700});
  const task=await prepare({requests:['http://example.test/ok','http://example.test/bad']},{moduleSettings:{path}});
  try{
    await task.startup(ctx);
    await assert.rejects(async()=>{
      while(!await task.check(ctx))await new Promise(r=>setTimeout(r,10));
    },/expected 2 protocol records.*found 1/i);
  }finally{await task.shutdown(ctx);}
});

test('actual Tsung emits HTTP protocol observations from generated session',{skip:!process.env.MINIPERF_TSUNG_PATH,timeout:60000},async t=>{
  const requests=[];
  const server=createServer(async (req,res)=>{
    const chunks=[];
    for await(const chunk of req)chunks.push(chunk);
    requests.push([req.method,req.url,req.headers['x-store'],req.headers['content-type'],Buffer.concat(chunks).toString()]);
    res.writeHead(req.url==='/bad'?503:200,{'Content-Length':'2'});
    res.end('ok');
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>new Promise(r=>server.close(r)));
  const {dir,prepare,ctx,events}=await fixture(t);
  const origin=`http://127.0.0.1:${server.address().port}`;
  const body='{\r\n\t"title":"Café & <本> 📖"\n}';
  const generated=await prepare({headers:{'X-Store':'main'},requests:[
    {url:origin+'/ok','think-time':'1s'},
    {url:origin+'/bad',method:'post',headers:{'x-store':'override','Content-Type':'application/json'},body},
  ]});
  const xml=await readFile(generated.file,'utf8');
  assert.match(xml,/<thinktime value="1" random="false"\/>/);
  await writeFile(join(dir,'native.xml'),xml.replace('duration="1"','duration="300"'));
  const native=await prepare({script:'native.xml'},{concurrency:1});
  for(const task of [generated,native]){
    requests.length=events.length=0;
    try{
      await task.startup(ctx);
      for(let i=0;!await task.check(ctx);i++){
        assert.ok(i<1000,'Tsung did not finish the short arrival phase');
        await new Promise(r=>setTimeout(r,25));
      }
    }finally{await task.shutdown(ctx);}
    assert.deepEqual(requests,[['GET','/ok','main',undefined,''],['POST','/bad','override','application/json',body]]);
    const samples=events.filter(e=>e.kind==='observation');
    assert.deepEqual(samples.map(e=>e.outcome),['passed','failed_error_code']);
    assert.equal(samples[1].error.code,'503');
    const aggregate=new ResultAggregator();
    for(const sample of samples)aggregate.add(sample);
    const summary=aggregate.snapshot({sampleKind:'request'});
    assert.equal(summary.count,2);
    assert.equal(summary.concurrency,1);
    assert.ok(samples.every(e=>e.elapsedMs>=0&&Number.isSafeInteger(e.timestampMs)&&e.evidenceAvailability==='unavailable'));
  }
});
