/** The screens of the interactive dashboard, drawn from the result aggregator. */
import {withErrorLink} from '../error-docs.js';
import type {ErrorBodyItem} from '../schemas/index.js';
import type {InspectionVerdict} from '../schemas/run-verdict.js';
import {verdictLines} from '../saved-verdict.js';
import type {RunSummary} from '../journey/failures.js';
import {explainResultScope} from '../assistant/result-explanation.js';
import {selectScopedEvidence} from '../selected-evidence.js';
import {redactResultText} from '../ldjson.js';
import {bodyAvailability, redactEvidenceText} from '../evidence.js';
import {percentileOf, type ResultAggregator, type ResultFilter, type ResultSummary, type SampleKind, type SampleOutcome} from '../results.js';
import {Canvas, chart, clock, fit, fitColumns, hbar, keyBar, keyRows, num, peak, percent, plotColumns, safe, spark, stackedColumns,
  tableRow, width, wrap, type Column, type Look, plainLook} from './chart.js';

export type TerminalFilter = 'all' | SampleOutcome;
/** A numeric window pins one observed epoch second (in milliseconds). */
export type TerminalWindow = 'run' | 'latest' | 'last30s' | number;
export type TerminalStatus = 'starting' | 'running' | 'stopping' | 'completed' | 'failed' | 'saved';
/** What the project declares about the run. Every field is omitted when unknown. */
export interface RunMeta { title?: string; durationMs?: number; users?: number; target?: string }
export interface TerminalState { hasHandoff?: boolean; hasControls?: boolean; hasPanels?: boolean; runVerdict?: InspectionVerdict;
  /** The saved summary of a finished run, and why there is none when it is damaged. */
  run?: RunSummary; runNote?: string; aggregator: ResultAggregator; status: TerminalStatus; filter: TerminalFilter; tier?: SampleKind; window?: TerminalWindow; selectedId?: string;
  /** A null label opens the first named row. Omit to show scenarios. */
  selectedLabel?: string|null;
  evidence?: readonly ErrorBodyItem[]; evidenceEnabled?: boolean; evidenceNotice?: string; evidenceError?: string; detail?: boolean; explain?: boolean; detailScroll?: number; evidenceIndex?: number; panelText?: string; now?: number;
  meta?: RunMeta;
  /** Measured active virtual users over time, when the runner reports them apart from samples. */
  users?: readonly {atMs: number; active: number}[];
  /** Virtual users that ended early after a failed step. */
  stoppedUsers?: number;
  /** Replaces the status word once the run has ended, with a line saying why. */
  outcome?: {label?: string; notice?: string; failed?: boolean; exitCode?: number};
  elapsedMs?: number;
}

export const terminalFilters: readonly TerminalFilter[] = ['all','passed','failed_error_code','failed_assertion'];
export const ended = (status: TerminalStatus) => status === 'completed' || status === 'failed' || status === 'saved';
const names: Record<SampleOutcome,string> = {passed:'Passed', failed_error_code:'Failed — by error code', failed_assertion:'Failed — by assertion'};
const tierNames = {transaction:'Transactions', step:'Steps', request:'Requests'} as const;
const unitNames = {transaction:'tx', step:'steps', request:'req'} as const;
// Apply both result and exchange protections to the entire field before a
// viewport boundary can separate a credential from its name.
const field = (value: string) => redactResultText(redactEvidenceText(safe(value)));
// Milliseconds are never grouped: 1096, not 1,096, so a value can be searched and compared.
const ms = (value: number | null) => value === null ? 'unavailable' : `${Math.round(value)} ms`;
const cell = (value: number | null) => value === null ? '-' : String(value);
const count = (summary: ResultSummary | undefined) => !summary ? '0' : summary.selectionUnavailable ? 'unavailable' : num(summary.count);
function failures(summary: ResultSummary): {text: string; rate: number; known: string} {
  if (summary.selectionUnavailable) return {text:'unavailable', rate:0, known:'unavailable'};
  return {text:summary.unknownVerdicts ? 'unavailable' : percent(summary.knownFailures, summary.count),
    rate:summary.count ? summary.knownFailures/summary.count : 0, known:num(summary.knownFailures)};
}

