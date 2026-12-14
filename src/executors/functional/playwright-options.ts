import type {FunctionalCase} from './readers.js';

type Row = Record<string,unknown>;
export type PlaywrightOptions = {mode:string; prefix:string; explicit:boolean; args:string[]};

export function playwrightOptions(scenario:Row,load:Row):PlaywrightOptions {
  function option(key:string,alias:string){
    if(Object.hasOwn(scenario,key) && Object.hasOwn(scenario,alias))throw Error('Use only one of '+key+' and '+alias);
    return Object.hasOwn(scenario,key)?scenario[key]:scenario[alias];
  }
  const granularity=option('report-granularity','reportGranularity');
  const exclude=option('report-exclude-prefix','reportExcludePrefix');
  const mode=granularity===undefined?'auto':typeof granularity==='string'?granularity.toLowerCase().replaceAll('_','-'):'';
  if(!['auto','test','step','step-leaf'].includes(mode))throw Error('Invalid Playwright reportGranularity. Use auto, test, step or step-leaf.');
  if(exclude!==undefined && typeof exclude!=='string')throw Error('Playwright reportExcludePrefix requires a string');
  const workers=load.concurrency??1, iterations=load.iterations??1;
  if(typeof workers!=='number'||typeof iterations!=='number'||!Number.isSafeInteger(workers)||
    !Number.isSafeInteger(iterations)||workers<1||iterations<1||!Number.isSafeInteger(workers*iterations))
    throw Error('Playwright concurrency and iterations must be positive integers');
  const args:string[]=[];
  if(load.concurrency!=null)args.push('--workers',String(workers));
  if(workers*iterations>1)args.push('--repeat-each',String(workers*iterations));
  return {mode,prefix:exclude??'',args,explicit:granularity!==undefined||exclude!==undefined||workers*iterations>1};
}

// Serialized into the remote reporter too. Keep this function self-contained.
// Native JSON drops category, skipped annotations and start times.
export function attachPlaywrightSteps(result:any){
  const entries:{timestampMs:number;elapsedMs:number;[key:string]:unknown}[]=[];
  function walk(steps:any[],ancestors:string[],depth:number) {
    for(const step of steps){
      const user=step.category==='test.step';
      const children=step.steps??[];
      walk(children,[...ancestors,step.title],depth+Number(user));
      // A timeout can leave a started step in the tree without an onStepEnd.
      // Its children may nevertheless have completed.
      if(user && step.duration!==-1)entries.push({label:step.title,ancestors,depth,
        children:children.filter((child:any)=>child.category==='test.step').map((child:any)=>child.title),
        skipped:!!step.annotations?.some((a:any)=>a.type==='skip'),
        timestampMs:step.startTime.getTime(),elapsedMs:step.duration,
        failed:!!step.error,message:step.error?.message});
    }
  }
  // Never recover steps from a skipped attempt that did not start a worker.
  if(result.status!=='skipped'||(Number.isSafeInteger(result.workerIndex)&&result.workerIndex>=0))
    walk(result.steps??[],[],0);
  // Overlapping steps finish out of tree order. Keep the original order on ties.
  entries.sort((a,b)=>(a.timestampMs+a.elapsedMs)-(b.timestampMs+b.elapsedMs));
  result.attachments.push({name:'miniperf-user-steps',contentType:'application/json',body:Buffer.from(JSON.stringify(entries))});
}

export function playwrightMeasurements(attempt:any,whole:FunctionalCase,options:PlaywrightOptions):FunctionalCase[]{
  // The dispatcher reports a lost worker as a failed test, even with no suite errors.
  // Never turn it into a completed measurement or hide it behind a prefix.
  if(whole.status==='failed' && !attempt.error?.stack &&
    /^Error: worker process exited unexpectedly \(code=(?:null|-?\d+), signal=(?:null|SIG[A-Z0-9]+)\)$/.test(whole.message??''))
    throw Error('Playwright worker process exited unexpectedly');
  const {mode,prefix}=options;
  const excluded=(title:string)=>!!prefix&&title.startsWith(prefix);
  if(excluded(whole.label))return [];
  const test={...whole,steps:undefined};
  if(mode==='test')return whole.status==='skipped'?[]:[test];
  const receipt=attempt.attachments?.find((a:any)=>a.name==='miniperf-user-steps');
  if(!receipt && whole.status==='skipped')return [];
  if(typeof receipt?.body!=='string')throw Error('Missing Playwright user step metadata');
  const entries=JSON.parse(Buffer.from(receipt.body,'base64').toString('utf8'));
  if(!Array.isArray(entries))throw Error('Invalid Playwright user step metadata');
  const selected:FunctionalCase[]=[];
  for(const step of entries){
    if(typeof step?.label!=='string'||!Number.isFinite(step.timestampMs)||!Number.isFinite(step.elapsedMs)||
      step.elapsedMs<0||!Array.isArray(step.ancestors)||!Array.isArray(step.children)||
      !step.ancestors.every((s:unknown)=>typeof s==='string')||!step.children.every((s:unknown)=>typeof s==='string')||
      !Number.isSafeInteger(step.depth)||step.depth<0||typeof step.failed!=='boolean'||typeof step.skipped!=='boolean')
      throw Error('Invalid Playwright user step');
    if(step.skipped||excluded(step.label)||step.ancestors.some(excluded))continue;
    if(mode==='step-leaf'?step.children.some((label:string)=>!excluded(label)):step.depth!==0)continue;
    selected.push({label:step.label,status:step.failed?'failed':'passed',elapsedMs:step.elapsedMs,
      timestampMs:step.timestampMs,...(step.failed&&{failureKind:whole.failureKind??'unknown',message:step.message})});
  }
  // A mid-test skip suppresses the test row, not completed step measurements.
  if(whole.status==='skipped')return selected;
  if(mode==='auto'&&!selected.length)return [test];
  if(whole.status!=='passed'&&!selected.some(item=>item.status==='failed')){
    selected.push({label:'__untracked_failure__',status:whole.status,elapsedMs:0,bytes:0,
      timestampMs:whole.timestampMs,message:whole.message,failureKind:whole.failureKind});
  }
  return selected;
}
