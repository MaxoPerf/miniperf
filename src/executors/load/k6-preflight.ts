import {execFile} from 'node:child_process';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {nativeChildEnvironment} from '../../graceful-marker.js';
import {durationMs, isObject} from '../../plan.js';

// k6 adds its default graceful stop to the total duration of a schedule.
const gracefulStopMs=30_000;
// inspect leaves setup() and teardown() out of the total. 60s is the k6 default for each.
const hookTimeoutMs=60_000;

// k6 writes durations as, for example, 1h2m3.5s.
function k6DurationMs(value:unknown):number {
  if(typeof value!=='string'||!/^(?:\d+(?:\.\d+)?(?:ms|h|m|s))+$/.test(value))return NaN;
  return [...value.matchAll(/\d+(?:\.\d+)?(?:ms|h|m|s)/g)].reduce((sum,[part])=>sum+durationMs(part),0);
}

/** Ask k6 what a script would schedule, hold it to the declared peak and duration, and
 * write an entry that runs exactly that schedule, so the script cannot choose another one. */
export async function pinK6Schedule(input:{binary:string; script:string; args:string[]; dir:string; cwd:string;
    env:NodeJS.ProcessEnv; peak:number; holdMs:number; signal:AbortSignal}):Promise<string> {
  const variables=input.args.flatMap((arg,index)=>/^(?:-e|--env)=/.test(arg) ? [arg]
    : arg==='-e'||arg==='--env' ? [arg,input.args[index+1]??''] : []);
  let report:{scenarios?:unknown; maxVUs?:unknown; totalDuration?:unknown; setupTimeout?:unknown; teardownTimeout?:unknown};
  try {
    const {stdout}=await promisify(execFile)(input.binary,
      ['inspect','--execution-requirements','--include-system-env-vars',...variables,input.script],
      {cwd:input.cwd,env:nativeChildEnvironment(input.env),signal:input.signal,timeout:60_000,maxBuffer:4*1024*1024});
    report=JSON.parse(stdout);
  } catch {
    // Native output can echo script values. Keep it out of the error.
    throw Error('k6 inspect could not read the script schedule. Run k6 inspect --execution-requirements on the script.');
  }
  const {scenarios,maxVUs,totalDuration}=report;
  if(!isObject(scenarios)||typeof maxVUs!=='number'||typeof totalDuration!=='string')
    throw Error('k6 inspect returned no execution requirements');
  if(maxVUs>input.peak) throw Error(`The k6 script declares ${maxVUs} VUs, above the declared concurrency ${input.peak}`);
  // Without a duration this executor never ends, and the total covers only the other scenarios.
  if(Object.values(scenarios).some(s=>isObject(s)&&s.executor==='externally-controlled'&&!(k6DurationMs(s.duration)>0)))
    throw Error('Set a duration above 0 in the externally-controlled scenario. A managed k6 script needs a schedule that ends.');
  const total=k6DurationMs(totalDuration);
  if(!(total>0)) throw Error('k6 inspect reported no usable schedule duration: '+totalDuration);
  if(total>input.holdMs+gracefulStopMs)
    throw Error(`The k6 script declares a ${totalDuration} schedule, above the declared hold-for ${input.holdMs/1000}s plus 30s of graceful stop`);
  if(Object.values(scenarios).some(s=>isObject(s)&&isObject(s.options)&&s.options.browser!==undefined) &&
      process.env.MINIPERF_ALLOW_K6_BROWSER!=='1')
    throw Error('This worker does not allow k6 browser scenarios. The platform sets MINIPERF_ALLOW_K6_BROWSER=1 after authorizing them.');
  const entry=join(input.dir,'pinned-schedule.js');
  const pinned=JSON.stringify(scenarios,(_key,value)=>value===null ? undefined : value);
  const hook=(declared:unknown)=>Math.floor(Math.min(k6DurationMs(declared)||hookTimeoutMs,input.holdMs,hookTimeoutMs))+'ms';
  await writeFile(entry,`import * as own from ${JSON.stringify(input.script)};
export * from ${JSON.stringify(input.script)};
export default own.default;
export const options = {...own.options, vus: undefined, iterations: undefined, duration: undefined, stages: undefined, scenarios: ${pinned}, setupTimeout: '${hook(report.setupTimeout)}', teardownTimeout: '${hook(report.teardownTimeout)}'};
`,{mode:0o600});
  return entry;
}
