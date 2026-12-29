// What a run prints when there is no dashboard: rows while it runs, then a sectioned summary.
import {withErrorLink} from '../error-docs.js';
import {measuredTier, percentileOf, type ResultAggregator, type ResultSummary, type SampleOutcome} from '../results.js';
import {Canvas, clock, fitColumns, hbar, num, percent, safe, spark, tableRow, width, pad, wrapWords, type Column, type Look} from './chart.js';
import {distribution} from './views.js';
import {miniperf} from '../command.js';

type Population = SampleOutcome | 'all';
export interface ReportOutcome {label?: string; notice?: string; failed?: boolean}
export interface ReportOptions {
  look: Look; columns: number; filter?: Population; title?: string; users?: () => number | undefined;
  meta?: {users?: number; durationMs?: number; target?: string};
}

const ms = (value: number | null | undefined) => value == null ? '-' : String(Math.round(value));
const vus = (users: number) => num(users) + (users === 1 ? ' VU' : ' VUs');
const span = (rows: number, c: {look: Look; columns: number}, draw: (canvas: Canvas) => void) => {
  const canvas = new Canvas(c.columns, rows, c.look);
  draw(canvas);
  return canvas.painted().join('\n') + '\n';
};
const line = (c: ReportOptions, ...parts: ([unknown,string]|string)[]) => span(1, c, canvas => canvas.segments(0, 0, ...parts));
const rule = (c: ReportOptions, title: string) => line(c, ['── ', 'bd'], [title, 'b'], [' ' + '─'.repeat(c.columns), 'bd']);
const paragraph = (c: ReportOptions, text: string, style = '') => wrapWords(safe(text), c.columns).map(part => line(c, [part, style])).join('');

const streamColumns: (Column & {value: (row: Row) => [string,string] | string})[] = [
  {head:'time', width:7, priority:0, value:r => clock(r.atMs/1000)},
  {head:'VUs', width:5, priority:3, value:r => r.users === undefined ? '-' : String(r.users)},
  {head:'tx/s', width:7, priority:1, value:r => num(Math.round(r.rate*10)/10)},
  {head:'tx', width:8, priority:2, value:r => num(r.whole.count)},
  {head:'p50 ms', width:8, priority:5, value:r => ms(percentileOf(r.interval, .5))},
  {head:'p95 ms', width:8, priority:1, value:r => [ms(r.interval.p95Ms), 'ye']},
  {head:'p99 ms', width:8, priority:6, value:r => ms(r.interval.p99Ms)},
  {head:'failed', width:8, priority:2, value:r => [num(r.whole.knownFailures), r.whole.knownFailures ? 'rd' : '']},
  {head:'fail %', width:7, priority:1, value:r => [percent(r.whole.knownFailures, r.whole.count), r.whole.knownFailures ? 'rd' : '']},
  {head:'tx/s', width:12, priority:8, left:true, value:r => [r.rateSpark, 'cy']},
  {head:'p95', width:12, priority:9, left:true, value:r => [r.p95Spark, 'ye']},
];
interface Row {atMs: number; users?: number; rate: number; whole: ResultSummary; interval: ResultSummary; rateSpark: string; p95Spark: string}

