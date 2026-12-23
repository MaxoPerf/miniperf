import {createHash} from 'node:crypto';
import {InferenceFailure} from '@maxoperf/miniperf-sdk';
import {createProvider} from './provider.js';
import type {JudgeEvidence,JudgeOutcomeCode,JudgeSpec,JudgeVote} from './judge-types.js';

export interface JudgeReceipt {
  rubricHash:string;provider:string;model?:string;samples:number;judgesUsed:number;vote:JudgeVote;
  score:number;aiMs:number;costUsd?:number;
}
export interface JudgeResult {outcome:JudgeOutcomeCode;score?:number;reasoning?:string;receipt:JudgeReceipt}
type Reply={score:number;verdict:'pass'|'fail';reasoning:string;usage?:{inputTokens:number;outputTokens:number}};
export interface JudgeContext {
  signal:AbortSignal;credentials:{apiKey?:string;apiKeyHeader?:string};
  /** Used when the YAML names no `judges`. */
  defaultJudge?:{provider:string;model?:string};endpoint?:string;
  defaultModel?:string;
  /** Test seam; defaults to the real provider. */
  createProvider?:(options:Parameters<typeof createProvider>[0])=>{judge(rubric:string,evidence:string,image?:string,signal?:AbortSignal):Promise<Reply>};
}

/** Judge provider settings from `--judge-*` flags, falling back to `MINIPERF_JUDGE_*` so every run path (CLI, assistant, SDK) resolves the same way. */
export function resolveJudgeSettings(flags:{provider?:string;model?:string;endpoint?:string;apiKeyEnv?:string}={},env:NodeJS.ProcessEnv=process.env):
  Pick<JudgeContext,'credentials'|'defaultJudge'|'defaultModel'|'endpoint'>|undefined {
  const provider=flags.provider??env.MINIPERF_JUDGE_PROVIDER,model=flags.model??env.MINIPERF_JUDGE_MODEL;
  const endpoint=flags.endpoint??env.MINIPERF_JUDGE_ENDPOINT,keyName=flags.apiKeyEnv??env.MINIPERF_JUDGE_API_KEY_ENV;
  if(!provider&&!model&&!endpoint&&!keyName)return undefined;
  const apiKey=keyName?env[keyName]:undefined;
  if(keyName&&!apiKey)throw new Error('Judge API key environment variable '+keyName+' is not set');
  return {credentials:{...(apiKey&&{apiKey})},...(endpoint&&{endpoint}),...(model&&{defaultModel:model}),...(provider&&{defaultJudge:{provider,...(model&&{model})}})};
}

const defaultThreshold=0.7;
const maxReasoning=500;
const maxEvidenceBytes=60000;
// USD per 1K input/output tokens, keyed `provider:model`. A model that is absent has an unknown cost, never 0.
const prices:Record<string,[number,number]>={
  'anthropic:claude-sonnet-5-5':[0.003,0.015],'anthropic:claude-haiku-4-5':[0.001,0.005],
  'openai:gpt-4o':[0.0025,0.01],'openai:gpt-4o-mini':[0.00015,0.0006],
};
function cost(provider:string,model:string|undefined,usage:Reply['usage']):number|undefined {
  if(provider==='local')return 0;
  const price=prices[provider+':'+model];
  return price&&usage?(usage.inputTokens*price[0]+usage.outputTokens*price[1])/1000:undefined;
}

function evidenceText(evidence:JudgeEvidence):{text:string;image?:string} {
  if(evidence.kind==='browser'){
    const {pngBase64,...observation}=evidence.observation;
    return {text:JSON.stringify({observation}),image:pngBase64};
  }
  const {kind:_,...rest}=evidence;
  return {text:JSON.stringify(rest)};
}

