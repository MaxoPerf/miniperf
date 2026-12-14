import {activity} from './activity.js';
import type {InspectionVerdict} from '../schemas/run-verdict.js';
import {verdictLines} from '../saved-verdict.js';
import {displayNames} from '../display-names.js';
import {explainResultScope} from '../assistant/result-explanation.js';
import type { PanelSelection } from '@maxoperf/miniperf-sdk';
import type { ReadStream } from 'node:tty';
import { ConcurrencySheet } from './controls.js';
import type { ControlCommand } from '../control.js';
import type { RegistryReceipt, ControlEvent } from '../controls/registry.js';
import { sampleKinds, type ResultAggregator, type ResultFilter, type ResultSummary, type SampleKind, type SampleOutcome } from '../results.js';
import { selectScopedEvidence } from '../selected-evidence.js';
import { stripVTControlCharacters } from 'node:util';
import { redactResultText } from '../ldjson.js';
import { bodyAvailability, redactEvidenceText } from '../evidence.js';
import type { ErrorBodyItem } from '../schemas/index.js';

export type TerminalFilter = 'all' | SampleOutcome;
/** A numeric window pins one observed epoch second (in milliseconds). */
export type TerminalWindow = 'run' | 'latest' | 'last30s' | number;
export type TerminalStatus = 'starting' | 'running' | 'stopping' | 'completed' | 'failed' | 'saved';
export interface TerminalPanel { id: string; title: string; render(selection: PanelSelection, signal: AbortSignal): string | Promise<string>; dispose?(): void | Promise<void> }
export interface TerminalState { hasControls?:boolean; runVerdict?:InspectionVerdict; aggregator: ResultAggregator; status: TerminalStatus; filter: TerminalFilter; tier?: SampleKind; window?: TerminalWindow; selectedId?: string;
  /** A null label opens the first named row. Omit to show scenarios. */
  selectedLabel?: string|null;
  evidence?: readonly ErrorBodyItem[]; evidenceEnabled?: boolean; evidenceNotice?: string; evidenceError?: string; detail?: boolean; explain?:boolean; detailScroll?: number; evidenceIndex?: number; panelText?: string; now?: number }
export interface TerminalControlTarget { registrationId?: string; canRefreshObservation?: boolean; actorId: string; runId: string; sessionId: string; runnerId: string; scenarioId: string; revision: number | undefined; observed?: unknown; observationError?: string; capabilities: readonly {kind: string; unit?: string; direction?: 'increase-only'}[] }
export interface TerminalControls { refreshRevisions?():Promise<void>; refreshSnapshots?(timeoutMs?:number):Promise<void>; targets(): readonly TerminalControlTarget[]; command(actorId: string, command: ControlCommand): Promise<RegistryReceipt>; subscribe?(listener: (event: ControlEvent) => void): () => void }
export interface TerminalOptions { runVerdict?:InspectionVerdict; initialFilter?: TerminalFilter; initialTier?: SampleKind; onExit?: (reason:'quit'|'interrupt') => void; evidenceNotice?: string; controls?: TerminalControls; aggregator: ResultAggregator; input?: NodeJS.ReadStream; output?: NodeJS.WriteStream; onStop?: () => void; evidence?: () => readonly ErrorBodyItem[]; evidenceEnabled?: boolean; panels?: readonly TerminalPanel[] }
function observedText(value: unknown): string {
  if (!value || typeof value !== 'object') return value === undefined ? 'unavailable' : safe(value);
  const object=value as Record<string,unknown>; const fields=['target','vus','active','busy','draining','paused','stopped','complete','completed','failed'];
  const items=fields.filter(key=>object[key]!==undefined).map(key=>`${key} ${safe(object[key])}`);
  if(Array.isArray(object.workers))items.unshift(`workers ${object.workers.length}`);
  return items.length ? items.join(' · ') : safe(JSON.stringify(value));
}
export const terminalFilters: readonly TerminalFilter[] = ['all','passed','failed_error_code','failed_assertion'];
const names: Record<SampleOutcome,string> = {passed:'Passed',failed_error_code:'Failed — by error code',failed_assertion:'Failed — by assertion'};
const safe = (value:unknown) => displayNames(stripVTControlCharacters(String(value ?? '')))
  .replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu,' ');
