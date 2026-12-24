// tier: e2e
import assert from 'node:assert/strict';
import test from 'node:test';
import {stringify} from 'yaml';
import {detectCorrelationDrift} from '../dist/journey/api-correlation-drift.js';

const yaml=stringify({
  version:1,
  execution:[{executor:'http',scenario:'shop',concurrency:1,iterations:1}],
  scenarios:{shop:{steps:[
    {id:'open',request:{url:'https://example.test/open',status:200,extract:{order:'$.order.id',ref:{header:'X-Order-Id'}}}},
    {id:'lookup',request:{url:'https://example.test/lookup',status:200,query:{ref:'${order}',r:'${ref}'}}},
  ]}},
});
const run=(body,responseHeaders={'x-order-id':'ok'})=>[
  {id:'open',url:'https://example.test/open',status:200,body:JSON.stringify(body),responseHeaders},
  {id:'lookup',url:'https://example.test/lookup?ref=x',status:200,body:'{}'},
];

test('a renamed field is reported with a reviewable repair and nothing is applied',()=>{
  const report=detectCorrelationDrift(yaml,run({order:{orderId:'SECRET-VALUE-1',note:'x'}}));
  assert.deepEqual(report.drifted,[{step:'open',variable:'order',selector:'$.order.id',reason:'missing',
    repair:{selector:'$.order.orderId',diff:'-      order: $.order.id\n+      order: $.order.orderId'}}]);
  assert.doesNotMatch(JSON.stringify(report),/SECRET-VALUE/);
});

test('an intact binding reports no drift', ()=>{
  assert.deepEqual(detectCorrelationDrift(yaml,run({order:{id:'A'}})).drifted,[]);
});

test('ambiguous renames, missing headers and malformed bodies get no repair candidate',()=>{
  const two=detectCorrelationDrift(yaml,run({order:{orderId:'A',itemId:'B'}})).drifted[0];
  assert.equal(two.reason,'missing');
  assert.equal(two.repair,undefined);
  const gone=detectCorrelationDrift(yaml,run({order:{id:'A'}},{})).drifted;
  assert.deepEqual(gone,[{step:'open',variable:'ref',selector:'header:x-order-id',reason:'missing'}]);
  const bad=[{...run({})[0],body:'{"order":'},run({})[1]];
  assert.equal(detectCorrelationDrift(yaml,bad).drifted[0].reason,'malformed');
  assert.equal(detectCorrelationDrift(yaml,run({order:{id:{nested:1}}})).drifted[0].reason,'missing');
});

test('a recording that does not match the plan is rejected',()=>{
  assert.throws(()=>detectCorrelationDrift(yaml,run({}).slice(1)),/Invalid API drift recording/);
  assert.throws(()=>detectCorrelationDrift(yaml,run({}).map(e=>({...e,id:'other'}))),/Invalid API drift recording/);
});

test('unchecked selector kinds are reported, never assumed intact',()=>{
  const other=stringify({version:1,execution:[{executor:'http',scenario:'s',concurrency:1,iterations:1}],scenarios:{s:{steps:[
    {id:'a',request:{url:'https://example.test/a',status:200,extract:{v:{xml:'/o/i'}}}},
    {id:'b',request:{url:'https://example.test/b',status:200,query:{q:'${v}'}}},
  ]}}});
  const report=detectCorrelationDrift(other,[{id:'a',status:200,body:'<o/>'},{id:'b',status:200,body:''}]);
  assert.deepEqual(report.drifted,[{step:'a',variable:'v',selector:'xml:/o/i',reason:'unchecked'}]);
});

// feature: cliFlags/repair
test('plan --correlate FILE --repair prints the diff, exits 1 on drift and never writes the project', async t=>{
  const {execFile}=await import('node:child_process');
  const {promisify}=await import('node:util');
  const {mkdtemp,readFile,rm,writeFile}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const cwd=await mkdtemp(join(tmpdir(),'drift-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  await writeFile(join(cwd,'api.yaml'),yaml);
  await writeFile(join(cwd,'fresh.json'),JSON.stringify(run({order:{orderId:'SECRET-VALUE-1'}})));
  const cli=join(import.meta.dirname,'../dist/cli.js');
  const result=await promisify(execFile)('node',[cli,'plan',join(cwd,'api.yaml'),'--correlate',join(cwd,'fresh.json'),'--repair','--json'],{cwd}).catch(error=>error);
  assert.equal(result.code,1);
  const report=JSON.parse(result.stdout);
  assert.equal(report.drifted[0].repair.selector,'$.order.orderId');
  assert.doesNotMatch(result.stdout+result.stderr,/SECRET-VALUE/);
  assert.equal(await readFile(join(cwd,'api.yaml'),'utf8'),yaml);
});

test('--repair without plan --correlate FILE is a usage error, not ignored', async t=>{
  const {execFile}=await import('node:child_process');
  const {promisify}=await import('node:util');
  const {mkdtemp,rm,writeFile}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const cwd=await mkdtemp(join(tmpdir(),'drift-usage-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  await writeFile(join(cwd,'api.yaml'),yaml);
  const cli=join(import.meta.dirname,'../dist/cli.js');
  for(const args of [['plan','api.yaml','--repair'],['compile','api.yaml','--repair','--correlate','x.json'],['plan','api.yaml','--repair','--correlate','']]){
    const result=await promisify(execFile)('node',[cli,...args],{cwd}).catch(error=>error);
    assert.notEqual(result.code,0,args.join(' '));
    assert.match(result.stderr,/Use --repair with plan FILE --correlate FRESH\.json/,args.join(' '));
  }
});
