import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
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
  async function execute(scenarios,iterations=5,concurrency=1,settings={}) {
    const artifacts=join(root,'artifacts-'+id++);
    const config={settings:{'artifacts-dir':artifacts,...settings},modules:{jmeter:{path:tool ?? 'missing-jmeter'}},
      execution:[{scenario:'orders',executor:'jmeter',concurrency,iterations}],scenarios};
    await writeFile(primary,stringify(config));
    try { await run(process.execPath,[cli,'-n',primary,secondary],{cwd:root,timeout:80_000}); }
    catch (error) {return {code:error.code,output:error.stdout+error.stderr,artifacts};}
    return {code:0,artifacts};
  }
  return {...witness,execute};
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
