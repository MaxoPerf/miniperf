import {histogramPercentiles} from './consolidator-percentiles.js';
import { partialCodes, ResultAggregator, sampleKinds, type SampleKind, type ResultSummary } from './results.js';

/** Set by the steps grammar: `concurrency` without a window is the peak of the run. Workload files keep the latest reading. */
export const peakOfRun: unique symbol = Symbol('peak of the run');
export interface Criterion {
  subject: string; condition: '=' | '==' | '!=' | '>' | '>=' | '<' | '<=';
  threshold: number; percentage: boolean; tier: SampleKind; label: string; logic: 'for' | 'within' | 'over';
  timeframeSeconds: number; stop: boolean; fail: boolean; message?: string; optional?: boolean;
}
export interface CriterionConfig { subject: string; condition: Criterion['condition']; threshold: string | number; tier?: SampleKind; label?: string; logic?: Criterion['logic']; timeframe?: string | number; stop?: boolean; fail?: boolean; message?: string; class?: string; optional?: boolean; actionWritten?: boolean; [peakOfRun]?: true }
export interface WrittenRule { subject: string; condition: string; threshold: string; label?: string; logic?: string; timeframe?: string }
export interface CriterionReport {
  rule: string; name: string; triggered: boolean; fail: boolean; unavailable: boolean; missingLabel?: string; skipped?: true; missingFails?: true;
  message?: string; actual: number | null; unit: 's' | '%' | 'bytes' | 'count';
  label?: string; threshold?: number; written?: WrittenRule;
}
export interface CriteriaState { triggered: Criterion[]; shouldStop: boolean; failed: boolean; unavailable: Criterion[] }
interface Entry { criterion: Criterion; written: WrittenRule; thresholdText: string; timeframeText: string; actual: number | null; missingLabel?: string; countingSeconds: number; matchesCode?: (code: string) => boolean; triggered: boolean; unavailable: boolean; start?: number; peak?: number; sampled?: true; points: { timestamp: number; low: number; high: number }[]; seconds: number; gaps: number }

