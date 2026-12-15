import {retryPolicy} from '../journey/http.js';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {z} from 'zod';
import {checkedOrigin,checkedRequest} from './local-run.js';
import {parseProject} from '../journey/project.js';
import {executeProject} from '../journey/engine.js';
import type {SampleObservation} from '../results.js';

const step=z.strictObject({request:z.strictObject({
  retry:retryPolicy.optional(),method:z.literal('GET').optional(),url:z.string(),status:z.number().int().min(100).max(599).optional(),
  followRedirects:z.literal(false).optional(),cookies:z.literal(false).optional()
})});
const source=z.strictObject({
  version:z.literal(1).optional(),name:z.string().optional(),
  scenarios:z.record(z.string(),z.strictObject({steps:z.array(z.unknown())}))
});

export function debugPlan(file:{path:string;text:string},allowedOrigin:string){
  const origin=checkedOrigin(allowedOrigin);
  try {
    const bundle=parseProject(file.text,file.path);
    source.parse(bundle.project);
    if(bundle.plans.length!==1) throw Error();
    const [plan]=bundle.plans;
    if(!/^[a-zA-Z0-9_-]{1,64}$/.test(plan.name)) throw Error();
    const steps=z.array(step).min(1).max(10).parse(plan.steps);
    const maxRequests=steps.reduce((n,step)=>n+(step.request.retry?.attempts??1),0);
    if(maxRequests>10)throw Error();
    const targets=steps.map(({request:{url,method,status,retry}})=>{
      const checked=checkedRequest({url,method},origin);
      if(!/^\/[a-zA-Z0-9_./-]*$/.test(new URL(url).pathname)) throw Error();
      return {url:checked.url,status,...(retry&&{retry})};
    });
    // Execute a fresh projection. Never delegate arbitrary project fields to the engine.
    plan.steps=targets.map(target=>({request:{...target,followRedirects:false,cookies:false}}));
    return {bundle,targets,maxRequests};
  } catch {
    throw Error('Debug requires one scenario with up to ten literal GET attempts including retries at the approved loopback origin. Only numeric status checks are supported. Accepted steps: request: {url, method?: GET, status?, retry?} without extract or other step types. Use journey_debug_start for extract or browser steps.');
  }
}

export async function executeDebug(plan:ReturnType<typeof debugPlan>,signal:AbortSignal){
  const directory=await mkdtemp(join(tmpdir(),'mp-debug-'));
  const samples:Pick<SampleObservation,'responseCode'|'outcome'|'elapsedMs'>[]=[];
  try {
    await executeProject(plan.bundle,{
      signal:AbortSignal.any([signal,AbortSignal.timeout(15000)]),directory,maxResponseBytes:1048576,
      sample:({sampleKind,responseCode,outcome,elapsedMs})=>{
        if(sampleKind==='request') samples.push({responseCode,outcome,elapsedMs});
      }
    });
    return {passed:true,samples};
  } catch {
    if(signal.aborted||!samples.length||samples.at(-1)?.outcome==='passed') throw Error('Debug execution interrupted or unavailable');
    return {passed:false,samples,failedStep:samples.length};
  } finally {await rm(directory,{force:true,recursive:true});}
}
