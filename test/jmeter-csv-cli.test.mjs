// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import { csvFixture } from './fixtures/jmeter-csv.mjs';

const cli=resolve('dist/cli.js');
const run=promisify(execFile);
const tool=process.env.MINIPERF_JMETER_PATH;
const live={skip:tool?false:'requires JMeter 5.6.3',timeout:120_000};
async function setup(t) {
  const root=await mkdtemp(join(tmpdir(),'jmeter-csv-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const witness=await csvFixture(root); t.after(witness.close);
  const primary=join(witness.config,'plan.yml'), secondary=join(witness.files,'inputs.yml');
  await writeFile(secondary,'{}\n');
  let id=0;
  async function execute(scenarios,iterations=5,concurrency=1,settings={},module={}) {
    const artifacts=join(root,'artifacts-'+id++);
    const config={settings:{'artifacts-dir':artifacts,...settings},modules:{jmeter:{path:tool ?? 'missing-jmeter',...module}},
      execution:[{scenario:'orders',executor:'jmeter',concurrency,iterations}],scenarios};
    await writeFile(primary,stringify(config));
    try { await run(process.execPath,[cli,'-n',primary,secondary],{cwd:root,timeout:80_000}); }
    catch (error) {return {code:error.code,output:error.stdout+error.stderr,artifacts};}
    return {code:0,artifacts};
  }
  return {...witness,root,execute};
}

function transactionPairs(seen) {
  const workers=new Map();
  for (const [method,path,worker,body] of seen) {
    assert.equal(method,'POST');
    const events=workers.get(worker) ?? [];
    events.push([path,body]); workers.set(worker,events);
  }
  const pairs=[];
  for(const events of workers.values()) for(let i=0;i<events.length;i+=2){
    const [path,body]=events[i];
    assert.match(path,/^\/first\//);
    assert.deepEqual(events[i+1],[path.replace('/first/','/second/'),body]);
    pairs.push([path.slice(7),body]);
  }
  return pairs;
}

test('generated JMeter CSV shares a finite quoted file across users and keeps each row through an include',live,async t=>{
  const f=await setup(t);
  const result=await f.execute(f.scenario('finite'),6,2);
  assert.equal(result.code,0,result.output);
  assert.deepEqual(transactionPairs(f.seen).sort(),[['blue','two;words'],['green','q"uote'],['red','last']]);
  const dir=(await readdir(result.artifacts)).find(n=>n.startsWith('jmeter-'));
  const jmx=await readFile(join(result.artifacts,dir,'generated.jmx'),'utf8');
  assert.match(jmx,/<CSVDataSet\b/); assert.match(jmx,/<stringProp name="delimiter">;<\/stringProp>/);
  assert.match(jmx,/<boolProp name="quotedData">true/); assert.match(jmx,/<boolProp name="stopThread">true/);
  const rows=(await readFile(join(result.artifacts,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
  const combined=rows.filter(row=>row.label==='COMBINED' && row.outcome==='all');
  assert.equal(combined.reduce((n,row)=>n+row.count,0),6);
});

test('generated JMeter CSV expands explicit variables, recycles data and retains native short-row state',live,async t=>{
  const f=await setup(t);
  let result=await f.execute(f.scenario('short'),4);
  assert.equal(result.code,0,result.output);
  assert.deepEqual(transactionPairs(f.seen),[['blue','first'],['green','first'],['red','third'],['blue','first']]);
  f.seen.length=0;
  result=await f.execute(f.scenario('dynamic'));
  assert.equal(result.code,0,result.output);
  assert.deepEqual(transactionPairs(f.seen),[['blue','first'],['green','first'],['red','third']]);
  f.seen.length=0;
  result=await f.execute(f.scenario('multi'));
  assert.equal(result.code,0,result.output);
  assert.deepEqual(transactionPairs(f.seen),[['blue','two;words--"first"'],['green','q"uote--second']]);
});

test('generated JMeter CSV resolves an included URL source and preserves records before a malformed quoted row',live,async t=>{
  const f=await setup(t);
  let result=await f.execute(f.scenario('included'));
  assert.equal(result.code,0,result.output);
  assert.deepEqual(f.seen.shift().slice(0,2),['GET','/input.csv']);
  assert.deepEqual(transactionPairs(f.seen),[['blue','first'],['green','second']]);
  f.seen.length=0;
  result=await f.execute(f.scenario('malformed'));
  assert.equal(result.code,0,result.output);
  assert.deepEqual(transactionPairs(f.seen),[['blue','good']]);
  f.seen.length=0;
  result=await f.execute(f.scenario('functional'),6,1,{aggregator:'functional-consolidator'});
  assert.equal(result.code,0,result.output);
  assert.deepEqual(transactionPairs(f.seen),[['blue','two;words'],['green','q"uote'],['red','last']]);
  f.seen.length=0;
  const empty=f.scenario('finite');empty.orders['data-sources']=[{path:'header-only.csv',loop:false}];
  result=await f.execute(empty);
  assert.notEqual(result.code,0);assert.match(result.output,/CSV workload produced no samples/);
  assert.deepEqual(f.seen,[]);
});

test('generated JMeter CSV rejects missing files, bad sniff input and malformed configuration before load',async t=>{
  const f=await setup(t);
  for(const [spec,message] of [
    ['missing.csv',/data-sources path not found/],['invalid.csv',/encoded data was not valid|UTF-8/i],
    [{path:'orders.csv','variable-names':['sku']},/variable-names/],[{path:'orders.csv',quoted:'sometimes'},/quoted must be boolean/],
  ]) {
    const scenarios=f.scenario('finite'); scenarios.orders['data-sources']=[spec];
    const result=await f.execute(scenarios);
    assert.notEqual(result.code,0,JSON.stringify(spec)); assert.match(result.output,message);
  }
  assert.deepEqual(f.seen,[]);
});

// feature: workloadKeys/random-order workloadKeys/downloads-disabled workloadKeys/cache-dir
test('generated JMeter CSV acquires only the selected random plugin, reuses it offline and rejects a corrupt cache', {
  timeout:120_000, skip:tool && process.env.MINIPERF_JMETER_RANDOM_CSV_JAR && process.env.MINIPERF_JMETER_PLUGINS
    ? false : 'requires native JMeter and the pinned random/common JARs',
}, async t=>{
  const f=await setup(t);
  const cache=join(f.root,'cache');
  const log=[];
  const files=new Map([
    ['/jmeter-plugins-random-csv-data-set-0.8.jar',await readFile(process.env.MINIPERF_JMETER_RANDOM_CSV_JAR)],
    ['/jmeter-plugins-cmn-jmeter-0.6.jar',await readFile(join(process.env.MINIPERF_JMETER_PLUGINS,'cmn-0.6.jar'))],
  ]);
  const mirror=createServer((req,res)=>{log.push(req.url);const bytes=files.get(req.url);
    res.writeHead(bytes?200:404);res.end(bytes);});
  mirror.listen(0,'127.0.0.1');await once(mirror,'listening');
  t.after(()=>new Promise(resolve=>mirror.close(resolve)));
  const settings={mirror:'http://127.0.0.1:'+mirror.address().port,'cache-dir':cache};
  let result=await f.execute(f.scenario('finite'),1,1,{},settings);
  assert.equal(result.code,0,result.output);assert.deepEqual(log,[]);
  f.seen.length=0;
  result=await f.execute(f.scenario('random'),6,1,{}, {...settings,'downloads-disabled':true});
  assert.notEqual(result.code,0);assert.match(result.output,/missing or corrupt in offline cache/);
  assert.deepEqual(f.seen,[]);assert.deepEqual(log,[]);
  const expected=[['blue','two'],['green','three'],['red','one']];
  for (const offline of [false,true]) {
    f.seen.length=0;
    result=await f.execute(f.scenario('random'),6,1,{}, {...settings,'downloads-disabled':offline});
    assert.equal(result.code,0,result.output);
    assert.deepEqual(transactionPairs(f.seen).sort(),expected);
    assert.deepEqual([...log].sort(),[...files.keys()].sort());
  }
  const digest='2c0cda90992d19937928b2e763eb989164f7a8045c5da0e99aee0415de8f8b1f';
  await writeFile(join(cache,'jmeter-plugins',digest,'jmeter-plugins-random-csv-data-set-0.8.jar'),'wrong digest');
  f.seen.length=0;
  result=await f.execute(f.scenario('random'),6,1,{}, {...settings,'downloads-disabled':true});
  assert.notEqual(result.code,0);assert.match(result.output,/missing or corrupt in offline cache/);
  assert.deepEqual(log.slice().sort(),[...files.keys()].sort());assert.deepEqual(f.seen,[]);
});