/** One row per refresh of measured values. Percentiles and tx/s cover the time since the row before. */
export function runStream(aggregate: ResultAggregator, write: (text: string) => void, options: ReportOptions) {
  const outcome = options.filter ?? 'all';
  const rates: number[] = [], tails: (number|null)[] = [];
  let firstMs: number | undefined, seenMs: number | undefined, headed = false, trouble = false;
  const columns = fitColumns(streamColumns, options.columns);
  function heading() {
    if (headed) return;
    headed = true;
    const meta = options.meta;
    write(paragraph(options, ['miniperf', options.title, meta?.users && vus(meta.users), meta?.durationMs && 'duration '+clock(meta.durationMs/1000),
      meta?.target && 'target '+meta.target].filter(Boolean).join(' · ')));
    write(span(2, options, canvas => {
      tableRow(canvas, 0, 0, columns, column => [column.head, 'b']);
      canvas.put(0, 1, '─'.repeat(options.columns), 'bd');
    }));
  }
  return {
    row() {
      const index = aggregate.sampleIndex('transaction', outcome);
      const latest = aggregate.transactionIndex(outcome).latestMs;
      if (latest === undefined || latest === seenMs || !index.scenarios.size) return false;
      heading();
      firstMs ??= aggregate.snapshot({outcome}).count ? earliest(aggregate) ?? latest : latest;
      // A late first row of a long run starts at the oldest second still kept one by one.
      const fromMs = Math.max(seenMs === undefined ? firstMs : seenMs + 1000, aggregate.scopeIndex('transaction').observedSeconds[0] ?? 0);
      seenMs = latest;
      const interval = aggregate.snapshot({outcome, fromMs:Math.min(fromMs, latest), toMs:latest+1000});
      const seconds = Math.max(1, (latest + 1000 - fromMs) / 1000);
      rates.push(interval.count / seconds);
      tails.push(interval.p95Ms);
      const whole = aggregate.snapshot({outcome});
      const users = options.users?.() ?? aggregate.reportConcurrency(interval, '', latest) ?? undefined;
      const row: Row = {atMs:latest + 1000 - firstMs, users, rate:rates.at(-1)!, whole, interval,
        rateSpark:spark(rates.slice(-12), Math.min(12, rates.length), options.look), p95Spark:spark(tails.slice(-12), Math.min(12, tails.length), options.look)};
      write(span(1, options, canvas => tableRow(canvas, 0, 0, columns, column => column.value(row))));
      // Say once when new failures rise, and once when they settle again.
      const rising = interval.count > 0 && interval.knownFailures / interval.count > .05;
      if (rising !== trouble) {
        trouble = rising;
        const top = rising ? aggregate.failureGroups({outcome, fromMs:Math.min(fromMs, latest)}).sort((a, b) => b.count - a.count)[0] : undefined;
        write(paragraph(options, rising ? `!! new failures rising: ${percent(interval.knownFailures, interval.count)} of the last ${Math.round(seconds)} s` +
          (top ? ` · ${top.code} ${top.scenarioRef ?? top.scenarioId} / ${top.row} · ${top.message}` : '') :
          'ok  new failures are back under 5%', rising ? 'b rd' : 'gr'));
      }
      return true;
    },
  };
}

const earliest = (aggregate: ResultAggregator) => {
  const seconds = aggregate.groups({}, scope => scope.timestampMs);
  return seconds.size ? Math.min(...seconds.keys()) : undefined;
};

