import { isNode, isAlias, type Document, isMap, isScalar, isSeq, type LineCounter } from 'yaml';
import { browserActions, controlActions } from './declarations.js';
import { aliasFor } from './yaml-keys.js';
import { certainFlowCall, normalizePromptStep } from './prompt-source.js';

const actionKeys = new Set<string>([
  ...[...controlActions, ...browserActions].flatMap(key => [key, aliasFor(key)]),
  'action',
]);
const scenarioFormats = new Set(['steps', 'requests', 'actions', 'script']);
const loopBodies = new Set(['steps', 'do']);
const browser = new Set<string>(browserActions);

export function isLoopStep(step: { has(key: string): boolean }) {
  return step.has('repeat') || step.has('for-each') || step.has(aliasFor('for-each'));
}

export function editableAction(step: unknown) {
  if (isScalar(step))
    return typeof step.value === 'string' && (/^\s*use\s+\S/i.test(step.value) || (() => {
      try { return typeof normalizePromptStep(step.value, 'step') === 'object'; } catch { return false; }
    })());
  if (!isMap(step)) return false;
  const keys = step.items.filter(
    ({ key }) => isScalar(key) && actionKeys.has(String(key.value)),
  );
  const action = step.get('action');
  return (
    keys.length === 1 &&
    (!step.has('action') || (typeof action === 'string' && browser.has(action)))
  );
}

type Location = { line: number; column: number };

export class InvalidGuidance extends Error {
  readonly diagnostic;

  constructor(file: string, source: 'project' | 'flow', location: Location, message: string) {
    super(`${file}:${location.line}:${location.column} ${message}`);
    this.diagnostic = { code: 'invalid_guidance', source, ...location, message };
  }
}

// Inspect only MiniPerf-owned scopes. Neither user text nor file names belong in MCP diagnostics.
export function checkGuidance(
  doc: Document, file: string, lines: LineCounter, node: unknown,
  scope: 'project' | 'flow' | 'step' | 'ai' | 'defaults', source: 'project' | 'flow',
) {
  function resolve(value: unknown): unknown {
    return isAlias(value) ? value.resolve(doc) : value;
  }
  const map = resolve(node);
  if (!isMap(map)) return;
  const goal = 'Use instruction for the goal inside an AI step.';
  const list = 'Use directives with a list of short rules or {file: path} entries.';
  function fail(at: unknown, message: string): never {
    const { line, col } = lines.linePos(isNode(at) ? at.range?.[0] ?? 0 : 0);
    throw new InvalidGuidance(file, source, { line, column: col }, message);
  }
  for (const { key, value } of map.items) {
    if (!isScalar(key)) continue;
    const name = key.value;
    if (name === 'ai' && scope === 'project')
      checkGuidance(doc, file, lines, value, 'defaults', source);
    if (name === 'instruction' && scope !== 'ai') fail(key, goal);
    if (name === 'directive') fail(key, list);
    if (name !== 'directives' && name !== 'instructions') continue;
    if (scope === 'defaults') fail(key, 'Put directives outside ai, alongside it. ' + list);
    const entries = resolve(value);
    // A flow argument can supply a whole list. Validate it after binding,
    // where checkDirectivePaths also rejects dynamically selected files.
    if (source === 'flow' && scope !== 'flow' && isScalar(entries) &&
        typeof entries.value === 'string' && /^\$\{[A-Za-z_]\w*\}$/.test(entries.value)) continue;
    if (name === 'instructions') {
      if (!isSeq(entries) || (scope === 'ai' && !map.has('instruction'))) fail(key, goal + ' ' + list);
      continue;
    }
    if (!isSeq(entries)) fail(key, list);
    for (const item of entries.items) {
      const entry = resolve(item);
      if (isScalar(entry) && typeof entry.value === 'string' && entry.value.trim()) continue;
      if (isMap(entry) && entry.items.length === 1) {
        const path = resolve(entry.get('file', true));
        if (isScalar(path) && typeof path.value === 'string' && path.value.trim()) continue;
      }
      fail(item ?? key, list);
    }
  }
}

