// The parts of `plan` that are easier to see than to read: planned users over time and the step tree.
import type {PlannedControl} from '../journey/control.js';
import type {Step} from '../journey/breakpoints.js';
import {Canvas, chart, safe, type Look} from './chart.js';

export interface PlannedLoad {name: string; concurrency: number | null; initialConcurrency?: number; rampMs: number; durationMs: number | null; browsers: readonly string[]; http: boolean}

/** Planned users at each moment; only drawn when every row has a known length. */
export function loadProfile(loads: readonly PlannedLoad[], look: Look, columns: number): string {
  if (!loads.length || loads.some(load => !load.durationMs || load.concurrency === null)) return '';
  const length = Math.max(...loads.map(load => load.durationMs!));
  const slots = 120;
  const values = Array.from({length:slots}, (_, i) => loads.reduce((sum, load) => {
    const at = i / (slots - 1) * length;
    if (at > load.durationMs!) return sum;
    const browsers = load.http ? 1 : load.browsers.length;
    const start = load.initialConcurrency ?? 0;
    const users = load.rampMs && at < load.rampMs ? start + (load.concurrency! - start) * at / load.rampMs : load.concurrency!;
    return sum + users * browsers;
  }, 0));
  const canvas = new Canvas(columns, 9, look);
  chart(canvas, 0, 0, columns, 9, {title:'Load profile · planned virtual users', span:length/1000, layers:[{values, style:'cy', fill:true}]});
  return canvas.painted().join('\n') + '\n';
}

export function stepTree(name: string, steps: readonly Step[], look: Look): string {
  const [branch, last] = look.unicode ? ['├─', '└─'] : ['|-', '`-'];
  return [safe(name), ...steps.map((step, i) => safe(`${i === steps.length - 1 ? last : branch} ${step.position}  ${step.label}  ${step.action}`))].join('\n') + '\n';
}

export function describeControl(node:Omit<PlannedControl,'question'|'refresh'>){
  return node.path+' · '+node.kind+' · requires runtime decide access to masked '+node.evidence+' evidence'+
    (node.maxAttempts===undefined?'':' · up to '+node.maxAttempts+' attempts in '+node.timeoutMs+' ms');
}