/** The closing report: verdict, figures over the run, one table per scenario, latency spread and errors. */
export function runSummary(aggregate: ResultAggregator, options: ReportOptions, end: {outcome?: ReportOutcome; exitCode?: number; directory?: string}): string {
  const filter = options.filter ?? 'all';
  // Some tools report requests only, for example a Locust script without its own transactions.
  const sampleKind = measuredTier(aggregate), rate = sampleKind === 'request' ? 'req/s' : 'tx/s';
  const whole = aggregate.snapshot({outcome:filter, sampleKind});
  const seconds = [...aggregate.groups({outcome:filter, sampleKind}, scope => scope.timestampMs)].sort(([a], [b]) => a - b);
  const {latestMs, observedSeconds} = aggregate.scopeIndex(sampleKind);
  const lasted = seconds.length ? latestMs! - seconds[0]![0] + 1000 : 0;
  // A long live run folds its older seconds into totals; only the kept ones can be charted.
  const kept = seconds.filter(([atMs]) => atMs >= (observedSeconds[0] ?? Infinity));
  const {outcome, exitCode, directory} = end;
  const failed = outcome?.failed || Boolean(exitCode);
  const label = outcome?.label?.startsWith('FAILED') || failed ? 'FAILED' : outcome?.label ?? 'COMPLETED';
  let text = '\n' + rule(options, 'Result');
  text += line(options, [(options.look.unicode ? (failed ? '✗ ' : '✓ ') : '') + label, failed ? 'b rd' : 'b gr'],
    exitCode === undefined ? '' : ['  exit code ' + exitCode, '']);
  if (outcome?.notice) text += paragraph(options, outcome.notice, failed ? 'rd' : '');
  if (!whole.count) return text + paragraph(options, 'No transactions were measured.') + saved(options, directory);
  const users = options.meta?.users;
  text += paragraph(options, [`${num(whole.count)} ${sampleKind}${whole.count === 1 ? '' : 's'} in ${clock(lasted/1000)}`,
    `${num(Math.round(whole.count / (lasted/1000) * 10) / 10)} ${rate} avg`, users ? vus(users) : '',
    `${num(whole.knownFailures)} failed (${percent(whole.knownFailures, whole.count)})`].filter(Boolean).join(' · '));

  // Under 20 samples a percentile or a histogram says nothing.
  const few = whole.count < 20;
  if (kept.length > 1) {
    const first = kept[0]![0], from = first - seconds[0]![0], charted = lasted - from;
    // Missing seconds are gaps, not zeros, except in counts.
    const slots = Math.min(3600, Math.round(charted/1000));
    const at = new Map(kept);
    const step = charted / 1000 / slots;
    const values = (read: (summary: ResultSummary) => number | null, empty: number | null) =>
      Array.from({length:slots}, (_, i) => { const found = at.get(first + Math.round(i*step)*1000); return found ? read(found) : empty; });
    const room = Math.max(10, Math.min(options.columns - 26, 80));
    text += '\n' + rule(options, 'Over the run');
    for (const [name, style, series] of [[rate, 'cy', values(s => s.count, 0)], ['p95 ms', 'ye', values(s => s.p95Ms, null)],
      ['failed/s', 'rd', values(s => s.knownFailures, 0)]] as const) {
      if (few && name.startsWith('p')) continue;
      const top = Math.max(0, ...series.filter((v): v is number => v !== null));
      text += line(options, pad(name, 9), [spark(series, room, options.look, top || 1), style], '  peak ' + num(top));
    }
    text += line(options, ' '.repeat(9), [clock(from/1000) + ' '.repeat(Math.max(1, room - 10)) + clock(lasted/1000), 'dim']);
  }

  const index = aggregate.sampleIndex(sampleKind, filter);
  const rows = [...index.scenarios].sort(([a], [b]) => a.localeCompare(b)).map(([id, scenario]) =>
    ({name:safe(scenario.scenarioRef ?? id), stats:aggregate.snapshot({outcome:filter, sampleKind, scenarioId:id})}));
  const worst = Math.max(1, ...rows.map(row => row.stats.p95Ms ?? 0));
  if (rows.length > 1) rows.push({name:'all', stats:whole});
  type Cell = Column & {value: (row: typeof rows[number]) => [string,string] | string};
  const known = (row: typeof rows[number], value: number | null) => ms(row.stats.selectionUnavailable ? null : value);
  const table: Cell[] = [
    {head:'scenario', width:Math.max(8, Math.min(Math.floor(options.columns*.3), ...[Math.max(...rows.map(row => width(row.name)))])), left:true, priority:0, value:row => row.name},
    {head:'count', width:8, priority:0, value:row => row.stats.selectionUnavailable ? '-' : num(row.stats.count)},
    {head:'avg', width:6, priority:5, value:row => ms(row.stats.avgRtSeconds == null ? null : Math.round(row.stats.avgRtSeconds*1000))},
    {head:'p50', width:6, priority:3, value:row => known(row, percentileOf(row.stats, .5))},
    {head:'p90', width:6, priority:4, value:row => known(row, percentileOf(row.stats, .9))},
    {head:'p95', width:6, priority:1, value:row => known(row, row.stats.p95Ms)},
    {head:'p99', width:6, priority:2, value:row => known(row, row.stats.p99Ms)},
    {head:'max', width:6, priority:6, value:row => known(row, row.stats.maxRtMs)},
    {head:'failed', width:7, priority:2, value:row => [num(row.stats.knownFailures), row.stats.knownFailures ? 'rd' : '']},
    {head:'fail %', width:7, priority:1, value:row => [percent(row.stats.knownFailures, row.stats.count), row.stats.knownFailures ? 'rd' : '']},
    {head:'p95', width:14, priority:7, left:true, value:row => row.name === 'all' ? '' : [hbar(row.stats.p95Ms ?? 0, worst, 14, options.look), 'ye']},
  ];
  const chosen = fitColumns(few ? table.filter(column => !column.head.startsWith('p')) : table, options.columns);
  text += '\n' + rule(options, sampleKind === 'request' ? 'Requests' : 'Transactions');
  text += span(rows.length + 1, options, canvas => {
    tableRow(canvas, 0, 0, chosen, column => [column.head, 'dim']);
    rows.forEach((row, i) => tableRow(canvas, 0, i + 1, chosen, column => column.value(row)));
  });

  const buckets = few ? [] : distribution(whole, 8);
  if (buckets.length) {
    const most = Math.max(...buckets.map(item => item.n)), labels = Math.max(...buckets.map(item => width(item.label)));
    text += '\n' + rule(options, `Latency distribution · ms · all ${sampleKind}s`);
    for (const item of buckets) text += line(options, ' '.repeat(labels - width(item.label)) + item.label + ' ',
      [hbar(item.n, most, Math.max(10, Math.min(60, options.columns - labels - 12)), options.look), 'gr'], ' ' + num(item.n));
  }

  const groups = aggregate.failureGroups({outcome:filter, sampleKind}).sort((a, b) => b.count - a.count);
  if (groups.length) {
    text += '\n' + rule(options, 'Errors');
    for (const group of groups.slice(0, 4)) text += paragraph(options,
      withErrorLink(`${num(group.count).padStart(6)}  ${group.code}  ${group.scenarioRef ?? group.scenarioId} / ${group.row}  ${group.message}`));
    if (groups.length > 4) text += line(options, [`+ ${groups.length - 4} smaller group${groups.length === 5 ? '' : 's'}`, 'dim']);
  }
  return text + saved(options, directory);
}

