import { durationMs, isObject } from '../../plan.js';

function count(value: unknown, name: string): number {
  const numeric = typeof value === 'string' && /^[-+]?\d+$/.test(value.trim()) ? Number(value) : value ?? 0;
  if (typeof numeric !== 'number' || !Number.isSafeInteger(numeric)) throw new Error(`Invalid k6 ${name}`);
  return numeric;
}

/** Map local execution settings to native shortcuts. An entry script declaring
 * external control owns its scenarios, even when managed YAML carries a profile. */
export function k6NativeShortcuts(script: string, execution: Record<string, unknown>): string[] {
  const local = (value:unknown) => isObject(value) ? value.local : value;
  const vus = count(local(execution.concurrency), 'concurrency');
  const iterations = count(execution.iterations, 'iterations');
  count(local(execution.throughput), 'throughput');
  count(execution.steps, 'steps');
  const hold = durationMs(execution['hold-for']) / 1000;
  const ramp = durationMs(execution['ramp-up']) / 1000;
  if (script.includes('externally-controlled')) return [];
  if (ramp) {
    const target = vus || 1;
    const args = ['--stage', `${Math.trunc(ramp)}s:${target}`];
    if (hold) args.push('--stage', `${Math.trunc(hold) - Math.trunc(ramp)}s:${target}`);
    return args;
  }
  const args = vus ? ['--vus', String(vus)] : [];
  if (hold) args.push('--duration', `${Math.trunc(hold)}s`);
  else args.push('--iterations', String((iterations || 1) * (vus || 1)));
  return args;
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
    if(!isObject(row)||step?.executor!=='k6'||typeof step.scenario.script!=='string')return row;
    changed=true;
    return {...row,concurrency:scoped(row.concurrency),throughput:scoped(row.throughput)};
  });
  return changed?{...config,execution:Array.isArray(config.execution)?effective:effective[0]}:config;
}
