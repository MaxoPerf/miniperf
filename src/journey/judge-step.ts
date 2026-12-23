import {AssertionError} from 'node:assert';
import {z} from 'zod';
import {responseChecks} from './http.js';
import {runJudge,type JudgeContext} from './judge.js';
import {compareBaseline,judgeScoreRow,readPriorScore,type BaselineKey} from './judge-baseline.js';
import {runJudgePrecheck,type PrecheckSpec} from './judge-precheck.js';
import {judgeBlock} from './judge-types.js';
import type {JudgeScoreRow} from './outcomes.js';

export interface JudgeStepRuntime {
  ctx:JudgeContext;key:BaselineKey;outcomesPath:string;
  record:(row:JudgeScoreRow)=>Promise<unknown>;redact:(text:string)=>string;
}
/** Split the authored `judge:` block off a step spec so the request engine never sees it. */
export function splitJudge<T extends Record<string,unknown>>(spec:T):{rest:Omit<T,'judge'>;judge?:ReturnType<typeof judgeBlock.parse>} {
  const {judge,...rest}=spec;
  return {rest,...(judge!==undefined&&{judge:judgeBlock.parse(judge)})};
}

/** Precheck, judge, write the score, compare the baseline. Any non-pass fails the step as an assertion. */
export async function judgeResponse(spec:Record<string,unknown>,judge:ReturnType<typeof judgeBlock.parse>,
  response:{status:number;headers:Record<string,string>;body:string},rt:JudgeStepRuntime):Promise<void> {
  const evidence={kind:'api' as const,status:response.status,headers:response.headers,body:rt.redact(response.body)};
  const pre=runJudgePrecheck({...evidence,body:response.body},pick(spec));
  if(!pre.ok)throw new AssertionError({message:pre.code+': '+pre.reason});
  const result=await runJudge(evidence,judge,rt.ctx);
  const prior=judge.baseline&&result.score!==undefined?readPriorScore(rt.key,rt.outcomesPath,judge.baseline.run):undefined;
  if(result.score!==undefined)await rt.record(judgeScoreRow(rt.key,result.score));
  // Only a verdict is a failed step. Without one the judge gave no answer, and no failure rule may hide that.
  if(result.outcome!=='passed')throw Object.assign(new AssertionError({message:result.outcome+(result.reasoning?': '+result.reasoning:'')}),
    result.outcome!=='failed'&&{unanswered:true});
  if(judge.baseline){
    const base=compareBaseline(result.score!,judge.baseline,prior);
    if(!base.ok)throw new AssertionError({message:base.code+': score dropped by '+base.drop.toFixed(3)});
  }
}
// The step's checks are still as written here. Read them with the schema the request itself uses.
const checks=z.object(responseChecks);
function pick(spec:Record<string,unknown>):PrecheckSpec {
  const out:Record<string,unknown>=checks.parse(spec);
  for(const k of ['status','schema'])if(spec[k]!==undefined)out[k]=spec[k];
  return out as PrecheckSpec;
}