// Apply both result and exchange protections to the entire field before a
// viewport boundary can separate a credential from its name.
const field = (value:string) => redactResultText(redactEvidenceText(safe(value)));

const graphemes = new Intl.Segmenter(undefined,{granularity:'grapheme'});
const ascii = /^[\x20-\x7e]*$/;
function cells(cluster:string):number {
  if (/^[\p{Mark}\p{Default_Ignorable_Code_Point}]+$/u.test(cluster)) return 0;
  if (/[\p{Emoji_Presentation}\uFE0F\u20E3]/u.test(cluster)) return 2;
  return /^[\u1100-\u115f\u2329\u232a\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]/u.test(cluster)?2:1;
}
function width(text:string):number {
  if(ascii.test(text))return text.length;
  let length=0;
  for(const {segment} of graphemes.segment(text))length+=cells(segment);
  return length;
}

function* wrap(text:string,limit:number):Generator<string> {
  if(!text || limit<1){yield '';return;}
  if(ascii.test(text)){
    for(let start=0;start<text.length;start+=limit)yield text.slice(start,start+limit);
    return;
  }
  let start=0,used=0;
  for(const {segment,index} of graphemes.segment(text)){
    const size=cells(segment);
    if(used+size>limit && used){yield text.slice(start,index);start=index;used=0;}
    used+=size;
  }
  yield text.slice(start);
}

function fit(value:unknown,limit:number):string {
  const text=safe(value);
  if(limit<=0)return '';
  if(ascii.test(text))return text.length<=limit ? text : text.slice(0,limit-1)+'…';
  let used=0,cut=0;
  for(const {segment,index} of graphemes.segment(text)){
    used+=cells(segment);
    if(used>limit)return text.slice(0,cut)+'…';
    if(used<limit)cut=index+segment.length;
  }
  return text;
}
function pad(text:string,limit:number):string {
  const fitted=fit(text,limit);
  return fitted+' '.repeat(Math.max(0,limit-width(fitted)));
}
const ms = (value: number | null) => value === null ? 'unavailable' : `${value} ms`;
const tierNames = { transaction:'Transactions', step:'Steps', request:'Requests' } as const;

function windowScope(window: TerminalWindow, latest: number | undefined): {label: string; bounds: ResultFilter} {
  if (window === 'run') return {label:'Whole run', bounds:{}};
  const end = typeof window === 'number' ? window : latest;
  const name = window === 'latest' ? 'Latest second' : 'Last 30 seconds';
  if (end === undefined) return {label:name, bounds:{}};
  const date = new Date(end);
  const iso = Number.isFinite(date.getTime()) ? date.toISOString() : '';
  const label = typeof window === 'number' ? (iso ? iso.replace('T',' ').replace('.000Z',' UTC') : `Epoch ms ${end}`) :
    `${name} through ${iso ? iso.slice(11,19)+' UTC' : end+' ms'}`;
  const fromMs = window === 'last30s' ? Math.max(0, end - 29000) : end;
  return {label, bounds:{fromMs, toMs:end+1000}};
}

function count(summary: ResultSummary): string {
  return summary.selectionUnavailable ? 'unavailable' : String(summary.count);
}
function percentiles(label: string, summary: ResultSummary | undefined): string {
  const available = summary && !summary.selectionUnavailable;
  return `${label} p95 ${ms(available ? summary.p95Ms : null)} · p99 ${ms(available ? summary.p99Ms : null)}`;
}

function exchangeScope(window: TerminalWindow, filter: TerminalFilter): boolean {
  return window === 'run' && filter !== 'passed';
}


/** Render a read-only selection of the canonical result population. */
export function renderTerminal(state: TerminalState, columns = 80, rows = 24): string {
  const index = state.aggregator.scopeIndex(state.tier ?? 'transaction');
  return renderScope(state,index,columns,rows).text;
}

