import {perUserK6Header} from './k6-results.js';
import {k6References} from './k6-modules.js';
import {wholeRate} from '../whole-rate.js';
import { durationMs, isObject } from '../../plan.js';

function count(value: unknown, name: string): number {
  const numeric = typeof value === 'string' && /^[-+]?\d+$/.test(value.trim()) ? Number(value) : value ?? 0;
  if (typeof numeric !== 'number' || !Number.isSafeInteger(numeric) || numeric < 0) throw new Error(`Invalid k6 ${name}`);
  return numeric;
}

function sharedIterations(vus:number, iterations:number) {
  const total=vus*iterations;
  if (!Number.isSafeInteger(total)) throw Error('Native k6 iterations times concurrency exceeds the safe integer range');
  return total;
}

function checkLoadFlags(execution:Record<string,unknown>, source:string, generated=false) {
  // The adapter appends cmdline after generated flags, so a second schedule
  // could override the explicitly selected YAML load without changing the log.
  const cmdline=isObject(execution.moduleSettings) ? execution.moduleSettings.cmdline : undefined;
  if (typeof cmdline==='string' && cmdline.split(' ').some(arg=>
      /^--(?:vus|stage|duration|iterations)(?:=|$)|^-[usdi]/.test(arg) ||
      generated && /^--(?:config|execution-segment(?:-sequence)?|paused|rps)(?:=|$)|^-[qv]*[usdicp]/.test(arg)))
    throw Error('Remove native load flags from modules.k6.cmdline when using load-source: '+source);
}

function checkScheduleEnv(env:NodeJS.ProcessEnv, mode:string) {
  for (const key of ['K6_VUS','K6_ITERATIONS','K6_DURATION','K6_STAGES','K6_EXECUTION_SEGMENT','K6_EXECUTION_SEGMENT_SEQUENCE','K6_PAUSED','K6_RPS','K6_CONFIG'])
    if (env[key]!==undefined || process.env[key]!==undefined) throw Error('Remove '+key+' when using '+mode);
}

/** `load-segment: 2/3` runs the second of three equal k6 execution segments of a script schedule. */
function segmentArgs(value:unknown, source:unknown):string[] {
  if (value===undefined) return [];
  const match=typeof value==='string' ? /^([1-9]\d{0,3})\/([1-9]\d{0,3})$/.exec(value) : null;
  const index=Number(match?.[1]), count=Number(match?.[2]);
  if (source!=='script' || !match || index>count || count>1000)
    throw Error('load-segment requires load-source: script and the form index/count, for example 1/3, with at most 1000 segments');
  if (count===1) return [];
  const edge=(at:number)=>at===0 ? '0' : at===count ? '1' : at+'/'+count;
  return ['--execution-segment',edge(index-1)+':'+edge(index),
    '--execution-segment-sequence',Array.from({length:count+1},(_,at)=>edge(at)).join(',')];
}

/** Refuse cmdline flags that would add a second schedule to a managed run. */
export function checkManagedK6Flags(execution:Record<string,unknown>) {
  checkLoadFlags(execution,'managed runs',true);
}

export function k6Imports(script:string, module:'http'|'browser'):boolean {
  const name=module==='browser' ? /^k6\/(?:experimental\/)?browser$/ : /^k6\/http$/;
  // k6 itself reports a script that does not parse.
  try { return k6References(script,true).imports.some(specifier=>name.test(specifier)); } catch { return false; }
}

/** Generated requests have historically treated iterations as a shared total.
 * Explicit YAML schedules instead budget one iteration count per configured VU. */