const validSubject = (subject: string) => /^(avg-rt|avg-lt|avg-ct|stdev-rt|concurr(?:ency)?|hits|throughput|bytes|succ(?:ess(?:es)?)?|fail(?:ure(?:s)?)?|p(?:100(?:\.0+)?|\d{1,2}(?:\.\d+)?))$/.test(subject);
function duration(text: string): number {
  const units: Record<string, number> = { ms: 0.001, s: 1, m: 60, h: 3600, d: 86400 };
  const parser = /(\d+(?:\.\d+)?)(ms|s|m|h|d)?/gy;
  let result = 0, index = 0;
  while (index < text.length) {
    parser.lastIndex = index; const match = parser.exec(text);
    if (!match) throw new TypeError('invalid duration or threshold');
    result += Number(match[1]) * (match[2] ? units[match[2]]! : 1); index = parser.lastIndex;
  }
  if (!index) throw new TypeError('invalid duration or threshold');
  return result;
}
function byteCount(text: string): number {
  const match = /^(\d+(?:\.\d+)?)(k|kb|kib|m|mb|mib|b)?$/i.exec(text);
  if (!match) throw new TypeError('invalid byte threshold');
  const units: Record<string, number> = { b: 1, k: 1024, kb: 1024, kib: 1024, m: 1024 ** 2, mb: 1024 ** 2, mib: 1024 ** 2 };
  return Number(match[1]) * (match[2] ? units[match[2].toLowerCase()]! : 1);
}
function hitCount(value: string | number): number {
  if (typeof value === 'number' && value >= 0 && Number.isFinite(value)) return value;
  if (typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value)) return Number(value);
  throw new TypeError('hits != requires a unitless numeric threshold');
}
function normalizeCriterion(config: CriterionConfig): Criterion {
  if (!config || config.class !== undefined) throw new TypeError('custom criterion classes are unsupported');
  const { subject, condition, tier = 'transaction', label = '', logic = 'for', stop = true, fail = true, message, optional } = config;
  if (typeof subject !== 'string' || !(validSubject(subject) || (subject.startsWith('rc') && subject.length > 2))) throw new TypeError('unsupported criterion subject');
  if (!sampleKinds.includes(tier)) throw new TypeError('Invalid criterion tier. Choose transaction, step or request.');
  if (typeof label !== 'string' || !['=', '==', '!=', '<', '>', '<=', '>='].includes(condition)) throw new TypeError('invalid criterion label or condition');
  if (typeof stop !== 'boolean' || typeof fail !== 'boolean' || (optional !== undefined && typeof optional !== 'boolean')) throw new TypeError('invalid criterion action');
  if (!['for', 'within', 'over'].includes(logic)) throw new TypeError('invalid criterion logic');
  const text = String(config.threshold);
  const exactHits = subject === 'hits' && condition === '!=';
  const percentage = !exactHits && text.endsWith('%');
  if (subject === 'throughput' && !/^\d+(?:\.\d+)?(?:\/s)?$/.test(text)) throw new TypeError('throughput takes a number or a rate such as 20/s.');
  if (percentage && !/^(succ|fail|rc)/.test(subject)) throw new TypeError('percentage not supported for subject');
  const raw = percentage ? text.slice(0, -1) : subject === 'throughput' ? text.replace('/s', '') : text;
  const threshold = exactHits ? hitCount(config.threshold) : subject === 'bytes' ? byteCount(raw) : duration(raw);
  const timeframeSeconds = config.timeframe === undefined ? 0 : duration(String(config.timeframe));
  if (!Number.isFinite(threshold) || !Number.isInteger(timeframeSeconds) || timeframeSeconds < 0) throw new TypeError('invalid criterion threshold or timeframe');
  return { subject, condition, threshold, percentage, tier, label, logic, timeframeSeconds, stop, fail, message, ...(optional !== undefined && { optional }) };
}
export function criterionConfig(input: string | CriterionConfig): CriterionConfig {
  if (typeof input !== 'string') return input && { ...input, actionWritten: input.stop !== undefined || input.fail !== undefined };
  let text = input.trim(), message: string | undefined;
  // A quoted label may hold ':' and ','. Hide it from the message and action cuts.
  let visible = text.replace(/(of\s*)('[^']*'|"[^"]*")(?=\s*[<>=!])/g, (_, of: string, quoted: string) => of + '_'.repeat(quoted.length));
  const colon = visible.indexOf(':');
  if (colon !== -1) {
    message = text.slice(0, colon).trim();
    text = text.slice(colon + 1).trim();
    visible = visible.slice(colon + 1).trim();
  }
  const comma = visible.indexOf(',');
  // The label is lazy, so it ends at the first operator that leaves a valid limit. A limit never
  // holds an operator character, and an operator is never the tail of a longer one such as !== or <>.
  const match = /^([\w?*.-]+)(?:\s*of\s*(?:'([^']*)'|"([^"]*)"|(.+?)))?\s*(?<![!=<>])(<=|>=|!=|==?|<|>)\s*([^\s<>=!]+)(?:\s+(for|within|over)\s+(\S+))?$/
    .exec((comma === -1 ? text : text.slice(0, comma)).trim());
  if (!match) throw new TypeError('invalid criterion');
  let stop = true, fail = true;
  if (comma !== -1) {
    const action = /^(stop|continue)(?:\s+as\s+(failed|non-failed))?$/.exec(text.slice(comma + 1).trim());
    if (!action) throw new TypeError('invalid criterion action');
    stop = action[1] === 'stop'; fail = action[2] !== 'non-failed';
  }
  return { subject: match[1]!, label: match[2] ?? match[3] ?? match[4]?.trim(), condition: match[5] as Criterion['condition'],
    threshold: match[6]!, logic: match[7] as Criterion['logic'], timeframe: match[8], stop, fail, message, actionWritten: comma !== -1 };
}
export function parseCriterion(input: string | CriterionConfig): Criterion {
  return normalizeCriterion(criterionConfig(input));
}
// Match a response code as a whole string. Only *, ?, and bracket classes are special in fnmatch.
function responseCodeMatcher(glob: string): (code: string) => boolean {
  const pattern = Array.from(glob);
  const tokens: ('*' | ((ch: string) => boolean))[] = [];
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (ch === '*') { tokens.push('*'); continue; }
    if (ch === '?') { tokens.push(() => true); continue; }
    if (ch === '[') {
      const negate = pattern[i + 1] === '!';
      const start = i + (negate ? 2 : 1);
      const end = pattern.indexOf(']', start + (pattern[start] === ']' ? 1 : 0));
      if (end !== -1) {
        const ranges: [number, number][] = [];
        for (let k = start; k < end; k++) {
          const low = pattern[k]!.codePointAt(0)!;
          if (k + 2 < end && pattern[k + 1] === '-') k += 2;
          ranges.push([low, pattern[k]!.codePointAt(0)!]);
        }
        tokens.push(value => {
          const n = value.codePointAt(0)!;
          return ranges.some(([low, high]) => n >= low && n <= high) !== negate;
        });
        i = end;
        continue;
      }
    }
    tokens.push(value => value === ch);
  }

  return code => {
    const chars = Array.from(code);
    let at = 0, pos = 0, lastStar = -1, starEnd = 0;
    while (pos < chars.length) {
      const token = tokens[at];
      if (token === '*') { lastStar = at++; starEnd = pos; }
      else if (token && token(chars[pos]!)) { at++; pos++; }
      else if (lastStar !== -1) { at = lastStar + 1; pos = ++starEnd; }
      else return false;
    }
    while (tokens[at] === '*') at++;
    return at === tokens.length;
  };
}
function valueFor(entry: Entry, s: ResultSummary, data:ResultAggregator, second?:number, fromMs?:number): number | null {
  if (s.selectionUnavailable) return null;
  const c = entry.criterion;
  const subject = c.subject;
  // A final exact-count check must catch a missing label. Empty windows
  // and existing conditions retain the original no-data behavior.
  if (s.count === 0) return subject === 'hits' && c.condition === '!=' && !c.timeframeSeconds ? 0 : null;
  if (subject === 'avg-rt') return s.avgRtSeconds;
  if (subject === 'avg-lt') return s.avgLatencySeconds;
  if (subject === 'avg-ct') return s.avgConnectSeconds;
  if (subject === 'stdev-rt') return s.stddevRtMs === null ? null : s.stddevRtMs / 1000;
  if (subject.startsWith('concurr')) return c.tier === 'transaction' ? data.reportConcurrency(s, c.label, second, fromMs) : s.concurrency;
  // Of one second here. finish() divides by the seconds of the run for a rule without a window.
  if (subject === 'hits' || subject === 'throughput') return s.count;
  if (subject === 'bytes') return s.bytes;
  let count: number;
  if ((subject.startsWith('succ') || subject.startsWith('fail')) && s.unknownVerdicts) return null;
  if (subject.startsWith('succ')) count = s.outcomes.passed;
  else if (subject.startsWith('fail')) count = s.knownFailures;
  else if (subject.startsWith('rc')) {
    const codes = s.responseCodes ?? s[partialCodes];
    if (!codes) return null;
    count = Object.entries(codes).reduce((n,[code,num]) => n + (entry.matchesCode!(code) ? num : 0), 0);
  } else {
    if (!s.rtHist) return null;
    const level=Number(subject.slice(1));
    return histogramPercentiles(s.rtHist,[level],c.tier==='transaction')[level] ?? null;
  }
  return c.percentage ? 100 * count / s.count : count;
}
/** How far the real value can lie above valueFor(): samples without a code could match a code rule. */
function slackFor({criterion}: Entry, s: ResultSummary): number {
  const known = s[partialCodes];
  if (!criterion.subject.startsWith('rc') || s.responseCodes || !known) return 0;
  const unknown = s.count - Object.values(known).reduce((n,num) => n + num, 0);
  return criterion.percentage ? 100 * unknown / s.count : unknown;
}
/** Whether every value from low to high gives the rule the same answer. */
function decided(low: number, high: number, {condition, threshold}: Criterion): boolean {
  if (low === high) return true;
  if (condition === '=' || condition === '==' || condition === '!=') return threshold < low || threshold > high;
  return matches(low,condition,threshold) === matches(high,condition,threshold);
}
function matches(value: number, condition: Criterion['condition'], threshold: number): boolean {
  switch (condition) { case '=': case '==': return value === threshold; case '!=': return value !== threshold;
    case '>': return value > threshold;
    case '>=': return value >= threshold; case '<': return value < threshold; case '<=': return value <= threshold; }
}