function renderScope(state: TerminalState, index: ReturnType<ResultAggregator['scopeIndex']>, columns: number, rows: number) {
  columns = Math.max(20,Math.floor(columns)); rows = Math.max(5,Math.floor(rows));
  const aggregate = state.aggregator;
  const tier = state.tier ?? 'transaction';
  const window = state.window ?? 'run';
  const {scenarios, latestMs:latest} = index;
  const scenarioIds = [...scenarios.keys()].sort();
  const selected = scenarioIds.includes(state.selectedId ?? '') ? state.selectedId! : scenarioIds[0];
  const stale = state.status === 'running' && latest !== undefined && (state.now ?? Date.now()) - latest > 5000;
  const scope = windowScope(window, latest);
  const population = {sampleKind:tier, outcome:state.filter};
  const scoped = {...population, ...scope.bounds};
  const whole = aggregate.snapshot(population);
  const current = latest === undefined ? undefined : aggregate.snapshot({...population, fromMs:latest, toMs:latest+1000});
  const summary = window === 'run' ? whole : window === 'latest' && current ? current : aggregate.snapshot(scoped);
  const first = selected ? scenarios.get(selected) : undefined;
  // Enumerate all named labels at this tier, including those with no samples
  // in the selected window or outcome. COMBINED is a rollup, not a sibling.
  const byLabel = state.selectedLabel !== undefined;
  const ids = byLabel ? [...(first?.labels ?? [])].filter(name=>name!=='COMBINED').sort() : scenarioIds;
  const requestedLabel = state.selectedLabel ?? ids[0];
  const label = byLabel && ids.includes(requestedLabel) ? requestedLabel : undefined;
  const focused = byLabel ? label : selected;
  const scenario = selected ? aggregate.snapshot({...scoped, scenarioId:selected}) : undefined;
  const detailScope = {...scoped, scenarioId:selected, label};
  const detail = byLabel ? (label ? aggregate.snapshot(detailScope) : undefined) : scenario;
  function exchanges() {
    const items = state.evidence ?? [];
    return selectScopedEvidence(aggregate,label ? items.filter(item=>item.sample_label===label) : items,tier,state.filter,selected);
  }
  const sampleCount = summary.selectionUnavailable ? 'samples unavailable' : `${summary.count} ${summary.count === 1 ? 'sample' : 'samples'}`;
  const cohort = state.filter === 'all' ? 'All '+tierNames[tier].toLowerCase() : names[state.filter];
  const lines = [
    `miniperf  |  ${state.status.toUpperCase()}${stale ? ' · STALE' : ''}  |  ${scope.label}`,
    ...(state.status === 'saved' && state.runVerdict ? verdictLines(state.runVerdict) : []),
    `${tierNames[tier]}: ${cohort}  |  ${sampleCount}  |  All scenarios`,
    percentiles('All-run', whole),
    percentiles('Latest second', current),
  ];
  if(tier==='transaction'){
    const {recent,total}=activity(aggregate,latest,current,whole);
    // Append only whole phrases when they fit. Keep the compact layout usable.
    for(const [index,text] of [[lines.length-2,total],[lines.length-1,recent]] as const){
      const extended=lines[index]+' · '+text;
      if(width(extended)<=columns)lines[index]=extended;
    }
  }
  if (window !== 'run' && window !== 'latest') lines.push(percentiles('Window', summary));
  if (!scenarioIds.length) lines.push('Waiting for samples.');
  else if (summary.selectionUnavailable) lines.push('Outcome breakdown is unavailable for this selection.');
  else if (!summary.count) lines.push(state.filter==='failed_assertion' ?
    `No assertion-classified ${tierNames[tier].toLowerCase()}.` : `No ${tierNames[tier].toLowerCase()} match this scope.`);
  else if (!summary.timingAvailable) lines.push('Timing breakdown is unavailable for this selection.');
  const details:Array<string | ResultSummary['errors'][number]>=[`${state.explain ? 'Explain' : 'Selected scenario'} / ${field(first?.scenarioRef ?? selected ?? 'none')}`];
  if (byLabel) details.push(label ? 'Label: '+field(label) :
    ids.length ? 'Selected label unavailable.' : 'No named labels for this tier.');
  if (state.explain && detail && selected && first) {
    const explanation=explainResultScope(filter=>aggregate.snapshot(filter),detailScope,detail);
    const samples=(n:number|null)=>n===null ? 'samples unavailable' : `${n} sample${n===1?'':'s'}`;
    const {all,passed,knownFailures,unknownVerdicts,p95DifferenceMs:delta}=explanation;
    details.push(`Selected: ${samples(explanation.selected.count)} · p95 ${ms(explanation.selected.p95Ms)}`,
      `All: ${samples(all.count)} · p95 ${ms(all.p95Ms)}`,
      `Passed: ${samples(passed.count)} · p95 ${ms(passed.p95Ms)}`);
    details.push(delta===null ? 'P95 comparison unavailable.' : delta===0 ? 'Both cohorts have the same p95.' :
      `All-sample p95 is ${Math.abs(delta)} ms ${delta>0 ? 'higher' : 'lower'}.`);
    details.push(knownFailures===null ? 'Failure count unavailable.' : `${knownFailures} known failure${knownFailures===1?'':'s'}`+
      (unknownVerdicts ? ` · ${unknownVerdicts} unknown verdict${unknownVerdicts===1?'':'s'}` : ''));
    if (knownFailures && explanation.failures) {
      const categories=explanation.failures;
      details.push([`${categories.assertion} assertion`,`${categories.errorCode} error-code`,
        ...(categories.unclassified ? [`${categories.unclassified} unclassified`] : [])].join(' · '));
    }
    if (!exchangeScope(window,state.filter)) details.push('Exchange roles outside this scope.');
    else if (!state.evidenceEnabled) details.push(state.evidenceNotice ?? 'Exchange capture is off.');
    else if (first.multipleExecutors || detail.selectionUnavailable || state.evidenceError) details.push('Exchange attribution unavailable.');
    else {
      const roles=exchanges();
      if (!roles.length) details.push('No attributed exchange roles.');
      else {
        const matched=roles.filter(item=>item.evidence_match==='error_group').length;
        details.push(`Error-group roles: ${matched} · Related roles: ${roles.length-matched}`);
      }
    }
  } else if (detail && first) {
    const denominator = !byLabel || !scenario || detail.selectionUnavailable ? '' :
      scenario.selectionUnavailable ? ' (scenario total unavailable)' : ' of '+scenario.count+' in scenario';
    details.push(`Executor: ${first.multipleExecutors ? 'Multiple' : field(first.executor)}`,`${tierNames[tier]}: ${count(detail)}${denominator}`,
      percentiles('Window',detail));
    if ((byLabel || tier !== 'transaction') && !detail.selectionUnavailable) details.push(`Known failures: ${detail.knownFailures}`);
    if(!detail.selectionUnavailable) for(const e of detail.errors) details.push(e);
    if(state.detail) {
      if(!exchangeScope(window,state.filter)) details.push('Exchanges require whole-run failures.');
      else if(first.multipleExecutors) details.push('Exchange identity is unavailable for this selection.');
      else if(!state.evidenceEnabled) details.push(state.evidenceNotice ?? 'Exchange capture is off.');
      else if(state.evidenceError) details.push(`Exchange unavailable: ${field(state.evidenceError)}`);
      else {
        const evidence = exchanges();
        if (!evidence.length) details.push(detail.selectionUnavailable ? 'Exchange identity is unavailable for this selection.' :
          'No captured exchange for this selection.');
        else {
          const item = evidence[(state.evidenceIndex ?? 0) % evidence.length];
          const relation = item.evidence_match === 'error_group' ? 'Matching error group' : 'Related sample';
          details.push(`${relation} · ${item.role}: ${field(item.request.method)} ${redactEvidenceText(safe(item.request.url ?? 'URL unavailable'))}`,`Response status: ${item.response.status ?? 'unavailable'}`);
          for (const [label, side] of [['Request',item.request],['Response',item.response]] as const) {
            const available=bodyAvailability(side);details.push(`${label} body: ${available}${side.body_truncated?' · truncated':''}${side.body_encoding==='base64'?' · base64':''}`);
            if(side.body_text) for(const line of side.body_text.split('\n'))details.push(line);
          }
        }
      }
    }
  }
  const wide = columns >= 120;
  const available = Math.max(0,rows - lines.length - 1);
  const panel = state.panelText?.split('\n').slice(0,Math.floor(available / 3)) ?? [];
  const contentRows = Math.max(0,available - (panel.length ? panel.length + 1 : 0));
  // Keep the selected row on screen even when the scenario list fills the terminal.
  // A compact layout gives the selected evidence its own space below the table.
  const tableCapacity = wide ? contentRows : Math.max(1,Math.floor(contentRows / 2));
  const visibleCount = Math.max(0,tableCapacity - 1);
  const selectedIndex = focused === undefined ? 0 : ids.indexOf(focused);
  const start = Math.min(Math.max(0,ids.length - visibleCount),Math.max(0,selectedIndex - Math.floor(visibleCount / 2)));
  const table = [`${pad(byLabel?'Label':'Scenario',24)} ${pad('Executor',12)} ${pad('Count',11)} p95`];
  for (const id of ids.slice(start,start + visibleCount)) {
    const bucket = byLabel ? first! : scenarios.get(id)!;
    const stats = id === focused ? detail! : aggregate.snapshot(byLabel ? {...detailScope,label:id} : {...scoped,scenarioId:id});
    table.push(`${id===focused?'>':' '} ${pad(field(byLabel ? id : bucket.scenarioRef ?? id),22)} ${pad(bucket.multipleExecutors ? 'Multiple' : field(bucket.executor),12)} ${pad(count(stats),11)} ${ms(stats.selectionUnavailable ? null : stats.p95Ms)}`);
  }
  // The selected scenario heading stays pinned. Clamp the live offset too so one
  // reverse keystroke works after holding the scroll key or enlarging the window.
  const detailRows = wide ? contentRows : Math.max(0,contentRows-table.length-1);
  const left=Math.floor(columns*.56), right=wide?columns-left-3:columns;
  const viewport:string[]=[];
  const expanded=state.detail || state.explain;
  const requested=expanded ? Math.max(0,state.detailScroll ?? 0) : 0;
  // Only measure through the requested page. The overview keeps its compact rows.
  page: for(const item of details){
    const line=typeof item==='string'?item:`Error ${field(item.code)}: ${field(item.message)} (${item.count})`;
    for(const row of expanded ? wrap(safe(line),right) : [fit(line,right)]){
      viewport.push(row);
      if(viewport.length>=requested+detailRows)break page;
    }
  }
  const scroll = Math.min(requested,Math.max(0,viewport.length - Math.max(2,detailRows)));
  viewport.splice(1,scroll);
  if (wide) {
    for(let i=0;i<Math.min(contentRows,Math.max(table.length,viewport.length));i++) lines.push(`${pad(table[i]??'',left)} | ${viewport[i]??''}`);
  } else {
    lines.push(...table,'',...viewport.slice(0,detailRows));
  }
  if(panel.length)lines.push('',...panel);
  const leave = ['completed','failed','saved'].includes(state.status) ? 'q exit' : 'q stop';
  const hints = ['? help',expanded?'[ ] scroll':'a explain',byLabel?'Tab scenarios':'Tab labels','↑/↓ select','f outcome','t tier','w window'];
  if (columns >= 80) hints.push('e exchange');
  if (columns >= 120) {
    if (state.hasControls && state.status !== 'saved') hints.push('c controls');
    hints.push(',/. second','p panel');
  }
  while (hints.length>2 && width([...hints,leave].join('  '))>columns) hints.pop();
  const footerKeys = [...hints,leave].join('  ');
  lines.push('',footerKeys);
  const footer=lines.pop()!;
  return {scroll, ids, focused, text:[...lines.slice(0,rows-1),footer].map(line=>fit(line,columns)).join('\n')};
}