export function k6GeneratedIterations(execution:Record<string,unknown>, env:NodeJS.ProcessEnv) {
  if (execution['load-source']!=='yaml') throw Error('Generated k6 requests require load-source: yaml or no load-source');
  const conflicts=['hold-for','ramp-up','throughput','steps','live-control','cohort-control']
    .filter(field=>execution[field]!==undefined);
  if (conflicts.length) throw Error('With generated k6 load-source: yaml remove '+conflicts.join(', '));
  checkLoadFlags(execution,'yaml',true);
  checkScheduleEnv(env,'generated k6 load-source: yaml');
  const {concurrency,iterations}=execution;
  if (typeof concurrency!=='number'||!Number.isSafeInteger(concurrency)||concurrency<1||
      typeof iterations!=='number'||!Number.isSafeInteger(iterations)||iterations<1)
    throw Error('Generated k6 load-source: yaml requires positive integers for concurrency and iterations');
  return sharedIterations(concurrency,iterations);
}

/** Map local execution settings to native shortcuts. A local entry script declaring
 * external control or using k6/browser owns its scenarios. A managed run is billed
 * from the YAML load, so its script never chooses the VUs. */
export function k6NativeShortcuts(script: string, execution: Record<string, unknown>, warn?: (message:string)=>void, env:NodeJS.ProcessEnv={},
    managed=process.env.MAXOPERF_RUN_ID!==undefined): string[] {
  const source=execution['load-source'];
  if (source!==undefined && source!=='script' && source!=='yaml') throw Error('Native k6 load-source must be script or yaml');
  if (script.startsWith(perUserK6Header+'\n')) {
    // Native --vus/--iterations would replace the generated per-VU scenario
    // with shared iterations. Pass the wrapper budget for verification only.
    k6GeneratedIterations(execution,env);
    return ['--env','MINIPERF_K6_SCHEDULE='+execution.concurrency+':'+execution.iterations];
  }
  const browser=k6Imports(script,'browser');
  const segment=segmentArgs(execution['load-segment'],source);
  if (managed) {
    // k6 drops options.scenarios, browser type included, when it receives load flags.
    if (browser && source!=='script') throw Error('A managed k6/browser script needs load-source: script with its declared concurrency and hold-for');
    checkManagedK6Flags(execution);
  }
  if (source!==undefined) checkLoadFlags(execution,source,segment.length>0);
  if (managed && source==='script') {
    // Admission bills concurrency and hold-for. The pinned schedule is checked against both before launch.
    const conflicting=['iterations','ramp-up','throughput','steps','live-control'].filter(field=>execution[field]!==undefined);
    const peak=execution.concurrency;
    if (typeof peak!=='number' || !Number.isSafeInteger(peak) || peak<1 || !(durationMs(execution['hold-for'])>0) || conflicting.length)
      throw Error('Managed k6 load-source: script requires concurrency as the declared peak VUs and hold-for as the declared duration, without '+
        'iterations, ramp-up, throughput, steps or live-control');
    checkScheduleEnv(env,'load-source: script');
    // The environment would override the pinned setup() and teardown() limits.
    for (const key of ['K6_SETUP_TIMEOUT','K6_TEARDOWN_TIMEOUT'])
      if (env[key]!==undefined || process.env[key]!==undefined) throw Error('Remove '+key+' when using load-source: script');
    return segment;
  }
  if (browser && source!=='script') {
    if (source==='yaml' || ['concurrency','iterations','hold-for','ramp-up','throughput','steps','live-control']
        .some(field=>execution[field]!==undefined))
      throw Error('A k6/browser script owns its load in options.scenarios. Remove the YAML load settings or set load-source: script without them');
    return segment;
  }
  if (source==='script') {
    const conflicting=['concurrency','iterations','hold-for','ramp-up','throughput','steps','live-control']
      .filter(field=>execution[field]!==undefined);
    if(conflicting.length) throw Error('With load-source: script remove YAML settings '+conflicting.join(', '));
    return segment;
  }
  const local = (value:unknown) => isObject(value) ? value.local : value;
  const vus = count(local(execution.concurrency), 'concurrency');
  const iterations = count(execution.iterations, 'iterations');
  const throughput = count(wholeRate(local(execution.throughput)), 'throughput');
  const steps = count(execution.steps, 'steps');
  const hold = durationMs(execution['hold-for']) / 1000;
  const ramp = durationMs(execution['ramp-up']) / 1000;
  if (!managed && source===undefined && script.includes('externally-controlled')) {
    if (vus || iterations || hold || ramp || throughput || steps)
      warn?.('Entry script contains externally-controlled. Its scenarios own the schedule. YAML load settings are ignored.');
    return [];
  }
  for(const [name,seconds] of [['hold-for',hold],['ramp-up',ramp]] as const) {
    if (!Number.isSafeInteger(Math.trunc(seconds)) || (seconds>0 && seconds<1))
      throw Error('Native k6 '+name+' must resolve to at least one whole second within the safe integer range');
    if (Math.trunc(seconds)!==seconds) warn?.(name+' rounds down to '+Math.trunc(seconds)+'s for native k6.');
  }
  if (throughput || steps) warn?.('Native k6 ignores YAML throughput and steps. Use load-source: script and configure rate or stages in k6.');
  if (ramp) {
    if (hold && Math.trunc(hold)<Math.trunc(ramp))
      throw Error('Native k6 hold-for includes ramp-up. Increase hold-for to at least '+Math.trunc(ramp)+'s or remove it.');
    if (iterations) warn?.('Ignoring iterations because ramp-up selects k6 stages.');
    const target = vus || 1;
    // Explicit start VUs: a script's options.vus would otherwise set them.
    const args = [...(managed ? ['--vus','1'] : []), '--stage', `${Math.trunc(ramp)}s:${target}`];
    if (hold) args.push('--stage', `${Math.trunc(hold) - Math.trunc(ramp)}s:${target}`);
    return args;
  }
  const args = vus || managed ? ['--vus', String(vus || 1)] : [];
  if (hold) {
    if (iterations) warn?.('Ignoring iterations because hold-for selects a k6 duration.');
    args.push('--duration', `${Math.trunc(hold)}s`);
  } else {
    args.push('--iterations', String(sharedIterations(vus || 1,iterations || 1)));
  }
  return args;
}