export class ActionConflict extends Error {
  readonly diagnostic;

  constructor(
    file: string,
    source: 'project' | 'flow',
    location: Location,
    first: Location,
    conflict: string,
    advice: string,
  ) {
    super(`${file}:${location.line}:${location.column} ${conflict} at ${first.line}:${first.column}. ${advice}`);
    this.diagnostic = {
      code: 'conflicting_actions',
      source,
      ...location,
      first,
      message: conflict + '. ' + advice,
    };
  }
}

function checkConflicts(
  node: unknown, names: Set<string>, file: string, lines: LineCounter, origin: 'project' | 'flow',
) {
  function position(offset: number) {
    const { line, col } = lines.linePos(offset);
    return { line, column: col };
  }
  if (!isMap(node)) return;
  let first: { name: string; offset: number } | undefined;
  for (const { key } of node.items) {
    if (
      !isScalar(key) ||
      typeof key.value !== 'string' ||
      !names.has(key.value)
    )
      continue;
    const offset = key.range?.[0] ?? 0;
    if (first) {
      const advice = names === loopBodies
        ? 'Choose a single loop body.'
        : names === scenarioFormats
          ? 'Choose a single scenario format.'
          : 'Write each action as a separate step.';
      throw new ActionConflict(
        file,
        origin,
        position(offset),
        position(first.offset),
        key.value + ' conflicts with ' + first.name,
        advice,
      );
    }
    first = { name: key.value, offset };
  }
}

export function checkScenarioFormat(node: unknown, file: string, lines: LineCounter) {
  checkConflicts(node, scenarioFormats, file, lines, 'project');
}

// These two step kinds stop the load themselves, so the position is added here.
export const closedSteps:[string,string[],(key:string,keys:string[])=>string][]=[
  ['use',['use','with','mode','directives','instructions','id','sha256','save'],key=>'Unsupported use option '+key],
  ['plugin',['id','label','plugin','with','save','sensitive','timeout','hooks'],(key,keys)=>'unsupported option '+key+'. Supported here: '+keys.join(', ')],
];