const saved = (c: ReportOptions, directory: string | undefined) => directory === undefined ? '' :
  '\n' + paragraph(c, `Saved to ${directory} · read it again with ${miniperf} inspect ${/[^\w./-]/.test(directory) ? `'${directory.replace(/'/g, `'\\''`)}'` : directory} --plain`);

const controlAdvice=new Map([
  ['RUNTIME_AI_DECISION_INVALID','Check that the provider returns a boolean or an exact allowed label.'],
  ['RUNTIME_AI_DECISION_UNCERTAIN','Review the masked evidence and clarify the question.'],
  ['RUNTIME_AI_ATTEMPTS_EXHAUSTED','Check the last observation and the attempt limit.'],
  ['RUNTIME_AI_RECEIPT_UNCONFIRMED','Check effects and charges before retrying.']
]);

export function describeReceipt(row:Omit<import('../journey/runtime-step.js').ReplayReceipt,'invocationId'|'stepId'>){
  if(row.mode!=='decide')return safe(row.path+' · user '+row.userId+' · '+row.outcome+' · '+row.decisions+' decisions · '+row.reasonCode);
  return safe([
    row.scenario+'.'+row.path,'user '+row.userId,'iteration '+row.iteration,
    row.loop?.length&&'loop '+row.loop.join('.'),row.event,'attempt '+row.attempt,row.outcome,
    row.value!==undefined&&'value '+JSON.stringify(row.value),row.reasonCode,
    row.event==='decision'&&row.decisions+' live AI call'+(row.decisions===1?'':'s'),
    row.event==='decision'&&row.aiMs+' ms',row.skippedSlots?.length&&'skipped '+row.skippedSlots.join(', '),
    'charge '+row.chargeStatus,'run '+row.runId,'visit '+row.visitId,row.observationId&&'evidence '+row.observationId,
    row.event==='terminal'&&controlAdvice.get(row.reasonCode)
  ].filter(Boolean).join(' · '));
}
