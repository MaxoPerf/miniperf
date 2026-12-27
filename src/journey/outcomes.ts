import {open,type FileHandle} from 'node:fs/promises';
import type {z} from 'zod';
import type {controlJourneyOutputs} from '../schemas/journey-output.js';
import {checkStepAction,fields,list} from './project.js';
import {isQuestion} from './control.js';
import {RuntimeFailure} from './runtime.js';

export type JourneyOutcome=z.infer<(typeof controlJourneyOutputs)['journey-outcome']>;

// A judge score shares the outcome stream as its own row kind: the frozen journey-outcome
// 1.0.0 schema stays untouched and readers of outcome rows skip rows that carry `judgeKey`.
export interface JudgeScoreRow {kind:'judge';timestampMs:number;judgeKey:string;judgeScore:number}

export function interruption(error:unknown) {
  // Hooks may also have failed in cleanup. Retain the original action's verdict.
  for(let depth=0;depth<32&&error instanceof AggregateError;depth++)error=error.errors[0];
  if(!(error instanceof Error))return;
  // A tool stopped by its deadline keeps the timeout name and says its effect is unknown.
  if('uncertain' in error&&error.uncertain===true)return 'uncertain';
  if(error.name==='TimeoutError'||error instanceof RuntimeFailure&&error.message==='RUNTIME_AI_TIMEOUT')return 'timed_out';
  if(error.name==='UncertainError'||error instanceof RuntimeFailure&&error.message.endsWith('_UNCERTAIN'))return 'uncertain';
}

export const networkCode=/^(?:ECONNREFUSED|ECONNRESET|ECONNABORTED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|EPIPE|UND_ERR_\w+|ERR_TLS_\w+|CERT_\w+|\w*_SIGNATURE\w*|WEBSOCKET_CONNECT_FAILED|ERR_UNSAFE_PORT)$/;

/** A step that did not give the expected answer. Anything not listed here ends the run, whatever the rules say. */
export function isStepFailure(error:unknown):boolean {
  if(!(error instanceof Error)||error instanceof RuntimeFailure||'unanswered' in error)return false;
  if(error.name==='AssertionError'||error.name==='TimeoutError'||error.name==='UncertainError')return true;
  if('status' in error&&typeof error.status==='number'||'responseCode' in error)return true;
  for(let at:unknown=error,depth=0;depth<4&&at instanceof Error;depth++,at=at.cause)
    if('code' in at&&typeof at.code==='string'&&networkCode.test(at.code))return true;
  return false;
}

// Keep unmeasured skips out of the elapsed-time histograms. Use the same
// collision suffix as the KPI writer and serialize bounded batches across users.
export function outcomeWriter(kpiPath:string,observe?:(event:JourneyOutcome)=>void) {
  const path=kpiPath.replace(/maxoperf-kpis(\.\d+)?\.ldjson$/,'journey-outcomes$1.jsonl');
  let file:FileHandle|undefined;
  let pending='';
  let writing=Promise.resolve();
  function flush() {
    if(pending){
      const batch=pending;
      pending='';
      writing=writing.then(async()=>{
        file??=await open(path,'wx',0o600);
        await file.writeFile(batch);
      });
    }
    return writing;
  }
  return {
    path,
    async record(event:JourneyOutcome|JudgeScoreRow) {
      pending+=JSON.stringify(event)+'\n';
      if(!('kind' in event))observe?.(event);
      if(pending.length>=65536)await flush();
    },
    async close(){try{await flush();}finally{await file?.close();}}
  };
}

// A skipped subtree is structural. Never resolve a variable, evaluate a
// condition or multiply its children by a hypothetical loop count.
export async function skipSteps(steps:unknown[],prefix:string,record:(kind:JourneyOutcome['sampleKind'],position:string)=>Promise<void>,start=0,onSkip?:(step:object)=>void) {
  for(let i=start;i<steps.length;i++){
    const step=fields(steps[i],'step');
    onSkip?.(step);
    const position=prefix+(i+1);
    const kind=checkStepAction(step);
    if(isQuestion(step.if)||step.while!==undefined||step.until!==undefined)await record('step',position);
    if(kind==='branch'){
      for(const branch of ['then','else'])
        await skipSteps(list(step[branch]??[],'branch'),position+'.'+branch+'.',record,0,onSkip);
    }else if(kind==='choice'){
      await record('step',position);
      const cases=fields(step.cases,'cases');
      for(const [label,body] of Object.entries(cases))
        await skipSteps(list(body,'case'),position+'.cases.'+label+'.',record,0,onSkip);
    }else if(kind==='transaction'||kind==='loop'){
      if(kind==='transaction')await record('transaction',position);
      await skipSteps(list(step.steps??step.do,'steps'),position+'.',record,0,onSkip);
    }else{
      await record('step',position);
      if(kind==='request'||kind==='websocket'||kind==='grpc')await record('request',position);
    }
  }
}