// Only walk lists owned by step containers. A request body, tool argument or
// compiled AI twin can have arbitrary keys, including "steps" and action names.
export function checkSourceActions(
  doc: Document,
  file: string,
  lines: LineCounter,
  scenario?: string,
  onText?: (node: unknown) => void,
) {
  function resolve(node: unknown): unknown {
    return isAlias(node) ? node.resolve(doc) : node;
  }
  let source: unknown = doc.contents;
  if (scenario !== undefined && isMap(source)) {
    const scenarios = resolve(source.get('scenarios', true));
    source = isMap(scenarios) ? resolve(scenarios.get(scenario, true)) : undefined;
  }
  if (!isMap(source)) return;
  const origin = scenario === undefined ? 'flow' : 'project';
  checkGuidance(doc, file, lines, source, origin, origin);
  if (scenario !== undefined) checkScenarioFormat(source, file, lines);
  const pending: unknown[] = [source.get('steps', true)];
  const visited = new Set<unknown>();
  while (pending.length) {
    const body = resolve(pending.pop());
    if (!isSeq(body) || visited.has(body)) continue;
    visited.add(body);
    for (const item of body.items) {
      const step=resolve(item);
      if (!isMap(step)) { onText?.(step); continue; }
      const ai=resolve(step.get('ai',true));
      onText?.(isMap(ai)?ai.get('instruction',true):ai);
      // An address on its own is not a step, and the general message would not say why.
      const url=step.items.find(({key})=>isScalar(key)&&key.value==='url');
      if (url&&isScalar(url.key)&&!step.items.some(({key})=>isScalar(key)&&actionKeys.has(String(key.value)))) {
        const {line,col}=lines.linePos(url.key.range?.[0]??0);
        const message='Unknown key url. Put the address under request.url, or use go to open a page. See https://miniperf.io/library/docs-journey-syntax.html';
        throw Object.assign(Error(`${file}:${line}:${col} ${message}`),
          {problems:[{line,column:col,severity:'error',code:'unknown_key',message}]});
      }
      checkConflicts(step, actionKeys, file, lines, origin);
      for(const [kind,keys,say] of closedSteps)if(step.has(kind))for(const {key} of step.items){
        if(!isScalar(key)||keys.includes(String(key.value)))continue;
        const {line,col}=lines.linePos(key.range?.[0]??0);
        const message=say(String(key.value),keys);
        throw Object.assign(Error(`${file}:${line}:${col} ${message}`),
          {problems:[{line,column:col,severity:'error',code:'unknown_key',message}]});
      }
      const saved=resolve(step.get('save',true));
      const save=isScalar(saved)?saved.value:undefined;
      if(step.has('decide')&&typeof save==='string'&&/^flow\._\d+(?:\.|$)/.test(save)){
        const node=step.get('save',true);
        const {line,col}=lines.linePos(isNode(node)?node.range?.[0]??0:0);
        throw Error(`${file}:${line}:${col} generated flow destinations cannot be authored`);
      }
      if (step.has('ai') || step.has('use') ||
          ['if', 'switch', 'decide', 'waitFor', 'wait-for', 'while', 'until'].some(key => step.has(key))) {
        checkGuidance(doc, file, lines, step, 'step', origin);
        checkGuidance(doc, file, lines, step.get('ai', true), 'ai', origin);
        for (const key of ['if', 'switch', 'decide', 'waitFor', 'wait-for', 'while', 'until'])
          checkGuidance(doc, file, lines, step.get(key, true), 'step', origin);
      }
      const loop = isLoopStep(step);
      if (loop) checkConflicts(step, loopBodies, file, lines, origin);
      if (step.has('if'))
        pending.push(step.get('then', true), step.get('else', true));
      const cases=resolve(step.get('cases',true));
      if(step.has('switch')&&isMap(cases)){
        const labels=new Set<string>();
        for(const arm of cases.items){
          const key=resolve(arm.key);
          if(!isScalar(key)||typeof key.value!=='string'){
            const {line,col}=lines.linePos(isNode(arm.key)?arm.key.range?.[0]??0:0);
            throw Error(`${file}:${line}:${col} switch case keys must be strings. Quote labels such as "true" or "false".`);
          }
          if(labels.has(key.value))throw Error(file+': switch case keys must be unique');
          labels.add(key.value);
          pending.push(arm.value);
        }
      }
      if (step.has('transaction') || step.has('while') || loop)
        pending.push(step.get('steps', true), step.get('do', true));
    }
  }
}

/** English steps where YAML took the rest of the line as a comment, such as `- Click #submit`. */
export function checkComments(doc: Document, lines: LineCounter, text: string, file: string, scenario?: string) {
  const found: (Location & { message: string; severity: 'error' | 'warning' })[] = [];
  checkSourceActions(doc, file, lines, scenario, node => {
    // Quoting the step is the fix, so only unquoted text can be cut.
    if (!isScalar(node) || node.type !== 'PLAIN' || typeof node.value !== 'string' || !node.range || certainFlowCall(node.value)) return;
    const [start, end, after] = node.range;
    if (!/^[ \t]+#/.test(text.slice(end, after))) return;
    const newline = text.indexOf('\n', end);
    const authored = text.slice(start, newline < 0 ? text.length : newline).trimEnd();
    const { line, col } = lines.linePos(text.indexOf('#', end));
    // A quoted list item is a step only when its words make it one. `ai:` always does.
    let message = 'Text after # is a comment.';
    // A comment never stops a project: where the step with it would be refused, no rewrite is offered.
    try {
      const plain = typeof normalizePromptStep(authored, file) === 'string';
      const bare = plain && /^[ \t]*-[ \t]+$/.test(text.slice(text.lastIndexOf('\n', start) + 1, start));
      message += ` To keep it, write: ${bare ? 'ai: ' : ''}'${authored.replaceAll("'", "''")}'`;
    } catch {}
    // One word left is a valid sentence, so the cut step would run as something else.
    found.push({ line, column: col, message, severity: /\s/.test(node.value.trim()) ? 'warning' : 'error' });
  });
  return found;
}
