import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {Page} from 'playwright-core';
import {parseDocument} from 'yaml';
import {z} from 'zod';
import {ActiveControlRegistry} from '../controls/registry.js';
import {executeProject} from '../journey/engine.js';
import {checkedRequest as fetchPage,retryPolicy} from '../journey/http.js';
import {parseProject} from '../journey/project.js';
import {normalizeProjectKeys} from '../journey/yaml-keys.js';
import {checkSteps,reviewedStep} from './browser-debug.js';
import {reviewedSchedule,type LocalRunHandle,type LocalRunPlan} from './local-run.js';

// The load operator's journey profile: API, Chrome or mixed steps under the
// debugger's step policy, with the same request, worker and wall bounds as k6.
const MAX_REQUESTS=100;
const MAX_USERS=8;
const MAX_BROWSERS=2;
const MAX_DURATION_MS=30_000;
const WALL_TIMEOUT=60_000;
const count=z.int().min(1);
const source=z.strictObject({
  version:z.literal(1).optional(),name:z.string().optional(),
  scenarios:z.record(z.string().regex(/^[A-Za-z]\w{0,63}$/),z.strictObject({
    browser:z.literal('chrome').optional(),steps:z.array(reviewedStep).min(1).max(20)
  })),
  execution:z.tuple([z.strictObject({scenario:z.string(),concurrency:count,initialConcurrency:count,
    duration:z.string().regex(/^[1-9]\d{0,4}(ms|s)$/),arrivalRate:z.number().positive().max(100)})])
});
const shape='A reviewed journey run has one scenario of request, go, click, storeText or assertText steps and one execution with concurrency, initialConcurrency, duration and arrivalRate.';
// An agent sees only this text, so a refused file also names the step forms and where the file differs.
const forms=' A step is {request:{url,status}}, {go:URL}, {click:{css}}, {storeText:{css},save} or {assertText:{css,expected}}.';

export function reviewJourney(root:string,file:{path:string;text:string},origin:string){
  const doc=parseDocument(file.text,{prettyErrors:false});
  const parsed=source.safeParse(normalizeProjectKeys(doc.toJS({maxAliasCount:0})));
  if(!parsed.success) throw Error(shape+forms+' Rejected at '+(parsed.error.issues[0].path.join('.')||'the top level')+'.');
  const project=parsed.data;
  const [row]=project.execution;
  const names=Object.keys(project.scenarios);
  if(names.length!==1||names[0]!==row.scenario) throw Error(shape);
  const steps=project.scenarios[row.scenario].steps;
  if(steps.some(step=>'ai' in step)) throw Error('A reviewed journey run has no model steps');
  try{checkSteps(steps,origin,false);}
  catch{throw Error('Each journey step must use a literal URL at the approved fixture origin, one plain selector and variables saved by earlier steps');}
  const browser=steps.some(step=>'go' in step);
  const maxVus=browser?MAX_BROWSERS:MAX_USERS;
  if(row.concurrency>maxVus) throw Error('concurrency must be at most '+maxVus+' for this journey');
  if(row.initialConcurrency>row.concurrency) throw Error('initialConcurrency must not exceed concurrency');
  const durationMs=Number.parseInt(row.duration,10)*(row.duration.endsWith('ms')?1:1000);
  if(durationMs>MAX_DURATION_MS) throw Error('duration must be at most 30s');
  const iterations=Math.floor(row.arrivalRate*durationMs/1000)+1;
  const attempts=steps.reduce((n,step)=>n+('request' in step?step.request.retry?.attempts??1:'go' in step?1:0),0);
  if(!attempts||attempts*iterations>MAX_REQUESTS) throw Error('Local request budget must be between 1 and 100 requests');
  const limits={initialVus:row.initialConcurrency,maxVus:row.concurrency,iterations,maxRequests:attempts*iterations,
    timeoutMs:WALL_TIMEOUT};
  const planDigest='sha256:'+createHash('sha256').update(JSON.stringify([root,file.path,file.text,origin,limits])).digest('hex');
  const targets=steps.flatMap(step=>'go' in step?[step.go]:'request' in step?[step.request.url]:[]);
  const plan:LocalRunPlan={path:file.path,origin,limits,targets,planDigest};
  reviewedSchedule.set(plan,{steps,durationMs,arrivalRate:row.arrivalRate});
  const bundle=parseProject(JSON.stringify(project),file.path);
  if(browser) bundle.plans[0].scenario.browser={name:'chrome',timeout:'5s'};
  return {plan,bundle,steps};
}

export function launchJourney({plan,bundle,steps}:ReturnType<typeof reviewJourney>){
  const stop=new AbortController();
  const signal=AbortSignal.any([stop.signal,AbortSignal.timeout(WALL_TIMEOUT)]);
  const runId=randomUUID(),sessionId=randomUUID();
  const journey={registry:new ActiveControlRegistry({runId,sessionId}),completed:0,failed:0};
  const handle:LocalRunHandle={runId,sessionId,runnerId:'local',plan,socketPath:'',token:'',
    state:'running',exitCode:null,signal:null,journey};
  // A page may perform only the reviewed go URLs, each once and in order. The
  // browser opens inside the first go step, so the order is tracked per page.
  const urls=steps.flatMap(step=>'go' in step?[step.go]:[]);
  const navigated=new WeakMap<Page,number>();
  const passed=new WeakMap<object,number>();
  const debug:NonNullable<Parameters<typeof executeProject>[1]['debug']>={
    async fixture(page){
      await page.context().route('**/*',async route=>{
        try{
          const request=route.request();
          const next=navigated.get(page)??0,url=urls[next%urls.length];
          if(request.method()!=='GET'||request.frame()!==page.mainFrame()||!request.isNavigationRequest()||request.url()!==url)
            return await route.abort();
          navigated.set(page,next+1);
          const response=await fetchPage({url,cookies:false,followRedirects:false,status:200},
            {signal,cookies:new Map(),headers:{},maxResponseBytes:1048576});
          await route.fulfill({body:response.body,contentType:'text/html; charset=utf-8',
            headers:{'content-security-policy':"sandbox; default-src 'none'; form-action 'none'; base-uri 'none'"}});
        }catch{await route.abort().catch(()=>{});}
      });
    },
    async beforeStep(index,page,_position,_step,scope){
      signal.throwIfAborted();
      if(index!==0) return;
      passed.set(scope,0);
      if(page) navigated.set(page,0);
    },
    afterStep(scope){
      const done=(passed.get(scope)??0)+1;
      passed.set(scope,done);
      if(done===steps.length) journey.completed++;
    }
  };
  async function run(){
    const directory=await mkdtemp(join(tmpdir(),'mp-run-journey-'));
    try{
      await executeProject(bundle,{directory,signal,controls:journey.registry,debug,maxResponseBytes:1048576,
        sample({sampleKind,outcome}){if(sampleKind==='step'&&outcome!=='passed') journey.failed++;}});
      return journey.failed?1:0;
    }finally{await rm(directory,{recursive:true,force:true});}
  }
  const done=run().then(
    code=>{handle.exitCode=signal.aborted?null:code;handle.signal=signal.aborted?'SIGINT':null;},
    ()=>{handle.exitCode=signal.aborted?null:1;handle.signal=signal.aborted?'SIGINT':null;}
  ).finally(()=>{handle.state='exited';});
  return {handle,stop:()=>stop.abort(),done};
}
