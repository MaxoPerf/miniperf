// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { importVegeta } from '../dist/executors/import-vegeta.js';
import { vegetaExecutor } from '../dist/executors/classic/vegeta.js';

const row = {timestamp:'2026-03-04T11:00:00.123456789+01:00',latency:1234567,code:200,error:'',
  url:'https://demo.test/cart',method:'GET',attack:'private',seq:0};
const encode = (...rows) => Buffer.from(rows.map(value=>JSON.stringify(value)).join('\r\n'));
const read = data => [...importVegeta(data,'checkout','shop')];

// feature: executors/vegeta
test('Vegeta imports fractional milliseconds and separates request failures from lazy EOF',()=>{
  const eof = {...row,seq:1,code:0,url:'',method:'',error:'no targets to attack'};
  const samples = read(encode(row,eof,{...row,code:302},{...row,code:0,error:'private'},
    {...row,code:200,error:'private'},{...row,code:503,error:'private'}));
  const timestamp = Date.parse('2026-03-04T10:00:00.123Z');
  assert.deepEqual(samples[0],{kind:'observation',timestamp,timestampMs:timestamp,scenarioId:'checkout',
    scenarioRef:'shop',executor:'vegeta',sampleKind:'request',outcome:'passed',label:row.url,
    elapsedMs:1.234567,evidenceAvailability:'unavailable',responseCode:'200'});
  assert.deepEqual(samples.map(s=>s.outcome),['passed','passed','failed_error_code','failed_error_code','failed_error_code']);
  assert.equal(samples[2].responseCode,undefined);
  assert.deepEqual(samples[2].error,{code:'0',message:'Network failure'});
  assert.deepEqual(samples[4].error,{code:'503',message:'HTTP 503'});
  assert.ok(!JSON.stringify(samples).includes('private'));
  assert.throws(()=>read(encode(eof)),/without request observations/);
});

test('Vegeta import excludes private exchange data from sample metadata',()=>{
  const [sample] = importVegeta(encode({...row,url:'https://user:private@demo.test/cart?token=private#private',
    headers:{Authorization:['private']},body:'cHJpdmF0ZQ==',error:'private'}),'checkout');
  assert.equal(sample.scenarioRef,undefined);
  assert.ok(sample.label.startsWith(row.url));
  assert.doesNotMatch(JSON.stringify(sample),/private|user:|cHJpdmF0ZQ==/);
});

test('Vegeta rejects malformed rows without echoing private data or dropping final corruption',()=>{
  for(const change of [{code:-1},{code:99},{code:1000},{code:'200'},{code:200.1},{error:null},
    {latency:-1},{latency:0.1},{latency:null},{timestamp:'2026-02-31T12:00:00Z'},{timestamp:'1'},
    {url:''},{url:'private'},{url:'http://demo.test/\nprivate'}]){
    assert.throws(()=>read(encode({...row,...change})),/^Error: Invalid vegeta result/);
  }
  for(const bad of [Buffer.from('{"private":'),Buffer.from('[]'),Buffer.from('null'),Buffer.from([255])]){
    const samples = importVegeta(Buffer.concat([encode(row),Buffer.from('\n'),bad]),'checkout');
    assert.equal(samples.next().value.outcome,'passed');
    assert.throws(()=>samples.next(),/^Error: Invalid vegeta result$/);
  }
  assert.throws(()=>read(Buffer.from(' \r\n')),/without request observations/);
});

const binary = process.env.MINIPERF_VEGETA_PATH;
test('native Vegeta encode output replays the same observations after target shutdown',
  {skip:!binary || process.platform==='win32',timeout:20000},async t=>{
    const dir = await mkdtemp(join(tmpdir(),'vegeta-replay-'));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const target = createServer((request,response)=>{
      response.writeHead(request.url.startsWith('/ok')?200:503,{'Set-Cookie':'private'});
      response.end('private');
    });
    target.listen(0,'127.0.0.1');
    await once(target,'listening');
    const base = 'http://127.0.0.1:'+target.address().port;
    const wrapper = join(dir,'record.cjs'), saved = join(dir,'results.jsonl');
    await writeFile(wrapper,[
      '#!/usr/bin/env node',
      'const args = process.argv.slice(2);',
      'const output = require("node:child_process").execFileSync(process.env.MINIPERF_VEGETA_PATH,args);',
      'if(args[0]==="encode") require("node:fs").writeFileSync('+JSON.stringify(saved)+',output);',
      'process.stdout.write(output);',
    ].join('\n'),{mode:0o700});
    const live = [];
    const context = {signal:AbortSignal.timeout(14000),emit:async event=>live.push(event)};
    const instance = vegetaExecutor.create({scenarioId:'checkout',scenarioName:'shop',moduleSettings:{path:wrapper},
      throughput:2,'hold-for':'1s',scenario:{requests:[base+'/ok',base+'/fail?token=private']}},context);
    try {
      await instance.prepare(context);
      await instance.startup(context);
      while(!await instance.check(context))await delay(20,null,{signal:context.signal});
    } finally {
      target.close();
      await instance.shutdown(context);
    }
    const raw = await readFile(saved);
    assert.ok(raw.includes('private'));
    const imported = read(raw);
    assert.deepEqual(imported.map(e=>e.responseCode).sort(),['200','503']);
    assert.doesNotMatch(JSON.stringify(imported),/private/);
    assert.deepEqual(imported,live);
  });
