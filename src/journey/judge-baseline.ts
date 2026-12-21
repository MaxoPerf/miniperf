import {readFileSync,readdirSync,statSync} from 'node:fs';
import {basename,dirname,join} from 'node:path';
import {runJudge,type JudgeContext} from './judge.js';
import type {JudgeEvidence,JudgeSpec} from './judge-types.js';
import type {JudgeScoreRow} from './outcomes.js';

// Previous-run convention: a run's judge scores live in its `journey-outcomes[.N].jsonl` (see outcomes.ts).
// `run:'latest'` is the most recently modified sibling file in the same directory other than the current
// one; any other `run` value names a sibling file directly (basename only). A missing, unreadable or
// partial file means "no baseline", never an error.
export interface BaselineSpec {run:'latest'|string;max_score_drop:number}
export type BaselineKey={project:string;scenario:string;step:string};

export const judgeKey=(key:BaselineKey)=>[key.project,key.scenario,key.step].join('/');
export function judgeScoreRow(key:BaselineKey,score:number):JudgeScoreRow {
  return {kind:'judge',timestampMs:Date.now(),judgeKey:judgeKey(key),judgeScore:score};
}

export function compareBaseline(score:number,spec:BaselineSpec,priorScore:number|undefined):{ok:true}|{ok:false;code:'score_regression';drop:number} {
  if(priorScore===undefined)return {ok:true};
  const drop=priorScore-score;
  // Rounded so 0.7-0.65 is the same tick as 0.05: only a drop that exceeds the limit regresses.
  return Math.round(drop*1e9)>Math.round(spec.max_score_drop*1e9)?{ok:false,code:'score_regression',drop}:{ok:true};
}

export function readPriorScore(key:BaselineKey,outcomesPath:string,run:BaselineSpec['run']):number|undefined {
  try{
    const dir=dirname(outcomesPath),current=basename(outcomesPath);
    const file=run==='latest'
      ?readdirSync(dir).filter(name=>name!==current&&/^journey-outcomes(\.\d+)?\.jsonl$/.test(name))
        .map(name=>({name,at:statSync(join(dir,name)).mtimeMs})).sort((a,b)=>b.at-a.at||(a.name<b.name?1:-1))[0]?.name
      :basename(run);
    if(!file)return undefined;
    const wanted=judgeKey(key);
    let found:number|undefined;
    for(const line of readFileSync(join(dir,file),'utf8').split('\n')){
      try{
        const row=JSON.parse(line);
        if(row?.kind==='judge'&&row.judgeKey===wanted&&typeof row.judgeScore==='number')found=row.judgeScore;
      }catch{/* a partial line is not a score */}
    }
    return found;
  }catch{return undefined;}
}

export interface CalibrationCase {name:string;evidence:JudgeEvidence;judge:JudgeSpec;goldenVerdict:'pass'|'fail'}
export interface CalibrationReport {
  cases:number;
  disagreements:{case:string;golden:'pass'|'fail';judged:'pass'|'fail';scoreDelta:number}[];
  perJudgeDrift:Record<string,{agreementRate:number;meanScoreDelta:number}>;
}

/** Runs each case through the real judge pipeline and compares with the known-good verdict.
 *  scoreDelta is the score minus the golden target (1 for pass, 0 for fail). */
export async function runCalibration(cases:CalibrationCase[],ctx:JudgeContext):Promise<CalibrationReport> {
  const disagreements:CalibrationReport['disagreements']=[];
  const acc:Record<string,{n:number;agree:number;delta:number}>={};
  for(const c of cases){
    const result=await runJudge(c.evidence,c.judge,ctx);
    const judged=result.outcome==='passed'?'pass':'fail';
    const delta=(result.score??0)-(c.goldenVerdict==='pass'?1:0);
    const first=c.judge.judges?.[0]??ctx.defaultJudge;
    const name=first?first.provider+(first.model?':'+first.model:''):'unknown';
    const a=acc[name]??={n:0,agree:0,delta:0};
    a.n++;a.delta+=delta;
    if(judged===c.goldenVerdict)a.agree++;
    else disagreements.push({case:c.name,golden:c.goldenVerdict,judged,scoreDelta:delta});
  }
  return {cases:cases.length,disagreements,
    perJudgeDrift:Object.fromEntries(Object.entries(acc).map(([k,a])=>[k,{agreementRate:a.agree/a.n,meanScoreDelta:a.delta/a.n}]))};
}
