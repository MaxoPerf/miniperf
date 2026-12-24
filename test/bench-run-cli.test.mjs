// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {cp,mkdtemp,readFile,rm,writeFile,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {runBench} from '../dist/bench/harness.js';
import {corpusHash,listCases} from '../dist/bench/corpus.js';
import {costUsd,defaultPricing} from '../dist/bench/pricing.js';

const all=['browser','api','load','runtime-ai'];
const cli=(args,env={})=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),...args],{env:{...process.env,...env},timeout:100000});
const scratch=async t=>{const dir=await mkdtemp(join(tmpdir(),'bench-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));return dir;};

test('H1 corpusHash is stable and tracks file contents only for the selected suites',async t=>{
  const root=await scratch(t);
  await cp('examples/bench-corpus',join(root,'examples','bench-corpus'),{recursive:true});
  const base=join(root,'examples','bench-corpus');
  const before=corpusHash(all,base);
  assert.equal(corpusHash(all,base),before);
  assert.equal(corpusHash(all,'examples/bench-corpus'),before);
  const file=join(base,'load','echo','expected.json');
  await writeFile(file,(await readFile(file,'utf8'))+' ');
  assert.notEqual(corpusHash(all,base),before);
  assert.notEqual(corpusHash(['load'],base),corpusHash(['load'],'examples/bench-corpus'));
  assert.equal(corpusHash(['api'],base),corpusHash(['api'],'examples/bench-corpus'));
});

test('H2 pricing: known pair is priced, unknown pair costs 0 with a note and never throws',()=>{
  const usage=[{promptTokens:1000000,completionTokens:500000,provider:'openai',model:'gpt-4o-mini'}];
  const known=costUsd(usage,defaultPricing);
  assert.ok(Math.abs(known.costUsd-(0.15+0.3))<1e-9);
  assert.deepEqual(known.notes,[]);
  const unknown=costUsd([{promptTokens:5,completionTokens:5,provider:'acme',model:'x'}],defaultPricing);
  assert.deepEqual(unknown,{costUsd:0,notes:['no pricing entry for acme/x']});
  assert.deepEqual(costUsd([],defaultPricing),{costUsd:0,notes:[]});
});

test('H3 browser and api rows report what compileJourney and inspectFrozenPlan report',async()=>{
  const {rows,corpusHash:hash}=await runBench({suites:['browser','api'],repeats:2});
  assert.equal(rows.length,listCases(['browser','api']).length);
  assert.ok(rows.every(r=>r.corpusHash===hash&&r.compileSuccess&&r.versions.node===process.version&&r.p95OverheadMs>0&&r.costUsd===0&&r.aiDecisions===null));
  const by=Object.fromEntries(rows.map(r=>[r.caseId,r]));
  assert.equal(by.checkout.deterministicReplay,true);
  assert.equal(by.checkout.pass,true);
  assert.equal(by.health.pass,true);
});

test('H7 only the planted case is a falsePass',async()=>{
  const {rows}=await runBench({suites:['browser','api','load','runtime-ai'],repeats:1});
  assert.deepEqual(rows.filter(r=>r.falsePass).map(r=>r.caseId),['falsepass-flaky-button']);
  const planted=rows.find(r=>r.falsePass);
  assert.equal(planted.deterministicReplay,false);
  assert.equal(planted.pass,false);
  assert.match(planted.notes,/answered differently/);
});

test('H5 runtime-ai without a provider is present, untested, pass null',async()=>{
  const {rows}=await runBench({suites:['runtime-ai'],repeats:1});
  assert.equal(rows.length,2);
  for(const r of rows){assert.equal(r.untested,true);assert.equal(r.pass,null);assert.equal(r.aiDecisions,null);assert.match(r.notes,/no AI provider/);}
});

async function scriptedProvider(t){
  const server=createServer((req,res)=>{
    let body='';req.on('data',c=>body+=c);
    req.on('end',()=>{
      const id=[...body.matchAll(/observationId\\*":\\*"([0-9a-f-]{36})/g)].pop()?.[1];
      const outcome=/paid/.test(body)?'pass':'fail';
      const content=JSON.stringify({decision:{kind:'assertion',schemaVersion:2,observationId:id,outcome}});
      res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({choices:[{message:{content},finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:5}}));
    });
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return {provider:'local',model:'m1',endpoint:'http://127.0.0.1:'+server.address().port+'/v1'};
}

// integration feature: commands/bench
test('H4 runtime-ai with a scripted provider reports matched decisions and cost from usage',async t=>{
  const dir=await scratch(t);
  const pricing=join(dir,'pricing.json');
  await writeFile(pricing,JSON.stringify({'local/m1':{inputPerM:1e6,outputPerM:2e6}}));
  const {rows}=await runBench({suites:['runtime-ai'],repeats:1,provider:await scriptedProvider(t),pricingFile:pricing});
  const by=Object.fromEntries(rows.map(r=>[r.caseId,r]));
  assert.equal(by['order-paid'].untested,false,JSON.stringify(rows.map(r=>r.notes)));
  assert.deepEqual(by['order-paid'].aiDecisions,{total:1,matched:1},JSON.stringify(rows));
  assert.equal(by['order-paid'].costUsd,20);
  assert.equal(by['order-paid'].pass,true);
  assert.deepEqual(by['stock-empty'].aiDecisions,{total:1,matched:1});
});

test('H6 load rateRatio comes from the bench lib; no engine means untested',async()=>{
  const lib={configuredEngines:()=>['k6'],
    baseline:async()=>({latencies:[1,1],stamps:[0,1000],wallMs:1,cpuMs:1}),
    measureEngine:async()=>({latencies:[1],stamps:[0,2000],wallMs:1,cpuMs:1,peakRss:1,leaked:0}),
    summarize:run=>({sustainedRps:run.latencies.length*1000/Math.max(1,Math.max(...run.stamps)-Math.min(...run.stamps))})};
  const withEngine=await runBench({suites:['load'],repeats:1,lib});
  for(const r of withEngine.rows){assert.equal(r.untested,false);assert.equal(r.rateRatio,0.25);assert.equal(r.pass,true);}
  const none=await runBench({suites:['load'],repeats:1,lib:{...lib,configuredEngines:()=>[]}});
  for(const r of none.rows){assert.equal(r.rateRatio,null);assert.equal(r.untested,true);assert.equal(r.pass,null);}
});

// feature: commands/bench
test('bench run writes summary.json and summary.md with every field for every case',async t=>{
  const out=join(await scratch(t),'results');
  const env={MINIPERF_AI_PROVIDER:'',MINIPERF_COMPILE_PROVIDER:'',MINIPERF_RUNTIME_PROVIDER:'',XDG_CONFIG_HOME:await scratch(t)};
  await cli(['bench','run','--suite','browser,api,load,runtime-ai','--out',out,'--repeats','1'],env);
  const summary=JSON.parse(await readFile(join(out,'summary.json'),'utf8'));
  assert.equal(summary.rows.length,listCases(all).length);
  assert.equal(summary.meta.corpusHash,corpusHash(all));
  const fields=['aiDecisions','caseId','compileSuccess','corpusHash','costUsd','deterministicReplay','falsePass','notes','p95OverheadMs','pass','rateRatio','suite','untested','versions'];
  for(const row of summary.rows)assert.deepEqual(Object.keys(row).sort(),fields);
  assert.equal(summary.rows.filter(r=>r.suite==='runtime-ai'&&r.untested).length,2);
  // The cases ran: every plan was measured, and only the planted flaky case gets another answer on its replay.
  const ran=summary.rows.filter(r=>['browser','api'].includes(r.suite)),flaky='falsepass-flaky-button';
  assert.ok(ran.length>1&&ran.every(r=>r.compileSuccess&&r.p95OverheadMs>0),JSON.stringify(ran));
  assert.deepEqual(ran.map(r=>[r.caseId,r.pass,r.deterministicReplay,r.falsePass]),ran.map(({caseId:id})=>[id,id!==flaky,id!==flaky,id===flaky]));
  const md=await readFile(join(out,'summary.md'),'utf8');
  for(const suite of all)assert.match(md,new RegExp('## '+suite));
});

test('H8 outside a repo checkout bench exits 1 with the repo-only message and no stack',async t=>{
  const empty=await scratch(t);
  await assert.rejects(cli(['bench','run','--suite','api','--out',join(empty,'o')],{MINIPERF_BENCH_ROOT:empty}),error=>{
    assert.equal(error.code,1);
    assert.match(error.stderr,/miniperf bench requires a MiniPerf repo checkout/);
    assert.doesNotMatch(error.stderr,/ERR_MODULE_NOT_FOUND|\n\s+at /);
    return true;
  });
});
