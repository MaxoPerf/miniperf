import { durationMs, isObject } from '../../plan.js';

function count(value: unknown, name: string): number {
  const numeric = typeof value === 'string' && /^[-+]?\d+$/.test(value.trim()) ? Number(value) : value ?? 0;
  if (typeof numeric !== 'number' || !Number.isSafeInteger(numeric) || numeric < 0) throw new Error(`Invalid k6 ${name}`);
  return numeric;
}

/** Map local execution settings to native shortcuts. An entry script declaring
 * external control owns its scenarios, even when managed YAML carries a profile. */
export function k6NativeShortcuts(script: string, execution: Record<string, unknown>, warn?: (message:string)=>void): string[] {
  const source=execution['load-source'];
  if (source!==undefined && source!=='script' && source!=='yaml') throw Error('Native k6 load-source must be script or yaml');
  // The adapter appends cmdline after generated flags, so a second schedule
  // could override the explicitly selected YAML load without changing the log.
  const cmdline=isObject(execution.moduleSettings) ? execution.moduleSettings.cmdline : undefined;
  if (source!==undefined && typeof cmdline==='string' &&
      cmdline.split(' ').some(arg=>/^--(?:vus|stage|duration|iterations)(?:=|$)|^-[usdi]/.test(arg)))
    throw Error('Remove native load flags from modules.k6.cmdline when using load-source: '+source);
  if (source==='script') {
    const conflicting=['concurrency','iterations','hold-for','ramp-up','throughput','steps','live-control']
      .filter(field=>execution[field]!==undefined);
    if(conflicting.length) throw Error('With load-source: script remove YAML settings '+conflicting.join(', '));
    return [];
  }
  const local = (value:unknown) => isObject(value) ? value.local : value;
  const vus = count(local(execution.concurrency), 'concurrency');
  const iterations = count(execution.iterations, 'iterations');
  const throughput = count(local(execution.throughput), 'throughput');
  const steps = count(execution.steps, 'steps');
  const hold = durationMs(execution['hold-for']) / 1000;
  const ramp = durationMs(execution['ramp-up']) / 1000;
  if (source===undefined && script.includes('externally-controlled')) {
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
    const args = ['--stage', `${Math.trunc(ramp)}s:${target}`];
    if (hold) args.push('--stage', `${Math.trunc(hold) - Math.trunc(ramp)}s:${target}`);
    return args;
  }
  const args = vus ? ['--vus', String(vus)] : [];
  if (hold) {
    if (iterations) warn?.('Ignoring iterations because hold-for selects a k6 duration.');
    args.push('--duration', `${Math.trunc(hold)}s`);
  } else {
    const total = (iterations || 1) * (vus || 1);
    if (!Number.isSafeInteger(total)) throw Error('Native k6 iterations times concurrency exceeds the safe integer range');
    args.push('--iterations', String(total));
  }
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
    if(!isObject(row)||row['load-source']==='script'||step?.executor!=='k6'||typeof step.scenario.script!=='string')return row;
    changed=true;
    return {...row,concurrency:scoped(row.concurrency),throughput:scoped(row.throughput)};
  });
  return changed?{...config,execution:Array.isArray(config.execution)?effective:effective[0]}:config;
}