/** The entry of a managed script that may ask for live control. The options of the script decide, not a mention in a comment. */
export function k6LiveEntry(script:string, vus:number, duration:string) {
  return `import * as own from ${JSON.stringify(script)};
export * from ${JSON.stringify(script)};
export default own.default;
const live = Object.values((own.options || {}).scenarios || {}).find(scenario => scenario && scenario.executor === 'externally-controlled');
const {exec, env, tags} = live || {};
const load = live ? {executor: 'externally-controlled', maxVUs: ${vus}, ...(exec && {exec}), ...(env && {env}), ...(tags && {tags})} : {executor: 'constant-vus'};
export const options = {...own.options, vus: undefined, iterations: undefined, duration: undefined, stages: undefined,
  scenarios: {default: {...load, vus: ${vus}, duration: '${duration}'}}};
`;
}

/** After local k6 execution the effective load is keyed by provisioning name.
 * Keep the original file merge and the executor's numeric arguments intact. */
export function k6Snapshot(config:Record<string,unknown>,plan:import('../../plan.js').RunPlan) {
  if(plan.provisioning!=='local')return config;
  const provider=typeof config.provisioning==='string'?config.provisioning:'local';
  const scoped=(value:unknown)=>isObject(value)?value:value===undefined?{}:{[provider]:value};
  const rows=Array.isArray(config.execution)?config.execution:[config.execution];
  let changed=false;
  const effective=rows.map((row,index)=>{
    const step=plan.executions[index];
    if(!isObject(row)||row['load-source']==='script'||step?.executor!=='k6'||typeof step.scenario.script!=='string')return row;
    changed=true;
    return {...row,concurrency:scoped(row.concurrency),throughput:scoped(row.throughput)};
  });
  return changed?{...config,execution:Array.isArray(config.execution)?effective:effective[0]}:config;
}