function keyboardHelp(hasControls:boolean, query: string, status: TerminalStatus, columns: number, rows: number): string {
  const keys = [
    '↑/↓ or k/j   Select a scenario or label',
    'Tab          Switch between scenarios and their labels',
    'f            Cycle the outcome filter',
    't            Cycle transaction, step and request tiers',
    'w            Time window: whole run, latest second, last 30 seconds',
    ', / .        View the previous or next observed second',
    'a            Explain the selected scope',
    'e or Enter   Open or close detail and exchanges',
    'r            Next captured sample',
    '[ / ]        Scroll the selected detail pane',
    'p            Cycle extension panels',
  ];
  if (hasControls && status !== 'saved') keys.push('c            Open workload controls');
  keys.push(status === 'running' || status === 'starting' ? 'q            Confirm stopping the run' : 'q            Exit the view');
  const matches = keys.filter(line => line.toLowerCase().includes(query.toLowerCase()));
  const content = ['Keyboard help', `Search bindings  ${query || '(type to filter)'}`, '', ...(matches.length ? matches : ['No matching bindings.'])];
  return [...content.slice(0, Math.max(1, rows-1)), 'Esc or ? returns to the selected scenario'].map(line => fit(line,columns)).join('\n');
}

/** Attach to a real TTY. The caller owns the aggregator and adds each observation once. */
export function attachTerminal(options: TerminalOptions) {
  const input=options.input ?? process.stdin, output=options.output ?? process.stdout;
  const tty=Boolean(input.isTTY && output.isTTY); let disposed=false;
  const styled = tty && !process.env.NO_COLOR && process.env.TERM !== 'dumb' && (output.getColorDepth?.() ?? 1) >= 4;
  let status: TerminalStatus='starting', filter: TerminalFilter=options.initialFilter ?? 'all', selectedId: string | undefined, detail=false, explain=false, panelText='';
  let tier: SampleKind = options.initialTier ?? 'transaction', window: TerminalWindow = 'run';
  let selectedLabel:string|null|undefined;
  let visibleOrder:string[]=[];
  let helpOpen = false, helpQuery = '';
  let panelIndex=-1, lastFrame='', confirmStop=false;
  let panelRequest: AbortController | undefined;
  let detailScroll=0, evidenceIndex=0;
  const render=() => {
    if(!tty || disposed)return;
    let base = '';
    if (!controls.open && !helpOpen) {
      const index = options.aggregator.scopeIndex(tier);
      selectedId ??= [...index.scenarios.keys()].sort()[0];
      let evidence: readonly ErrorBodyItem[] | undefined, evidenceError: string | undefined;
      const scenario = selectedId ? index.scenarios.get(selectedId) : undefined;
      if ((detail || explain) && scenario && !scenario.multipleExecutors && exchangeScope(window,filter) && options.evidenceEnabled) {
        try { evidence = options.evidence?.(); } catch(error) { evidenceError=error instanceof Error ? error.message : String(error); }
      }
      const rendered = renderScope({hasControls:Boolean(options.controls),aggregator:options.aggregator,runVerdict:options.runVerdict,status,filter,tier,window,selectedId,selectedLabel,evidence,evidenceError,
        evidenceEnabled:options.evidenceEnabled,evidenceNotice:options.evidenceNotice,detail,explain,detailScroll,evidenceIndex,panelText},
        index,output.columns || 80,output.rows || 24);
      base = rendered.text;
      visibleOrder = rendered.ids;
      if (selectedLabel === null && rendered.focused) selectedLabel = rendered.focused;
      detailScroll = rendered.scroll;
    }
    let view = controls.open ? controls.lines(output.rows || 24).map(line=>fit(line,output.columns || 80)).join('\n') : base;
    if (helpOpen) view = keyboardHelp(Boolean(options.controls),helpQuery,status,output.columns || 80,output.rows || 24);
    const frame=confirmStop ? view.split('\n').slice(0,-1).concat('Stop the running test? y confirm · n cancel').join('\n') : view;
    if(frame!==lastFrame){
      const painted = styled ? frame.split('\n').map((line, index) => {
        if(index === 0) {
          const color = status === 'failed' ? '31' : status === 'stopping' ? '33' : '36';
          return `\x1b[1;${color}m${line}\x1b[0m`;
        }
        if(line.startsWith('> ')) return `\x1b[1m${line}\x1b[0m`;
        if(line.startsWith('Scenario ') || line.startsWith('Label ') || line.startsWith('Selected scenario /')) return `\x1b[36m${line}\x1b[0m`;
        return line;
      }).join('\n') : frame;
      output.write(`\x1b[H\x1b[2J${painted}`);
      lastFrame=frame;
    }
  };
  const controls = new ConcurrencySheet(options.controls,()=>!disposed && status==='running',render,observedText);
  const stop=() => { if(status==='stopping'||status==='completed'||status==='failed'||status==='saved')return;status='stopping';render();options.onStop?.(); };
  const closePanel = () => {
    panelRequest?.abort();
    panelRequest = undefined;
    panelText = '';
  };
  const showPanel = async (panel: TerminalPanel) => {
    closePanel();
    const request = new AbortController();
    panelRequest = request;
    const index = options.aggregator.scopeIndex(tier, filter);
    const scenarioId = selectedId && index.scenarios.has(selectedId) ? selectedId : [...index.scenarios.keys()].sort()[0];
    const bounds = windowScope(window, index.latestMs).bounds;
    const stats = scenarioId ? options.aggregator.snapshot({sampleKind:tier, outcome:filter, scenarioId, ...bounds}) : undefined;
    const selection: PanelSelection = {
      schemaVersion:'1.0.0', sampleKind:tier, outcome:filter, window, scenarioId, fromMs:bounds.fromMs, toMs:bounds.toMs,
      count:stats?.selectionUnavailable ? null : stats?.count ?? 0,
      knownFailures:stats?.selectionUnavailable ? null : stats?.knownFailures ?? 0,
      p95Ms:stats?.p95Ms ?? null, p99Ms:stats?.p99Ms ?? null,
    };
    panelText = `${safe(panel.title)}: loading`;
    render();
    try {
      const result = await panel.render(selection, request.signal);
      if (!request.signal.aborted) panelText = `${safe(panel.title)}\n${result.slice(0,16384)}`;
    } catch (error) {
      if (!request.signal.aborted) panelText = `${safe(panel.title)}: ${safe(error instanceof Error ? error.message : error)}`;
    }
    if (!request.signal.aborted) render();
  };
  const handleKey=(value: string) => {
    if(value==='\x03'){if(status==='completed'||status==='failed'||status==='saved')options.onExit?.('interrupt');else stop();return;}
    if(confirmStop){if(value==='y'){confirmStop=false;stop();}else if(value==='n'||value==='\x1b'){confirmStop=false;render();}return;}
    if (helpOpen) {
      if (value === '\x1b' || value === '?') { helpOpen = false; helpQuery = ''; }
      else if (value === '\x7f' || value === '\b') helpQuery = helpQuery.slice(0,-1);
      else if (/^[ -~]$/.test(value) && helpQuery.length < 48) helpQuery += value;
      render();
      return;
    }
    if(controls.open){controls.key(value);return;}
    if(options.controls && value==='c' && status!=='saved'){controls.show();return;}
    if(value==='q'){if(status==='completed'||status==='failed'||status==='saved'){options.onExit?.('quit');}else if(status==='running'||status==='starting'){confirmStop=true;render();}return;}
    if (value === '?') { helpOpen = true; helpQuery = ''; render(); return; }
    if (['\x1b[A','k','\x1b[B','j'].includes(value)) {
      const all = visibleOrder;
      const direction = value === '\x1b[A' || value === 'k' ? -1 : 1;
      const index = Math.max(0, all.indexOf(selectedLabel ?? selectedId ?? all[0]));
      const next = all[Math.max(0, Math.min(all.length-1, index+direction))];
      if(selectedLabel===undefined)selectedId=next;
      else selectedLabel=next??null;
      detailScroll = evidenceIndex = 0;
    } else if (value === '\t') {
      selectedLabel = selectedLabel===undefined ? null : undefined;
      detailScroll = evidenceIndex = 0;
      detail=explain=false;
      closePanel();
    } else if (value === 'f') {
      filter = terminalFilters[(terminalFilters.indexOf(filter)+1) % terminalFilters.length];
      detailScroll = evidenceIndex = 0;
    } else if (value === 't') {
      selectedLabel = undefined;
      tier = sampleKinds[(sampleKinds.indexOf(tier)+1) % sampleKinds.length];
      detailScroll = evidenceIndex = 0;
    } else if (value === 'w') {
      window = window === 'run' ? 'latest' : window === 'latest' ? 'last30s' : 'run';
      detailScroll = evidenceIndex = 0;
    } else if (value === ',' || value === '.') {
      const {observedSeconds, latestMs} = options.aggregator.scopeIndex(tier,filter);
      if (latestMs !== undefined) {
        const at = typeof window === 'number' ? window : latestMs;
        window = value === ',' ? observedSeconds.findLast(second => second < at) ?? observedSeconds[0] :
          observedSeconds.find(second => second > at) ?? 'latest';
      }
      detailScroll = evidenceIndex = 0;
    }
    else if(value==='a'){explain=!explain;detail=false;detailScroll=0;closePanel();}
    else if(value==='e'||value==='\r'){detail=!detail;explain=false;detailScroll=0;}
    else if(value==='r' && detail){evidenceIndex++;detailScroll=0;}
    else if(value===']' && (detail||explain))detailScroll++;
    else if(value==='[' && (detail||explain))detailScroll=Math.max(0,detailScroll-1);
    else if(value==='\x1b'){
      if(!detail&&!explain&&selectedLabel!==undefined){selectedLabel=undefined;evidenceIndex=0;}
      detail=explain=false;closePanel();
    }
    else if(value==='p' && options.panels?.length){
      // PanelSelection carries scenario totals, not a label.
      if(selectedLabel!==undefined){selectedLabel=undefined;detail=false;detailScroll=evidenceIndex=0;}
      explain=false;
      void showPanel(options.panels[++panelIndex % options.panels.length]);
    }
    if (panelRequest && ['k','j','\x1b[A','\x1b[B','t','f','w',',','.'].includes(value)) closePanel();
    render();
  };
  let keyBuffer='', escapeTimer: NodeJS.Timeout | undefined;
  const key=(data: Buffer | string) => {
    keyBuffer+=data.toString();
    if(escapeTimer){clearTimeout(escapeTimer);escapeTimer=undefined;}
    while(keyBuffer){
      if(keyBuffer.startsWith('\x1b')){
        if(keyBuffer==='\x1b'||keyBuffer==='\x1b['){escapeTimer=setTimeout(()=>{keyBuffer='';handleKey('\x1b');},25);return;}
        if(keyBuffer.startsWith('\x1b[A')||keyBuffer.startsWith('\x1b[B')){handleKey(keyBuffer.slice(0,3));keyBuffer=keyBuffer.slice(3);continue;}
        handleKey('\x1b');keyBuffer=keyBuffer.slice(1);continue;
      }
      handleKey(keyBuffer[0]);keyBuffer=keyBuffer.slice(1);
    }
  };
  const resize=()=>render();
  const unsubscribe=options.controls?.subscribe?.(()=>render());
  let nextSampleFrame = 0;
  const originalRaw=Boolean((input as ReadStream).isRaw);
  let ticker: NodeJS.Timeout | undefined;
  if(tty){ticker=setInterval(()=>{if(controls.open)controls.tick();else render();},1000);ticker.unref();(input as ReadStream).setRawMode(true);input.resume();input.on('data',key);output.on('resize',resize);output.write('\x1b[?1049h\x1b[?25l');render();}
  return {
    refresh(){
      if(status==='starting')status='running';
      if(!tty)return;
      const now=performance.now();
      if(now<nextSampleFrame)return;
      nextSampleFrame=now+100;
      render();
    },
    finish(next: 'completed'|'failed'|'saved'){status=next;render();},
    dispose(){if(disposed)return;disposed=true;closePanel();unsubscribe?.();if(escapeTimer)clearTimeout(escapeTimer);if(ticker)clearInterval(ticker);if(tty){input.off('data',key);output.off('resize',resize);(input as ReadStream).setRawMode(originalRaw);input.pause();output.write('\x1b[?25h\x1b[?1049l');}for(const panel of options.panels??[])Promise.resolve().then(()=>panel.dispose?.()).catch(()=>{});},
  };
}
