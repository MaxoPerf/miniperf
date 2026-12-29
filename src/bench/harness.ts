import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {fetch} from '../fetch.js';
import {readFileSync} from 'node:fs';
import {tmpdir,platform,arch} from 'node:os';
import {join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {pathToFileURL} from 'node:url';
import {compileJourney,inspectFrozenPlan,runJourney} from '../journey/api.js';
import {createProvider,type JourneyProviderOptions} from '../journey/provider.js';
import {type BenchCase,type Suite,corpusHash,corpusRoot,listCases,packageRoot,readExpected} from './corpus.js';
import {costUsd,loadPricing,type Usage} from './pricing.js';

/**
 * One summary row per corpus case. `pass:null` together with `untested:true` means the case could not be
 * judged on this machine (runtime-ai without a provider, load without a native engine): `bench compare`
 * treats "untested then, untested now" as no change and "passing then, untested now" as a regression.
 * `aiDecisions` is null when no provider was configured (nothing real was decided).
 */
export interface BenchRow {
  suite: Suite; caseId: string; corpusHash: string;
  versions: {miniperf: string; node: string; os: string};
  pass: boolean | null;
  compileSuccess: boolean; deterministicReplay: boolean; falsePass: boolean;
  aiDecisions: {total: number; matched: number} | null;
  costUsd: number; p95OverheadMs: number; rateRatio: number | null;
  notes: string; untested: boolean;
}
export type BenchProvider=Omit<JourneyProviderOptions,'signal'|'onUsage'>;
export interface BenchOptions{suites:Suite[];repeats:number;pricingFile?:string;provider?:BenchProvider;
  /** Test seam: replaces scripts/api-engine-bench-lib.mjs. */
  lib?:EngineLib;root?:string}
interface EngineLib{configuredEngines(env?:NodeJS.ProcessEnv):string[];baseline(origin:string,n:number,profile:any):Promise<any>;
  measureEngine(engine:string,origin:string,n:number,profile:any):Promise<any>;summarize(run:any):{sustainedRps:number}}

const versions=()=>({miniperf:JSON.parse(readFileSync(join(packageRoot(),'package.json'),'utf8')).version as string,node:process.version,os:platform()+'-'+arch()});
const p95=(values:number[])=>{const s=[...values].sort((a,b)=>a-b);return s.length?s[Math.min(s.length-1,Math.ceil(s.length*0.95)-1)]:0;};
// Every key of the expectation must match; the model may add fields such as observationId.
const covers=(got:any,want:any):boolean=>want&&typeof want==='object'?Boolean(got)&&typeof got==='object'&&Object.entries(want).every(([k,v])=>covers(got[k],v)):got===want;
const loadProfile={users:2,iterations:20,serverDelayMs:0,providerSlowMs:0};

async function fetchTwice(fixture:any,journey:string){
  const fx=await fixture.start();
  try{
    const path=/__BASE__(\/[^\s'"]*)?/.exec(journey)?.[1]??'/';
    const body=async()=>(await fetch(fx.base+path)).text();
    return [await body(),await body()];
  }finally{await fx.close();}
}

async function runCase(c:BenchCase,o:BenchOptions,hash:string,lib:EngineLib|undefined):Promise<BenchRow>{
  const expected=readExpected(c.dir);
  const fixture=await import(pathToFileURL(join(c.dir,'fixture.mjs')).href);
  const journey=await readFile(join(c.dir,'journey.yaml'),'utf8');
  const notes:string[]=[];
  const row:BenchRow={suite:c.suite,caseId:c.caseId,corpusHash:hash,versions:versions(),pass:false,compileSuccess:false,
    deterministicReplay:false,falsePass:false,aiDecisions:null,costUsd:0,p95OverheadMs:0,rateRatio:null,notes:'',untested:false};
  const times:number[]=[];
  let plansEqual=false,failed=false,usage:Usage[]=[],decisions:unknown[]=[],asked=new Map<string,unknown>();
  for(let i=0;i<o.repeats;i++){
    const fx=await fixture.start();
    const dir=await mkdtemp(join(tmpdir(),'miniperf-bench-'));
    const signal=AbortSignal.timeout(120000);
    const start=performance.now();
    const seen:Usage[]=[],got:unknown[]=[],questions=new Map<string,unknown>();
    try{
      const file=join(dir,'journey.yaml');
      await writeFile(file,journey.replaceAll('__BASE__',fx.base));
      const real=o.provider?createProvider({...o.provider,signal,onUsage:u=>seen.push(u)}):undefined;
      const script=fixture.script(fx.base);
      const provider={
        async compile(prompt:string,...rest:unknown[]){
          // A browser step's prompt may lead with an earlier-steps block; the instruction is its last line.
          const instruction=prompt.slice(prompt.lastIndexOf('\n')+1);
          const steps=real?await (real as any).compile(prompt,...rest):structuredClone(script[instruction]);
          if(steps===undefined)throw new Error('scripted corpus has no answer for "'+instruction+'"');
          questions.set(instruction,steps);return steps;},
        async decide(){throw new Error('compile must not decide');}};
      await compileJourney(file,{signal,correlation:{off:true},provider} as any);
      const first=await inspectFrozenPlan(file,signal),second=await inspectFrozenPlan(file,signal);
      if(i===0){plansEqual=isDeepStrictEqual(first,second);row.compileSuccess=true;}
      if(c.suite==='runtime-ai'&&real){
        const evaluator={supportsVision:false,async decideApi(...args:any[]){const d=await (real as any).decideApi(...args);got.push(d);return d;}};
        // A failing verdict legitimately fails the run; only a run that decided nothing is an error.
        try{await runJourney(file,{directory:join(dir,'out'),signal,runtimeProvider:evaluator} as any);}
        catch(error){if(!got.length)throw error;}
      }
      if(i===0){usage=seen;decisions=got;asked=questions;}
    }catch(error){
      failed=true;notes.push((error as Error).message);
      if(i===0)row.compileSuccess=false;
    }finally{
      times.push(performance.now()-start);
      await fx.close();await rm(dir,{recursive:true,force:true});
    }
  }
  row.p95OverheadMs=p95(times);
  if(row.compileSuccess){
    const [a,b]=await fetchTwice(fixture,journey);
    const differs=a!==b;
    row.deterministicReplay=plansEqual&&!differs;
    row.falsePass=plansEqual&&differs;
    if(differs)notes.push('fixture answered differently on request 2 while the lock replayed unchanged');
  }
  if(o.provider&&!failed){
    const list=expected.aiDecisions;
    const matched=c.suite==='runtime-ai'
      ?list.filter((d,i)=>covers(decisions[i],d.expected[0])).length
      :list.filter(d=>isDeepStrictEqual(asked.get(d.instruction),d.expected)).length;
    row.aiDecisions={total:list.length,matched};
  }
  const price=costUsd(usage,loadPricing(o.pricingFile));
  row.costUsd=price.costUsd;notes.push(...price.notes);
  if(c.suite==='runtime-ai'&&!o.provider){row.untested=true;notes.push('no AI provider configured');}
  if(c.suite==='load'&&row.compileSuccess){
    const engine=lib?.configuredEngines()[0];
    if(!engine){row.untested=true;notes.push('no native engine configured (set MINIPERF_K6_PATH, MINIPERF_JMETER_PATH, MINIPERF_LOCUST_PATH or MINIPERF_GATLING_PROJECT)');}
    else try{
      const fx=await fixture.start();
      try{
        const origin=fx.base+'/echo';
        const base=lib!.summarize({...await lib!.baseline(origin,loadProfile.iterations,loadProfile),expected:0,peakRss:0,leaked:0});
        const run=lib!.summarize({...await lib!.measureEngine(engine,origin,loadProfile.iterations,loadProfile),expected:0});
        row.rateRatio=run.sustainedRps/base.sustainedRps;
      }finally{await fx.close();}
    }catch(error){failed=true;notes.push(engine+' measurement failed: '+(error as Error).message);}
  }
  const good=row.compileSuccess&&row.deterministicReplay&&!row.falsePass&&!failed&&(!row.aiDecisions||row.aiDecisions.matched===row.aiDecisions.total);
  row.pass=row.untested&&good?null:good;
  row.notes=notes.join('; ');
  return row;
}

export async function runBench(o:BenchOptions):Promise<{rows:BenchRow[];corpusHash:string}>{
  const root=corpusRoot(o.root);
  const hash=corpusHash(o.suites,root);
  const lib=o.lib??(o.suites.includes('load')?await import(pathToFileURL(join(o.root??packageRoot(),'scripts','api-engine-bench-lib.mjs')).href) as EngineLib:undefined);
  const rows:BenchRow[]=[];
  // Sequential on purpose: one fixture server at a time, no port collisions.
  for(const c of listCases(o.suites,root))rows.push(await runCase(c,o,hash,lib));
  return {rows,corpusHash:hash};
}

export function renderMarkdown(rows:BenchRow[],meta:{corpusHash:string;generatedAt:string}):string{
  const cell=(row:BenchRow)=>row.untested?'untested':row.pass?'pass':'FAIL';
  const out=['# MiniPerf bench','','corpusHash `'+meta.corpusHash+'`, generated '+meta.generatedAt,''];
  for(const suite of [...new Set(rows.map(r=>r.suite))]){
    out.push('## '+suite,'','| case | result | compile | replay | falsePass | AI | cost USD | p95 ms | rate ratio | notes |','| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
    for(const r of rows.filter(r=>r.suite===suite))
      out.push('| '+[r.caseId,cell(r),r.compileSuccess,r.deterministicReplay,r.falsePass,r.aiDecisions?r.aiDecisions.matched+'/'+r.aiDecisions.total:'n/a',
        r.costUsd.toFixed(6),r.p95OverheadMs.toFixed(1),r.rateRatio===null?'n/a':r.rateRatio.toFixed(2),r.notes.replaceAll('|','/')].join(' | ')+' |');
    out.push('');
  }
  return out.join('\n');
}
