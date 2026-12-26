// The parts of `plan` that are easier to see than to read: planned users over time and the step tree.
import {controlMode} from '../journey/control.js';
import type {Resolution} from '../journey/flows.js';
import type {summarizeControls} from '../journey/project.js';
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

export function describeAction(item:Pick<Resolution,'path'|'mode'|'modeSource'|'compiled'>){
  return item.path+' · '+item.mode+' ('+item.modeSource+')'+(item.compiled?' · compiled action '+item.compiled:'');
}

export function describeControl(node:ReturnType<typeof summarizeControls>[number]){
  const mode=controlMode(node.executionMode);
  const details=[node.path,node.kind,mode+' ('+(node.modeSource??'default')+')'];
  if(mode==='runtime'||node.resolution==='runtime'){
    details.push('requires runtime decide access to masked '+node.evidence+' evidence on each visit, including frozen runs');
  }else if(!node.modeSource&&mode==='auto'&&!node.predicate&&node.resolution!=='locked'&&node.resolution!=='prepared'){
    details.push('not compiled: AI picks a fixed rule or a live answer','until then requires runtime decide access to masked '+node.evidence+' evidence on each visit');
  }else{
    if(mode==='compile-on-run')details.push('prepare once per run, freeze a separate copy for replay');
    if(node.resolution==='locked')details.push('locked rule');
    else if(node.resolution==='prepared')details.push('prepared rule');
    else {
      details.push('lock missing or stale','prepare with a compiler'+(mode==='auto'?', live fallback requires approval':''));
    }
    if(mode!=='auto'||node.resolution==='locked'||node.resolution==='prepared')
      details.push('evaluates a rule on each '+(node.evidence==='http'?'response':'page'),'0 live AI calls');
    if(node.predicate)details.push(JSON.stringify(node.predicate));
  }
  if(node.maxAttempts!==undefined)details.push('up to '+node.maxAttempts+' attempts in '+node.timeoutMs+' ms');
  if(node.guidance)details.push('guidance '+JSON.stringify(node.guidance));
  return safe(details.join(' · '));
}