export function windowScope(window: TerminalWindow, latest: number | undefined): {label: string; bounds: ResultFilter} {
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
export const exchangeScope = (window: TerminalWindow, filter: TerminalFilter) => window === 'run' && filter !== 'passed';

interface Row { id: string; label: string; stepLabel?: string }
/** A step is shown by its own name, under its transaction when that is not the scenario. */
export function rowOf(scope: {label: string; stepLabel?: string; scenarioRef?: string; scenarioId: string}): Row {
  const {label, stepLabel} = scope;
  if (!stepLabel) return {id:label, label};
  return {id:label === (scope.scenarioRef ?? scope.scenarioId) ? stepLabel : label+' › '+stepLabel, label, stepLabel};
}

interface Point { summary?: ResultSummary; seconds: number; from: number; to: number }
/** `from` is the run time of the first column: above zero once a long live run folds its older seconds. */
interface Timeline { start: number; from: number; span: number; points: (Point|null)[] }
/** One point per chart column over the planned duration. Columns not yet reached stay empty. */
function timeline(state: TerminalState, seconds: readonly number[], filter: ResultFilter, columns: number): Timeline | undefined {
  if (!seconds.length) return undefined;
  const start = seconds[0], elapsed = (seconds.at(-1)! - start)/1000 + 1;
  const first = state.aggregator.scopeIndex(filter.sampleKind ?? 'transaction').firstMs ?? start;
  const from = (start - first)/1000;
  // A folded run charts only the seconds it still keeps, so the planned duration no longer sets the axis.
  const span = from ? elapsed : Math.max(elapsed, Math.ceil((state.meta?.durationMs ?? 0)/1000));
  const n = Math.max(1, Math.min(columns, span));
  const groups = state.aggregator.groups({...filter, fromMs:start}, scope => Math.min(n-1, Math.floor((scope.timestampMs-start)/1000*n/span)));
  return {start, from, span, points:Array.from({length:n}, (_, i) => {
    const from = Math.ceil(i*span/n), to = Math.min(elapsed, Math.ceil((i+1)*span/n));
    return to <= from ? null : {summary:groups.get(i), seconds:to-from, from, to};
  })};
}
const series = (line: Timeline | undefined, value: (point: Point) => number | null) => line?.points.map(point => point && value(point)) ?? [];
const rate = (line: Timeline | undefined, value: (summary: ResultSummary) => number) => series(line, point =>
  point.summary?.selectionUnavailable ? null : point.summary ? value(point.summary)/point.seconds : 0);
const quantile = (line: Timeline | undefined, q: number) => series(line, point => percentileOf(point.summary, q));

/** Measured virtual users per column, from the runner or from the samples themselves. */
function userSeries(state: TerminalState, line: Timeline | undefined): (number|null)[] {
  const history = state.users;
  if (history?.length) {
    const start = line?.start ?? history[0].atMs;
    if (!line) return history.map(item => item.active);
    let at = 0, value: number | null = null;
    return series(line, point => {
      while (at < history.length && history[at].atMs < start + point.to*1000) value = history[at++].active;
      return value;
    });
  }
  return series(line, point => point.summary ? state.aggregator.reportConcurrency(point.summary, '', line!.start + (point.to-1)*1000) : null);
}
const latestValue = (values: readonly (number|null)[]) => values.findLast(value => value !== null) ?? null;

const latencyMark = {p50:'*', p90:'o', p95:'+', p99:'!'};

/** Latency buckets with round edges up to p99; the last one takes everything slower. */
export function distribution(summary: ResultSummary, maxRows: number): {label: string; n: number; low: number}[] {
  const hist = summary.rtHist && !summary.selectionUnavailable ? Object.entries(summary.rtHist).map(([k, n]) => [Number(k), n] as const) : [];
  if (!hist.length || maxRows < 1) return [];
  const top99 = Math.max(1, percentileOf(summary, .99) ?? 1);
  const buckets = Math.min(8, maxRows);
  const magnitude = 10 ** Math.floor(Math.log10(Math.max(1, top99/buckets)));
  const step = Math.max(1, [1,2,2.5,5,10].map(f => f*magnitude).find(v => v*buckets >= top99) ?? magnitude*10);
  return Array.from({length:buckets}, (_, i) => {
    const low = i*step, high = i === buckets-1 ? Infinity : low+step;
    return {label:i === 0 ? '< '+num(high === Infinity ? low : high) : high === Infinity ? '≥ '+num(low) : num(low)+'–'+num(high),
      n:hist.reduce((sum, [value, weight]) => value >= low && value < high ? sum+weight : sum, 0), low};
  });
}

export interface Screen { canvas: Canvas; scroll: number; ids: string[]; focused?: string }
type Keys = (readonly [string,string])[];

function footer(state: TerminalState, columns: number, view: 'overview'|'drill'|'sheet'): Keys[] {
  const leave: [string,string] = ['q', ended(state.status) ? 'exit' : 'stop'];
  const keys: Keys = view === 'overview' ? [['↑↓','select'], ['Enter','detail'], ['Tab','labels'], ['e','exchange']] :
    view === 'drill' ? [['Esc','back'], ['↑↓','step'], ['Enter','exchange'], ['Tab','scenarios']] : [['Esc','back'], ['[ ]','scroll'], ['r','next']];
  keys.push(['f','outcome'], ['t','tier'], ['w','window'], [',.','second'], ['a','explain']);
  if (state.hasControls && state.status !== 'saved') keys.push(['c','controls']);
  if (state.hasPanels) keys.push(['p','panel']);
  if (state.hasHandoff && ended(state.status)) keys.push(['m','MaxoPerf']);
  keys.push(['?','help'], leave);
  return keyRows(keys, columns) as Keys[];
}

function header(c: Canvas, state: TerminalState, latest: number | undefined, first: number | undefined, users: number | null, windowLabel: string): void {
  const stale = state.status === 'running' && latest !== undefined && (state.now ?? Date.now()) - latest > 5000;
  const word = (state.outcome?.label ?? state.status.toUpperCase()) + (stale ? ' · STALE' : '');
  const color = state.status === 'failed' || state.outcome?.failed ? 'rd' : state.status === 'stopping' || stale ? 'ye' : state.status === 'saved' ? 'cy' : 'gr';
  let x = c.segments(0, 0, ['miniperf', 'b '+color]);
  if (state.meta?.title) x = c.put(x+2, 0, fit(state.meta.title, Math.max(8, c.width - width(word) - 40)), '');
  x = c.segments(x+2, 0, ['● '+word, 'b '+color]);
  const wide = c.width >= 100;
  // Listed in the order shown; the rank decides what a narrow header drops first.
  const parts: {text: string; rank: number}[] = [];
  const elapsed = state.elapsedMs === undefined ? (first !== undefined && latest !== undefined ? (latest-first)/1000+1 : undefined) : state.elapsedMs/1000;
  const planned = state.meta?.durationMs ? state.meta.durationMs/1000 : undefined;
  if (elapsed !== undefined && state.status !== 'saved') {
    let text = clock(elapsed) + (planned ? (wide ? ' / ' : '/') + clock(planned) : '');
    if (planned && c.width >= 120) {
      const done = Math.min(1, elapsed/planned), filled = Math.round(20*done);
      text += ' ' + '━'.repeat(filled) + '─'.repeat(20-filled) + ' ' + Math.floor(100*done) + '%';
    }
    parts.push({text, rank:2});
  }
  const failedSteps = state.run?.failures?.length, rules = state.run?.criteria;
  const found = [
    ...(failedSteps ? [`${num(failedSteps)} failed step${failedSteps === 1 ? '' : 's'}`] : []),
    ...(rules?.length ? [`${rules.filter(rule => rule.status === 'failed').length} of ${rules.length} criteria failed`] : []),
  ];
  if (found.length) parts.push({text:found.join(' · '), rank:4});
  if (users !== null) parts.push({text:'VUs ' + num(users) + (state.meta?.users ? '/' + num(state.meta.users) : ''), rank:1});
  if (c.width >= 120 && state.meta?.target) parts.push({text:'target ' + state.meta.target, rank:0});
  // The window names what the numbers mean, so it goes last.
  if (wide || windowLabel !== 'Whole run' || ended(state.status)) parts.push({text:wide ? 'window: '+windowLabel : windowLabel, rank:3});
  const text = () => parts.map(part => part.text).join('   ');
  while (parts.length && x + 2 + width(text()) > c.width) parts.splice(parts.indexOf(parts.reduce((low, part) => part.rank < low.rank ? part : low)), 1);
  if (parts.length) c.right(c.width, 0, text());
}

export function renderScreen(state: TerminalState, index: ReturnType<ResultAggregator['scopeIndex']>, columns: number, rows: number, look: Look = plainLook): Screen {
  columns = Math.max(20, Math.floor(columns)); rows = Math.max(5, Math.floor(rows));
  const aggregate = state.aggregator;
  const tier = state.tier ?? 'transaction';
  const window = state.window ?? 'run';
  const {scenarios, latestMs:latest, observedSeconds} = index;
  const scenarioIds = [...scenarios.keys()].sort();
  const selected = scenarioIds.includes(state.selectedId ?? '') ? state.selectedId! : scenarioIds[0];
  const scope = windowScope(window, latest);
  const population: ResultFilter = {sampleKind:tier, outcome:state.filter};
  const scoped = {...population, ...scope.bounds};
  const first = selected ? scenarios.get(selected) : undefined;
  const name = (id: string) => field(scenarios.get(id)?.scenarioRef ?? id);
  const canvas = new Canvas(columns, rows, look);
  const byLabel = state.selectedLabel !== undefined;

  // Named rows at this tier, including those with no samples in the selected window or outcome.
  const named = new Map<string,Row>();
  if (byLabel && selected) for (const row of aggregate.groups({sampleKind:tier, scenarioId:selected},
    item => item.label && item.label !== 'COMBINED' ? JSON.stringify(rowOf(item)) : undefined).keys()) {
    const found = JSON.parse(row) as Row;
    named.set(found.id, found);
  }
  const ids = byLabel ? [...named.keys()].sort() : scenarioIds;
  const requested = state.selectedLabel ?? ids[0];
  const row = byLabel ? named.get(requested ?? '') : undefined;
  const focused = byLabel ? row?.id : selected;
  const rowFilter = (item: Row): ResultFilter => ({...scoped, scenarioId:selected, label:item.label, stepLabel:item.stepLabel});
  const detailScope: ResultFilter = row ? rowFilter(row) : {...scoped, scenarioId:selected};
  const scenario = selected ? aggregate.snapshot({...scoped, scenarioId:selected}) : undefined;
  const detail = byLabel ? (row ? aggregate.snapshot(detailScope) : undefined) : scenario;
  function exchanges() {
    const items = (state.evidence ?? []).filter(item => !row || (item.sample_label === row.label &&
      (row.stepLabel === undefined || (item.step_label ?? '') === row.stepLabel)));
    return selectScopedEvidence(aggregate, items, tier, state.filter, selected);
  }
  function exchangeLines(): {lines: string[]; position?: string} {
    if (!exchangeScope(window, state.filter)) return {lines:['Exchanges require whole-run failures.']};
    if (first?.multipleExecutors) return {lines:['Exchange identity is unavailable for this selection.']};
    if (!state.evidenceEnabled) return {lines:[state.evidenceNotice ?? 'Exchange capture is off.']};
    if (state.evidenceError) return {lines:[`Exchange unavailable: ${field(state.evidenceError)}`]};
    const evidence = exchanges();
    if (!evidence.length) return {lines:[detail?.selectionUnavailable ? 'Exchange identity is unavailable for this selection.' : 'No captured exchange for this selection.']};
    const position = (state.evidenceIndex ?? 0) % evidence.length;
    const item = evidence[position];
    const lines = [`${item.evidence_match === 'error_group' ? 'Matching error group' : 'Related sample'} · ${item.role}: ${field(item.request.method)} ${redactEvidenceText(safe(item.request.url ?? 'URL unavailable'))}`,
      `Response status: ${item.response.status ?? 'unavailable'}`];
    for (const [label, side] of [['Request', item.request], ['Response', item.response]] as const) {
      lines.push(`${label} body: ${bodyAvailability(side)}${side.body_truncated ? ' · truncated' : ''}${side.body_encoding === 'base64' ? ' · base64' : ''}`);
      if (side.body_text) lines.push(...side.body_text.split('\n'));
    }
    return {lines, position:`${position+1} of ${evidence.length}`};
  }

  const users = userSeries(state, timeline(state, observedSeconds, {sampleKind:tier}, 400));
  // A runner reading can arrive after the last sample's second, so the chart buckets miss it.
  const activeNow = state.users?.at(-1)?.active ?? latestValue(users);
  header(canvas, state, latest, index.firstMs, activeNow, scope.label);
  const sheet = Boolean(state.detail || state.explain);
  const keys = footer(state, columns, sheet ? 'sheet' : byLabel ? 'drill' : 'overview');
  const verdict = state.status === 'saved' && state.runVerdict ? verdictLines(state.runVerdict) : [];
  const notices = [
    ...verdict,
    ...(state.runNote ? [state.runNote] : []),
    ...(state.outcome?.notice ? [state.outcome.notice] : []),
    ...(state.stoppedUsers ? [`${num(state.stoppedUsers)} virtual user${state.stoppedUsers === 1 ? '' : 's'} stopped after a failed step and ${state.stoppedUsers === 1 ? 'is' : 'are'} not replaced.`] : []),
  ];
  // Say why a selection has nothing to show, apart from the empty charts.
  const selection = scenario && aggregate.snapshot(scoped);
  if (selection) {
    if (selection.selectionUnavailable) notices.push('Outcome breakdown is unavailable for this selection.');
    else if (!selection.count) notices.push(state.filter === 'failed_assertion' ? `No assertion-classified ${tierNames[tier].toLowerCase()}.` : `No ${tierNames[tier].toLowerCase()} ${state.status === 'running' ? 'yet' : 'match this scope'}.`);
    else if (!selection.timingAvailable) notices.push('Timing breakdown is unavailable for this selection.');
  }
  // Very short terminals keep the selection and one row of keys.
  const keyHeight = Math.min(keys.length, Math.max(1, Math.floor(rows/8)));
  const shownKeys = keyHeight === keys.length ? keys : [keys.flat().filter(([key]) => ['↑↓','Esc','?','q'].includes(key))];
  keyBar(canvas, rows - shownKeys.length, shownKeys);
  let bottom = rows - shownKeys.length;
  for (const notice of notices.slice(0, Math.max(verdict.length, Math.floor(rows/8))).reverse()) {
    for (const line of [...wrap(safe(notice), columns)].slice(0, 2).reverse()) canvas.put(0, --bottom, line, 'b ' + (state.outcome?.failed || state.stoppedUsers ? 'rd' : 'ye'));
  }
  const scopeName = `${tierNames[tier]}: ${state.filter === 'all' ? 'All '+tierNames[tier].toLowerCase() : names[state.filter]}`;
  const samples = !selection ? '0 samples' : selection.selectionUnavailable ? 'samples unavailable' : `${selection.count} sample${selection.count === 1 ? '' : 's'}`;
  const result = (scroll: number): Screen => ({canvas, scroll, ids, focused});

  if (!scenarioIds.length) {
    const height = Math.max(3, Math.min(5, bottom - 1));
    canvas.box(0, 1, columns, height, 'Waiting for samples');
    canvas.put(2, 2, ended(state.status) ? 'No samples were measured.' : 'Waiting for samples.', 'dim');
    if (state.panelText) state.panelText.split('\n').slice(0, Math.max(0, bottom-1-height)).forEach((line, i) => canvas.put(0, 1+height+i, fit(line, columns)));
    return result(0);
  }

  if (sheet) {
    const title = `${state.explain ? 'Explain' : 'Selected scenario'} / ${field(first?.scenarioRef ?? selected ?? 'none')}`;
    const lines: (string | ResultSummary['errors'][number])[] = [title];
    if (byLabel) lines.push(row ? 'Label: '+field(row.id) : ids.length ? 'Selected label unavailable.' : 'No named labels for this tier.');
    if (state.explain && detail && selected && first) {
      const explanation = explainResultScope(filter => aggregate.snapshot(filter), detailScope, detail);
      const some = (n: number | null) => n === null ? 'samples unavailable' : `${n} sample${n === 1 ? '' : 's'}`;
      const {all, passed, knownFailures, unknownVerdicts, p95DifferenceMs:delta} = explanation;
      lines.push(`Selected: ${some(explanation.selected.count)} · p95 ${ms(explanation.selected.p95Ms)}`,
        `All: ${some(all.count)} · p95 ${ms(all.p95Ms)}`,
        `Passed: ${some(passed.count)} · p95 ${ms(passed.p95Ms)}`);
      lines.push(delta === null ? 'P95 comparison unavailable.' : delta === 0 ? 'Both cohorts have the same p95.' :
        `All-sample p95 is ${Math.abs(delta)} ms ${delta > 0 ? 'higher' : 'lower'}.`);
      lines.push(knownFailures === null ? 'Failure count unavailable.' : `${knownFailures} known failure${knownFailures === 1 ? '' : 's'}` +
        (unknownVerdicts ? ` · ${unknownVerdicts} unknown verdict${unknownVerdicts === 1 ? '' : 's'}` : ''));
      if (knownFailures && explanation.failures) {
        const categories = explanation.failures;
        lines.push([`${categories.assertion} assertion`, `${categories.errorCode} error-code`,
          ...(categories.unclassified ? [`${categories.unclassified} unclassified`] : [])].join(' · '));
      }
      if (!exchangeScope(window, state.filter)) lines.push('Exchange roles outside this scope.');
      else if (!state.evidenceEnabled) lines.push(state.evidenceNotice ?? 'Exchange capture is off.');
      else if (first.multipleExecutors || detail.selectionUnavailable || state.evidenceError) lines.push('Exchange attribution unavailable.');
      else {
        const roles = exchanges();
        if (!roles.length) lines.push('No attributed exchange roles.');
        else {
          const matched = roles.filter(item => item.evidence_match === 'error_group').length;
          lines.push(`Error-group roles: ${matched} · Related roles: ${roles.length-matched}`);
        }
      }
    } else if (detail && first) {
      const denominator = !byLabel || !scenario || detail.selectionUnavailable ? '' :
        scenario.selectionUnavailable ? ' (scenario total unavailable)' : ' of '+scenario.count+' in scenario';
      const percentiles = (label: string, summary: ResultSummary | undefined) => {
        const known = summary && !summary.selectionUnavailable;
        return `${label} p95 ${ms(known ? summary.p95Ms : null)} · p99 ${ms(known ? summary.p99Ms : null)}`;
      };
      const population: ResultFilter = {sampleKind:tier, outcome:state.filter};
      lines.push(percentiles('All-run', aggregate.snapshot(population)),
        percentiles('Latest second', latest === undefined ? undefined : aggregate.snapshot({...population, fromMs:latest, toMs:latest+1000})));
      if (window !== 'run' && window !== 'latest') lines.push(percentiles('Window', aggregate.snapshot({...population, ...scope.bounds})));
      lines.push(`Executor: ${first.multipleExecutors ? 'Multiple' : field(first.executor)}`, `${tierNames[tier]}: ${detail.selectionUnavailable ? 'unavailable' : detail.count}${denominator}`,
        `Window p95 ${ms(detail.selectionUnavailable ? null : detail.p95Ms)} · p99 ${ms(detail.selectionUnavailable ? null : detail.p99Ms)}`);
      if (!detail.selectionUnavailable) lines.push(`Known failures: ${detail.knownFailures}`, ...detail.errors);
      lines.push(...exchangeLines().lines);
    }
    const panel = state.panelText?.split('\n').slice(0, Math.floor((bottom-2)/3)) ?? [];
    const room = Math.max(1, bottom - 2 - (panel.length ? panel.length+1 : 0));
    canvas.put(0, 1, `── ${state.explain ? 'Explain' : 'Detail'} · ${scopeName} · ${samples} ` + '─'.repeat(columns), 'bd');
    const offset = Math.max(0, state.detailScroll ?? 0);
    const view: string[] = [];
    // Only measure through the requested page.
    page: for (const item of lines) {
      const text = typeof item === 'string' ? item : withErrorLink(`Error ${field(item.code)}: ${field(item.message)} (${item.count})`);
      for (const part of wrap(safe(text), columns)) {
        view.push(part);
        if (view.length >= offset + room) break page;
      }
    }
    // The first row stays pinned so the selection is always named.
    const scroll = Math.min(offset, Math.max(0, view.length - Math.max(2, room)));
    view.splice(1, scroll);
    view.slice(0, room).forEach((line, i) => canvas.put(0, 2+i, line, i === 0 ? 'b cy' : /^Response status: [45]|^Error /.test(line) ? 'rd' : ''));
    panel.forEach((line, i) => canvas.put(0, bottom - panel.length + i, fit(line, columns)));
    return result(scroll);
  }

  const wide = columns >= 100;
  const half = Math.floor(columns/2);
  if (byLabel) {
    const top = 2;
    const crumb = `scenarios › ${name(selected!)} › ${row ? field(row.id) : ids.length ? 'Selected label unavailable.' : 'No named labels for this tier.'}`;
    canvas.put(0, 1, fit(crumb, columns), 'b');
    const right = `tier: ${tier} · outcome: ${state.filter === 'all' ? 'all' : names[state.filter]}`;
    if (width(crumb) + width(right) + 2 <= columns) canvas.right(columns, 1, right, 'dim');
    const room = bottom - top;
    const listRows = Math.max(1, Math.min(ids.length || 1, Math.max(1, Math.floor(room/4))));
    const tableHeight = Math.min(room, listRows + 3);
    const rowStats = aggregate.groups({...scoped, scenarioId:selected}, item => rowOf(item).id);
    const selectedIndex = focused === undefined ? 0 : ids.indexOf(focused);
    const from = Math.min(Math.max(0, ids.length - listRows), Math.max(0, selectedIndex - Math.floor(listRows/2)));
    const total = [...rowStats.values()].reduce((sum, item) => sum + (item.sumRtMs ?? 0), 0);
    const columnsList = fitColumns<Column & {value: (id: string, stats: ResultSummary|undefined) => [string,string]|string}>([
      {head:'  '+tier, width:Math.min(28, Math.max(14, Math.floor(columns/5))), left:true, priority:0, value:id => (id === focused ? (look.unicode ? '▶ ' : '> ') : '  ') + field(id)},
      {head:'count', width:8, priority:1, value:(_, s) => count(s)},
      {head:'p50', width:7, priority:3, value:(_, s) => cell(percentileOf(s, .5))},
      {head:'p90', width:7, priority:4, value:(_, s) => cell(percentileOf(s, .9))},
      {head:'p95', width:7, priority:1, value:(_, s) => cell(s && !s.selectionUnavailable ? s.p95Ms : null)},
      {head:'p99', width:7, priority:4, value:(_, s) => cell(s && !s.selectionUnavailable ? s.p99Ms : null)},
      {head:'failed', width:7, priority:5, value:(_, s) => s ? failures(s).known : '0'},
      {head:'fail %', width:8, priority:2, value:(_, s) => s ? [failures(s).text, failures(s).rate > .01 ? 'rd' : ''] : '0%'},
      {head:'share of time', width:Math.max(14, Math.min(30, columns - 92)), left:true, priority:6, value:(_, s) => {
        const share = total && s?.sumRtMs ? s.sumRtMs/total : 0;
        return [hbar(share, 1, 10, look) + ' ' + Math.round(share*100) + '%', 'cy'];
      }},
    ], columns - 4);
    canvas.box(0, top, columns, tableHeight, `${tierNames[tier]} of ${name(selected!)}`, `${scopeName} · ${samples}`);
    tableRow(canvas, 2, top+1, columnsList, column => [column.head, 'dim']);
    ids.slice(from, from + tableHeight - 3).forEach((id, i) => tableRow(canvas, 2, top+2+i, columnsList, column => {
      const value = column.value(id, rowStats.get(id));
      const [text, style] = typeof value === 'string' ? [value, ''] : value;
      return [text, id === focused ? 'sel ' + style : style];
    }));
    let y = top + tableHeight;
    if (!row || !detail) return result(0);
    let left = bottom - y;
    const line = timeline(state, observedSeconds, {sampleKind:tier, outcome:state.filter, scenarioId:selected, label:row.label, stepLabel:row.stepLabel}, plotColumns(wide ? Math.floor(columns*.55) : columns));
    const errorLines = detail.errors.length ? detail.errors.map(e => withErrorLink(`${field(e.code)}  ${field(e.message)}  ${num(e.count)} of ${count(detail)}`)) : ['No failed samples.'];
    const chartHeight = left >= 22 ? 10 : left >= 12 ? Math.min(9, left - 4) : 0;
    const drawDistribution = (x: number, at: number, w: number, h: number) => {
      canvas.box(x, at, w, h, 'Distribution · ms', detail.selectionUnavailable ? '' : num(detail.count)+' samples');
      const found = distribution(detail, h-2);
      if (!found.length) { canvas.put(x+2, at+1, 'Timing unavailable.', 'dim'); return; }
      const most = Math.max(...found.map(item => item.n)), label = Math.max(...found.map(item => width(item.label)));
      const barWidth = Math.max(4, w - label - 14);
      found.forEach((item, i) => {
        canvas.right(x+2+label, at+1+i, item.label, 'dim');
        canvas.put(x+3+label, at+1+i, hbar(item.n, most, barWidth, look), item.low >= (detail.p99Ms ?? Infinity) ? 'rd' : item.low >= (detail.p95Ms ?? Infinity) ? 'ye' : 'gr');
        canvas.right(x+w-2, at+1+i, num(item.n));
      });
    };
    if (chartHeight >= 5) {
      const chartWidth = wide ? Math.floor(columns*.55) : columns;
      chart(canvas, 0, y, chartWidth, chartHeight, {title:'Latency · ms', span:line?.span, from:line?.from,
        note:`p50 ${cell(percentileOf(detail, .5))} p90 ${cell(percentileOf(detail, .9))} p95 ${cell(detail.p95Ms)} p99 ${cell(detail.p99Ms)}`,
        layers:[{values:quantile(line, .99), style:'mg', mark:latencyMark.p99}, {values:quantile(line, .95), style:'ye', mark:latencyMark.p95}, {values:quantile(line, .5), style:'gr', mark:latencyMark.p50}]});
      if (wide) drawDistribution(chartWidth, y, columns-chartWidth, chartHeight);
      y += chartHeight; left -= chartHeight;
      if (!wide && left >= 6) { const h = Math.min(8, left-3); drawDistribution(0, y, columns, h); y += h; left -= h; }
    }
    if (left < 3) return result(0);
    const exchange = exchangeLines();
    if (wide) {
      const errorWidth = Math.floor(columns*.4);
      canvas.box(0, y, errorWidth, left, 'Errors at this step', detail.selectionUnavailable ? '' : num(detail.knownFailures)+' failed', detail.knownFailures ? 'rd' : 'bd');
      errorLines.flatMap(text => [...wrap(text, errorWidth-4)]).slice(0, left-2).forEach((text, i) => canvas.put(2, y+1+i, text, detail.errors.length ? 'rd' : 'gr'));
      const timelineRows = left - 3 - Math.min(errorLines.length, left-3);
      if (detail.knownFailures && timelineRows >= 2) stackedColumns(canvas, 2, y+left-1-timelineRows, errorWidth-4, timelineRows,
        [{values:rate(line, s => s.knownFailures), style:'rd'}]);
      canvas.box(errorWidth, y, columns-errorWidth, left, 'Captured exchange', exchange.position ? exchange.position+' · r next' : '');
      exchange.lines.flatMap(text => [...wrap(safe(text), columns-errorWidth-4)]).slice(0, left-2)
        .forEach((text, i) => canvas.put(errorWidth+2, y+1+i, text, /^Response status: [45]/.test(text) ? 'b rd' : ''));
    } else {
      canvas.box(0, y, columns, left, 'Errors and exchange', 'Enter full screen', detail.knownFailures ? 'rd' : 'bd');
      [...errorLines, ...exchange.lines].flatMap(text => [...wrap(safe(text), columns-4)]).slice(0, left-2)
        .forEach((text, i) => canvas.put(2, y+1+i, text));
    }
    return result(0);
  }

  // Overview.
  const whole = aggregate.snapshot(scoped);
  const scenarioStats = aggregate.groups(scoped, item => item.scenarioId);
  let y = 1, left = bottom - 1;
  const tableRows = scenarioIds.length + (!wide && scenarioIds.length > 1 ? 1 : 0);
  const chartHeight = columns >= 60 ? (left >= 30 ? 11 : left >= 24 ? 8 : left >= 16 ? 7 : 0) : left >= 14 ? 6 : 0;
  const bandHeight = chartHeight && left - chartHeight >= (wide ? 17 : 11) ? (wide ? (left >= 30 ? 7 : 6) : 4) : 0;
  const line = chartHeight ? timeline(state, observedSeconds, population, plotColumns(columns >= 60 ? half : columns)) : undefined;
  const failedRate = line ? [{values:rate(line, s => s.outcomes.failed_error_code + (s.knownFailures - s.outcomes.failed_error_code - s.outcomes.failed_assertion)), style:'rd', mark:'E'},
    {values:rate(line, s => s.outcomes.failed_assertion), style:'ye', mark:'A'}] : [];
  const lastSeconds = latest === undefined ? undefined : aggregate.snapshot({...population, fromMs:Math.max(0, latest-9000), toMs:latest+1000});
  const trouble = lastSeconds && failures(lastSeconds).rate > .03 ? 'rd' : 'bd';
  if (chartHeight) {
    const throughput = rate(line, s => s.count);
    const unit = unitNames[tier]+'/s';
    const legend = [['p50', .5], ['p90', .9], ['p95', .95], ['p99', .99]] as const;
    const now = line?.points.findLast(point => point?.summary)?.summary;
    // Without colour or braille the plot marks tell the lines apart, so the legend names them.
    const latencyNote = legend.map(([label, q]) => `${label}${look.unicode ? '' : latencyMark[label]} ${cell(percentileOf(now, q))}`).join(' ');
    const latency = [{values:quantile(line, .99), style:'mg', mark:latencyMark.p99}, {values:quantile(line, .95), style:'ye', mark:latencyMark.p95},
      {values:quantile(line, .9), style:'cy', mark:latencyMark.p90}, {values:quantile(line, .5), style:'gr', mark:latencyMark.p50}];
    const span = chartHeight >= 8 ? line?.span : undefined;
    const throughputNote = `now ${cell(latestValue(throughput))} peak ${num(peak(throughput))}`;
    if (columns >= 60) {
      chart(canvas, 0, y, half, chartHeight, {title:`Throughput · ${unit}`, note:throughputNote, span, from:line?.from, layers:[{values:throughput, style:'cy', fill:true}]});
      chart(canvas, half, y, columns-half, chartHeight, {title:'Latency · ms', note:columns-half >= 56 ? latencyNote : `p50${look.unicode ? '' : latencyMark.p50} ${cell(percentileOf(now, .5))} p95${look.unicode ? '' : latencyMark.p95} ${cell(percentileOf(now, .95))}`, span, from:line?.from,
        layers:columns-half >= 56 ? latency : [latency[1], latency[3]], style:trouble});
    } else chart(canvas, 0, y, columns, chartHeight, {title:unit, note:throughputNote, layers:[{values:throughput, style:'cy', fill:true}]});
    y += chartHeight; left -= chartHeight;
  }
  if (bandHeight) {
    const failedNote = `last 10 s ${lastSeconds ? failures(lastSeconds).text : '0%'}`;
    const failedPanel = (x: number, w: number) => {
      canvas.box(x, y, w, bandHeight, 'Failed / second', failedNote, trouble);
      const legend = bandHeight >= 6 ? 1 : 0;
      const top = scaleOf(failedRate);
      canvas.right(x+7, y+1, num(top), 'dim');
      stackedColumns(canvas, x+9, y+1, w-11, bandHeight-2-legend, failedRate, top);
      if (legend) canvas.segments(x+9, y+bandHeight-2, [look.unicode ? '█ error code' : 'E error code', 'rd'], '  ', [look.unicode ? '█ assertion' : 'A assertion', 'ye']);
    };
    if (wide) {
      const userWidth = Math.floor(columns*.3), totalWidth = columns >= 120 ? 36 : 32;
      const measured = activeNow;
      if (measured === null) {
        canvas.box(0, y, userWidth, bandHeight, 'Virtual users', 'not measured');
        canvas.put(2, y+2, 'The runner reports none.', 'dim');
      } else chart(canvas, 0, y, userWidth, bandHeight, {title:'Virtual users', note:`${num(measured)} active`, top:state.meta?.users ? Math.max(state.meta.users, peak(users)) : undefined,
        layers:[{values:users, style:'bl', fill:true}]});
      failedPanel(userWidth, columns-userWidth-totalWidth);
      const x = columns-totalWidth;
      canvas.box(x, y, totalWidth, bandHeight, window === 'run' ? 'Whole run' : 'Window');
      const shown = whole.selectionUnavailable ? undefined : whole;
      const failed = failures(whole);
      const leftColumn: [string,string,string][] = [[unitNames[tier], count(whole), 'b'], ['passed', shown ? num(shown.outcomes.passed) : '-', 'b gr'],
        ['failed', failed.known, shown?.knownFailures ? 'b rd' : 'b'], ['fail %', failed.text, failed.rate > .01 ? 'b rd' : 'b'],
        ['avg', shown?.avgRtSeconds != null ? ms(Math.round(shown.avgRtSeconds*1000)) : 'unavailable', 'b']];
      const rightColumn: [string,string,string][] = ([['p50', percentileOf(shown, .5)], ['p90', percentileOf(shown, .9)], ['p95', shown?.p95Ms ?? null],
        ['p99', shown?.p99Ms ?? null], ['max', shown?.maxRtMs ?? null]] as const).map(([label, value]) => [label, ms(value), 'b']);
      const inner = totalWidth - 4, leftWidth = Math.floor(inner/2);
      leftColumn.slice(0, bandHeight-2).forEach(([label, value, style], i) => { canvas.put(x+2, y+1+i, label, 'dim'); canvas.right(x+1+leftWidth, y+1+i, value, style); });
      rightColumn.slice(0, bandHeight-2).forEach(([label, value, style], i) => { canvas.put(x+3+leftWidth, y+1+i, label, 'dim'); canvas.right(x+totalWidth-2, y+1+i, value, style); });
    } else failedPanel(0, columns);
    y += bandHeight; left -= bandHeight;
  }

  // Scenario table. The selected row always stays on screen.
  const errorsMinimum = left >= 10 ? 4 : 0;
  const tableHeight = Math.max(Math.min(left, 4), Math.min(tableRows+3, left - errorsMinimum));
  const visible = Math.max(1, tableHeight - 3);
  const selectedIndex = Math.max(0, ids.indexOf(focused ?? ''));
  const start = Math.min(Math.max(0, scenarioIds.length - visible), Math.max(0, selectedIndex - Math.floor(visible/2)));
  const scenarioLine = line ?? timeline(state, observedSeconds, population, 40);
  const sparkWidth = columns >= 140 ? 20 : 14;
  const perScenario = scenarioLine ? aggregate.groups({...population, fromMs:scenarioLine.start}, item =>
    item.scenarioId + '\0' + Math.min(sparkWidth-1, Math.floor((item.timestampMs-scenarioLine.start)/1000*sparkWidth/scenarioLine.span))) : new Map<string,ResultSummary>();
  const current = latest === undefined ? new Map<string,ResultSummary>() : aggregate.groups({...population, fromMs:latest, toMs:latest+1000}, item => item.scenarioId);
  const vus = (id: string) => { const item = current.get(id); return item ? aggregate.reportConcurrency(item, '', latest) : null; };
  const sparkOf = (id: string, value: (s: ResultSummary|undefined) => number|null) => spark(Array.from({length:sparkWidth}, (_, i) => {
    const elapsed = (latest!-scenarioLine!.start)/1000+1;
    return i*scenarioLine!.span/sparkWidth >= elapsed ? null : value(perScenario.get(id+'\0'+i));
  }), sparkWidth, look);
  type ScenarioColumn = Column & {value: (id: string, stats: ResultSummary|undefined) => [string,string]|string};
  const totalRow = tableRows > scenarioIds.length;
  const columnsList = fitColumns<ScenarioColumn>([
    {head:'  scenario', width:Math.max(12, Math.min(Math.floor(columns*.3), 2+Math.max(...scenarioIds.map(id => width(name(id)))))), left:true, priority:0,
      value:id => id === '' ? '  all' : (id === focused ? (look.unicode ? '▶ ' : '> ') : '  ') + name(id)},
    ...(columns >= 140 ? [{head:'executor', width:10, left:true, priority:7, value:(id: string) => scenarios.get(id)?.multipleExecutors ? 'Multiple' : field(scenarios.get(id)?.executor ?? '')}] : []),
    ...([...current.keys()].some(id => vus(id) !== null) ? [{head:'VUs', width:4, priority:6, value:(id: string) => cell(vus(id))}] : []),
    {head:'count', width:8, priority:1, value:(_, s) => count(s)},
    {head:'avg', width:6, priority:5, value:(_, s) => cell(s && !s.selectionUnavailable && s.avgRtSeconds !== null ? Math.round(s.avgRtSeconds*1000) : null)},
    {head:'p50', width:6, priority:3, value:(_, s) => cell(percentileOf(s, .5))},
    {head:'p90', width:6, priority:4, value:(_, s) => cell(percentileOf(s, .9))},
    {head:'p95', width:6, priority:1, value:(_, s) => cell(s && !s.selectionUnavailable ? s.p95Ms : null)},
    {head:'p99', width:6, priority:3, value:(_, s) => cell(s && !s.selectionUnavailable ? s.p99Ms : null)},
    {head:'failed', width:7, priority:4, value:(_, s) => s ? failures(s).known : '0'},
    {head:'fail %', width:8, priority:2, value:(_, s) => s ? [failures(s).text, failures(s).rate > .01 ? 'rd' : ''] : '0%'},
    ...(scenarioLine && columns >= 100 ? [
      {head:'tx/s over run', width:sparkWidth, left:true, priority:8, value:(id: string) => id === '' ? '' : [sparkOf(id, s => s?.count ?? 0), 'cy'] as [string,string]},
      {head:'p95 over run', width:sparkWidth, left:true, priority:8, value:(id: string) => id === '' ? '' : [sparkOf(id, s => s?.p95Ms ?? null), 'ye'] as [string,string]}] : []),
  ], columns - 4);
  canvas.box(0, y, columns, tableHeight, 'Scenarios', `${scopeName} · ${samples}`);
  if (tableHeight >= 3) {
    tableRow(canvas, 2, y+1, columnsList, column => [column.head, 'dim']);
    const shown = scenarioIds.slice(start, start + visible);
    if (totalRow && shown.length < visible) shown.push('');
    shown.forEach((id, i) => tableRow(canvas, 2, y+2+i, columnsList, column => {
      const value = column.value(id, id === '' ? whole : scenarioStats.get(id));
      const [text, style] = typeof value === 'string' ? [value, ''] : value;
      return [text, id === focused ? 'sel ' + style : id === '' ? 'b ' + style : style];
    }));
  }
  y += tableHeight; left -= tableHeight;
  if (left < 3) return result(0);
  if (state.panelText) {
    const [title, ...body] = state.panelText.split('\n');
    canvas.box(0, y, columns, left, title);
    body.flatMap(text => [...wrap(safe(text), columns-4)]).slice(0, left-2).forEach((text, i) => canvas.put(2, y+1+i, text));
    return result(0);
  }
  // Steps name the failing place better than the whole transaction does.
  const stepErrors = tier === 'transaction' ? aggregate.failureGroups({...scoped, sampleKind:'step'}) : [];
  const groups = stepErrors.length ? stepErrors : aggregate.failureGroups(scoped);
  const total = groups.reduce((sum, group) => sum + group.count, 0);
  const steps = state.run?.failures ?? [];
  const summary = groups.length ? `${groups.length} group${groups.length === 1 ? '' : 's'} · ${num(total)} failed ${stepErrors.length ? 'steps' : unitNames[tier]}` : 'none';
  canvas.box(0, y, columns, left, 'Errors', steps.length ? `${num(steps.length)} failed step${steps.length === 1 ? '' : 's'} · [ ] scroll` : summary, groups.length || steps.length ? trouble : 'bd');
  if (!groups.length && !steps.length) { canvas.put(2, y+1, whole.knownFailures ? 'Failures were recorded without error details.' : 'No failed samples.', whole.knownFailures ? 'ye' : 'gr'); return result(0); }
  const messageWidth = Math.max(12, columns - (wide ? 76 : 50));
  const errorColumns = fitColumns<Column & {value: (group: typeof groups[number]) => [string,string]|string}>([
    {head:'code', width:wide ? 13 : 10, left:true, priority:0, value:group => [field(group.code), 'rd']},
    {head:'scenario / step', width:wide ? 28 : 22, left:true, priority:1, value:group => {
      const ref = field(group.scenarioRef ?? group.scenarioId);
      return group.row === group.scenarioRef ? ref : ref+' / '+field(group.row);
    }},
    {head:'message', width:messageWidth, left:true, priority:0, value:group => field(group.message)},
    {head:'count', width:7, priority:0, value:group => num(group.count)},
    {head:'share', width:6, priority:3, value:group => percent(group.count, total)},
    {head:'last seen', width:9, priority:4, value:group => index.firstMs === undefined ? '-' : clock((group.lastMs-index.firstMs)/1000)},
  ], columns - 4);
  const header2 = left >= 5 ? 1 : 0;
  // Failed steps come first: they name the place in the file. The error groups follow.
  const stepColumns = fitColumns<Column & {value: (step: typeof steps[number]) => [string,string]|string}>([
    {head:'step', width:wide ? 28 : 18, left:true, priority:0, value:step => [field(step.step), 'rd']},
    {head:'file:line', width:wide ? 24 : 16, left:true, priority:0, value:step => field(step.file)+(step.line === undefined ? '' : ':'+step.line)},
    {head:'reason', width:Math.max(12, columns - (wide ? 66 : 48)), left:true, priority:0,
      value:step => field((step.subject === undefined ? '' : step.subject+'  ')+step.reason)},
    {head:'count', width:7, priority:0, value:step => num(step.count)},
  ], columns - 4);
  const heading = (columnsOf: readonly Column[], at: number) => tableRow(canvas, 2, at, columnsOf, column => [column.head, 'dim']);
  const rowsOf = [
    ...steps.map(step => (at: number) => tableRow(canvas, 2, at, stepColumns, column => column.value(step))),
    ...(steps.length && groups.length ? [(at: number) => heading(errorColumns, at)] : []),
    ...groups.map(group => (at: number) => tableRow(canvas, 2, at, errorColumns, column => column.value(group))),
  ];
  if (header2) heading(steps.length ? stepColumns : errorColumns, y+1);
  const room = left - 2 - header2;
  const more = rowsOf.length > room ? 1 : 0;
  // Without a summary there is nothing to scroll, as before.
  const offset = steps.length ? Math.min(Math.max(0, state.detailScroll ?? 0), Math.max(0, rowsOf.length - Math.max(1, room-more))) : 0;
  const onScreen = rowsOf.slice(offset, offset + room-more);
  onScreen.forEach((draw, i) => draw(y+1+header2+i));
  if (more) {
    const below = rowsOf.length - offset - onScreen.length;
    canvas.put(2, y+left-2, steps.length ? (below ? `+ ${below} more rows · ` : '') + '[ ] scroll' : `+ ${below} more groups`, 'dim');
  }
  return result(offset);
}
const scaleOf = (layers: readonly {values: readonly (number|null)[]}[]) =>
  Math.max(1, Math.ceil(peak(layers.length ? layers[0].values.map((v, i) => v === null ? null : layers.reduce((sum, layer) => sum + (layer.values[i] ?? 0), 0)) : [])));