/** Never throws for a provider problem: every failure is one frozen outcome code. */
export async function runJudge(evidence:JudgeEvidence, judge:JudgeSpec, ctx:JudgeContext):Promise<JudgeResult> {
  // --judge-model completes an entry that names no model, unless --judge-provider picked another one.
  const chosen=ctx.defaultJudge?.provider,judges=(judge.judges??(ctx.defaultJudge?[ctx.defaultJudge]:[]))
    .map(entry=>entry.model||!ctx.defaultModel||chosen&&chosen!==entry.provider?entry:{...entry,model:ctx.defaultModel});
  const samples=judge.samples??1,vote=judge.vote??'majority',threshold=judge.threshold??defaultThreshold;
  const rubricHash=createHash('sha256').update(judge.rubric).digest('hex');
  const budget=judge.budget??{};
  const started=Date.now();
  let judgesUsed=0,calls=0,spent:number|undefined=0,ms=0,runScore=0;
  const receipt=():JudgeReceipt=>({rubricHash,provider:judges.map(j=>j.provider).join(','),
    model:judges.length===1?judges[0].model:undefined,samples,judgesUsed,vote,score:runScore,aiMs:ms,
    ...(spent!==undefined&&calls>0&&{costUsd:spent})});
  const done=(outcome:JudgeOutcomeCode,reasoning?:string,score?:number):JudgeResult=>({outcome,
    ...(score!==undefined&&{score}),...(reasoning&&{reasoning:reasoning.slice(0,maxReasoning)}),receipt:receipt()});
  if(!judges.length)return done('judge_unavailable','no judge provider is configured');
  const {text,image}=evidenceText(evidence);
  if(Buffer.byteLength(text)>maxEvidenceBytes)return done('judge_unavailable','evidence is too large for the judge');

  const passes:boolean[]=[],scores:number[]=[];
  let lastReasoning:string|undefined;
  for(const entry of judges){
    const remaining=()=>budget.timeout_ms===undefined?undefined:budget.timeout_ms-(Date.now()-started);
    if((remaining()??1)<=0)return done('budget_exhausted','judge time budget exhausted');
    let provider;
    try {
      provider=(ctx.createProvider??createProvider)({provider:entry.provider,model:entry.model,endpoint:ctx.endpoint,
        ...ctx.credentials,signal:ctx.signal,...(remaining()!==undefined&&{timeoutMs:remaining()})} as Parameters<typeof createProvider>[0]);
    } catch { return done('judge_unavailable','judge provider could not be configured'); }
    const sampleScores:number[]=[];
    for(let i=0;i<samples;i++){
      if((remaining()??1)<=0)return done('budget_exhausted','judge time budget exhausted');
      const began=Date.now();
      let reply:Reply;
      try {
        reply=await provider.judge(judge.rubric,text,image,ctx.signal);
      } catch(error) {
        ms+=Date.now()-began;
        const code=error instanceof InferenceFailure?error.code:'unavailable';
        if(code==='timeout'&&budget.timeout_ms!==undefined)return done('budget_exhausted','judge time budget exhausted');
        return done(code==='invalid_response'?'judge_uncertain':code==='refused'?'judge_refused':'judge_unavailable',
          code==='invalid_response'?'judge reply was not a valid score':'judge provider failed: '+code);
      }
      ms+=Date.now()-began;calls++;
      const price=cost(entry.provider,entry.model,reply.usage);
      spent=spent===undefined||price===undefined?undefined:spent+price;
      sampleScores.push(reply.score);lastReasoning=reply.reasoning;
      // Fail closed: a cap that cannot be measured is not a bound.
      if(budget.max_cost_usd!==undefined){
        if(spent===undefined)return done('budget_exhausted','cost unknown, cannot enforce budget');
        if(spent>budget.max_cost_usd)return done('budget_exhausted','judge cost budget exhausted');
      }
    }
    judgesUsed++;
    const mean=sampleScores.reduce((a,b)=>a+b,0)/sampleScores.length;
    scores.push(mean);passes.push(mean>=threshold);
  }
  runScore=scores.reduce((a,b)=>a+b,0)/scores.length;
  const yes=passes.filter(Boolean).length;
  // A tie is not a majority.
  const ok=vote==='any'?yes>0:vote==='unanimous'?yes===passes.length:yes*2>passes.length;
  return done(ok?'passed':'failed',lastReasoning,runScore);
}