function unitOf(c: Criterion): CriterionReport['unit'] {
  if (c.percentage) return '%';
  if (c.subject === 'bytes') return 'bytes';
  return /^(avg-|stdev-rt|p\d)/.test(c.subject) ? 's' : 'count';
}
/** The rule as an author would write it: with its label and the authored limit. */
function ruleText({criterion: c, thresholdText, timeframeText}: Entry): string {
  const quote = c.label.includes("'") ? '"' : "'";
  const label = !c.label ? '' : ' of ' + (/[:,<>=!'"]|^\s|\s$/.test(c.label) ? quote + c.label + quote : c.label);
  return `${c.subject}${label} ${c.condition} ${thresholdText}${c.timeframeSeconds ? ` ${c.logic} ${timeframeText}` : ''}`;
}

/** Receives closed seconds only; cumulative criteria are evaluated once at finish. */
export class CriteriaEvaluator {
  private readonly entries: Entry[];
  private readonly tiers: ReadonlySet<SampleKind>;
  private lastSecond = -1;
  private finished = false;
  constructor(criteria: readonly (string | CriterionConfig)[]) {
    this.entries = criteria.map(value => {
      const config = criterionConfig(value);
      const criterion = normalizeCriterion(config);
      const matchesCode = criterion.subject.startsWith('rc') ? responseCodeMatcher(criterion.subject.slice(2)) : undefined;
      const written = { subject: String(config.subject), condition: String(config.condition), threshold: String(config.threshold),
        ...Object.fromEntries((['label', 'logic', 'timeframe'] as const).filter(key => config[key] !== undefined).map(key => [key, String(config[key])])) } as WrittenRule;
      return { criterion, written, ...(config[peakOfRun] && { peak: 0 }), thresholdText: String(config.threshold), timeframeText: String(config.timeframe), actual: null, countingSeconds: 0, matchesCode, triggered: false, unavailable: false, points: [], seconds: 0, gaps: 0 };
    });
    this.tiers = new Set(this.entries.map(entry => entry.criterion.tier));
  }
  usesTier(tier: SampleKind): boolean { return this.tiers.has(tier); }
  observeSecond(timestampMs: number, data: ResultAggregator): CriteriaState {
    if (this.finished) throw new Error('criteria already finished');
    if (!Number.isSafeInteger(timestampMs) || timestampMs < 0 || timestampMs % 1000 || timestampMs <= this.lastSecond) throw new RangeError('closed seconds must be increasing');
    const previous = this.lastSecond;
    this.lastSecond = timestampMs;
    for (const entry of this.entries) {
      const c = entry.criterion;
      // The peak is read while the second is still kept apart from the folded total.
      if (!c.timeframeSeconds && entry.peak === undefined) continue;
      // A second without samples has none to report. Throughput counts it as zero once the rule has had a sample.
      if (entry.sampled) for (let empty = previous + 1000; empty < timestampMs; empty += 1000) this.judge(entry, empty, 0, 0);
      const summary = data.snapshot({ sampleKind:c.tier, label: c.label || undefined, fromMs: timestampMs, toMs: timestampMs + 1000 });
      const value = entry.sampled && !summary.count && !summary.selectionUnavailable ? 0 : valueFor(entry, summary,data,timestampMs);
      if (!c.timeframeSeconds) { entry.peak = Math.max(entry.peak!, value ?? 0); continue; }
      if (value === null) {
        entry.unavailable = true;
        // An absent label supplies no new point. An unmeasured value for an observed population breaks its streak.
        if (summary.count > 0 || summary.selectionUnavailable) this.gap(entry);
        continue;
      }
      if (c.subject === 'throughput') entry.sampled = true;
      this.judge(entry, timestampMs, value, slackFor(entry, summary));
    }
    return this.state();
  }
  private judge(entry: Entry, timestampMs: number, value: number, slack: number): void {
    const c = entry.criterion;
    let observed = value, high = value + slack;
    if (c.logic !== 'for') {
      entry.points.push({ timestamp: timestampMs, low: value, high });
      entry.points = entry.points.filter(p => p.timestamp > timestampMs - c.timeframeSeconds * 1000);
      const share = !c.percentage && /^(hits|succ|fail|rc)/.test(c.subject) ? 1 : entry.points.length;
      observed = entry.points.reduce((n,p) => n+p.low,0) / share;
      high = entry.points.reduce((n,p) => n+p.high,0) / share;
    }
    if (!decided(observed,high,c)) { this.gap(entry); return; }
    entry.unavailable = false;
    entry.seconds++;
    // A triggered rule keeps the value it triggered with.
    if (!entry.triggered) entry.actual = observed;
    const state = matches(observed,c.condition,c.threshold);
    if (c.logic === 'for' && !state) entry.start = undefined;
    if (!state) return;
    if (c.logic === 'for') entry.start ??= timestampMs;
    else entry.start = c.logic === 'over' ? entry.points[0]!.timestamp : timestampMs - (c.timeframeSeconds - 1) * 1000;
    entry.countingSeconds = (timestampMs - entry.start) / 1000 + 1;
    if (entry.countingSeconds >= c.timeframeSeconds) entry.triggered = true;
  }
  /** A second with samples that cannot be judged. It breaks a streak. */
  private gap(entry: Entry): void {
    entry.unavailable = true;
    entry.seconds++;
    entry.gaps++;
    entry.start = undefined;
    if (!entry.triggered) entry.actual = null;
  }
  finish(data: ResultAggregator, cumulativeStartMs?:number): CriteriaState {
    if (this.finished) throw new Error('criteria already finished');
    this.finished = true;
    for (const entry of this.entries) {
      const c = entry.criterion;
      // Whether the label appeared at all is asked over the whole run, windowed rules included.
      if (c.label) {
        const whole = data.snapshot({ sampleKind:c.tier, label:c.label, fromMs:0 });
        if (!whole.count && !whole.selectionUnavailable) entry.missingLabel = c.label;
      }
      if (c.timeframeSeconds) {
        // One second that could not be judged is enough: the rule cannot be said to have held.
        if (this.lastSecond < 0 || entry.gaps) entry.unavailable = true;
        if (entry.gaps && !entry.triggered) entry.actual = null;
        continue;
      }
      // Throughput and the peak cover the whole run, ramp included.
      const whole = c.subject === 'throughput' || entry.peak !== undefined;
      const summary = data.snapshot({ sampleKind:c.tier, label: c.label || undefined, fromMs: whole ? 0 : c.tier==='transaction' ? cumulativeStartMs : undefined });
      let value = valueFor(entry, summary,data,undefined,cumulativeStartMs);
      if (value !== null && c.subject === 'throughput') value /= data.scopeIndex(c.tier).spanMs! / 1000 + 1;
      if (value !== null && entry.peak !== undefined) {
        // Seconds that no observeSecond() call has read are still apart in the data.
        const seconds = data.groups({ sampleKind:c.tier, label: c.label || undefined, fromMs: 0 }, sample => sample.timestampMs);
        value = [...seconds.values()].reduce((peak, second) => Math.max(peak, second.concurrency ?? 0), Math.max(value, entry.peak));
      }
      if (value !== null && !decided(value, value + slackFor(entry, summary), c)) value = null;
      if (value === null && summary.count > 0) entry.gaps++;
      entry.actual = value;
      entry.unavailable = value === null;
      if (value !== null && matches(value,c.condition,c.threshold)) {
        entry.triggered = true;
        entry.countingSeconds = c.logic === 'within' ? 0 : 1;
      }
    }
    return this.state();
  }
  firstVerdict(select: (criterion: Criterion) => boolean): { failed: boolean; message: string; rule:number } | undefined {
    const index = this.entries.findIndex(({triggered, criterion}) => triggered && select(criterion));
    if (index < 0) return;
    const entry = this.entries[index]!;
    const c = entry.criterion;
    const detail = c.message ?? `${c.subject}${c.condition}${entry.thresholdText} ${c.logic} ${entry.countingSeconds} sec`;
    return {failed:c.fail, rule:index+1, message:`${c.fail ? 'Failed' : 'Notice'}: ${detail}`};
  }
  /** Labelled rules whose label no sample carried. Filled by finish(). */
  missingLabels(): { rule: number; criterion: Criterion }[] {
    return this.entries.flatMap(({criterion, missingLabel}, index) => missingLabel ? [{ rule: index + 1, criterion }] : []);
  }
  /** Rules that had samples but could not be judged, for example because the tool reports no response codes. Filled by finish(). */
  unjudged(): { rule: number; text: string; seconds: string }[] {
    return this.entries.flatMap((entry, index) => entry.gaps && !entry.triggered ? [{ rule: index + 1, text: ruleText(entry),
      seconds: entry.criterion.timeframeSeconds ? ` in ${entry.gaps} of ${entry.seconds} seconds` : '' }] : []);
  }
  reports(): CriterionReport[] {
    return this.entries.map(entry => {
      const {criterion: c, triggered, unavailable, actual, missingLabel, written} = entry;
      return { rule: ruleText(entry), name: c.message || `${c.subject}${c.condition}${c.threshold}${c.percentage ? '%' : ''}`,
        triggered, fail: c.fail, unavailable: unavailable && !triggered, ...(missingLabel && { missingLabel }), ...(missingLabel && c.optional && !triggered && { skipped: true as const }), message: c.message, actual, unit: unitOf(c),
        ...(c.label && { label: c.label }), threshold: c.threshold, written };
    });
  }
  state(): CriteriaState {
    const triggered = this.entries.filter(e => e.triggered).map(e => e.criterion);
    return { triggered, shouldStop: triggered.some(c => c.stop), failed: triggered.some(c => c.fail),
      unavailable: this.entries.filter(e => e.unavailable && !e.triggered).map(e => e.criterion) };
  }
}
