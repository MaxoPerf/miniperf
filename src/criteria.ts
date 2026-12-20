import {defaultPercentiles, histogramPercentiles} from './consolidator-percentiles.js';
import { ResultAggregator, sampleKinds, type SampleKind, type ResultSummary } from './results.js';

export interface Criterion {
  subject: string; condition: '=' | '==' | '!=' | '>' | '>=' | '<' | '<=';
  threshold: number; percentage: boolean; tier: SampleKind; label: string; logic: 'for' | 'within' | 'over';
  timeframeSeconds: number; stop: boolean; fail: boolean; message?: string;
}
export interface CriterionConfig { subject: string; condition: Criterion['condition']; threshold: string | number; tier?: SampleKind; label?: string; logic?: Criterion['logic']; timeframe?: string | number; stop?: boolean; fail?: boolean; message?: string; class?: string }
export interface CriteriaState { triggered: Criterion[]; shouldStop: boolean; failed: boolean; unavailable: Criterion[] }
interface Entry { criterion: Criterion; thresholdText: string; countingSeconds: number; matchesCode?: (code: string) => boolean; triggered: boolean; unavailable: boolean; start?: number; points: { timestamp: number; value: number }[] }

const validSubject = (subject: string) => /^(avg-rt|avg-lt|avg-ct|stdev-rt|concurr(?:ency)?|hits|bytes|succ(?:ess(?:es)?)?|fail(?:ure(?:s)?)?|p(?:100(?:\.0+)?|\d{1,2}(?:\.\d+)?))$/.test(subject);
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
  const { subject, condition, tier = 'transaction', label = '', logic = 'for', stop = true, fail = true, message } = config;
  if (typeof subject !== 'string' || !(validSubject(subject) || (subject.startsWith('rc') && subject.length > 2))) throw new TypeError('unsupported criterion subject');
  if (!sampleKinds.includes(tier)) throw new TypeError('Invalid criterion tier. Choose transaction, step or request.');
  if (typeof label !== 'string' || !['=', '==', '!=', '<', '>', '<=', '>='].includes(condition)) throw new TypeError('invalid criterion label or condition');
  if (typeof stop !== 'boolean' || typeof fail !== 'boolean') throw new TypeError('invalid criterion action');
  if (!['for', 'within', 'over'].includes(logic)) throw new TypeError('invalid criterion logic');
  const text = String(config.threshold);
  const exactHits = subject === 'hits' && condition === '!=';
  const percentage = !exactHits && text.endsWith('%');
  if (percentage && !/^(succ|fail|rc)/.test(subject)) throw new TypeError('percentage not supported for subject');
  const raw = percentage ? text.slice(0, -1) : text;
  const threshold = exactHits ? hitCount(config.threshold) : subject === 'bytes' ? byteCount(raw) : duration(raw);
  const timeframeSeconds = config.timeframe === undefined ? 0 : duration(String(config.timeframe));
  if (!Number.isFinite(threshold) || !Number.isInteger(timeframeSeconds) || timeframeSeconds < 0) throw new TypeError('invalid criterion threshold or timeframe');
  return { subject, condition, threshold, percentage, tier, label, logic, timeframeSeconds, stop, fail, message };
}
function criterionConfig(input: string | CriterionConfig): CriterionConfig {
  if (typeof input !== 'string') return input;
  let text = input.trim(), message: string | undefined;
  const colon = text.indexOf(':');
  if (colon !== -1) { message = text.slice(0, colon).trim(); text = text.slice(colon + 1).trim(); }
  const parts = text.split(',');
  if (parts.length > 2) throw new TypeError('invalid criterion action');
  // Keep the legacy greedy label spelling for old operators. Never split !=
  // into a trailing ! in the label and an equality test, even in malformed !==.
  const match = /^([\w?*.-]+)(?:\s*of\s*([\S ]+))?\s*(<=|>=|!=|(?<!!|!=)==?|<|>)\s*(\S+?)(?:\s+(for|within|over)\s+(\S+))?$/.exec(parts[0]!.trim());
  if (!match) throw new TypeError('invalid criterion');
  let stop = true, fail = true;
  if (parts[1] !== undefined) {
    const action = /^(stop|continue)(?:\s+as\s+(failed|non-failed))?$/.exec(parts[1].trim());
    if (!action) throw new TypeError('invalid criterion action');
    stop = action[1] === 'stop'; fail = action[2] !== 'non-failed';
  }
  return { subject: match[1]!, label: match[3] === '!=' ? match[2]?.trimEnd() : match[2], condition: match[3] as Criterion['condition'],
    threshold: match[4]!, logic: match[5] as Criterion['logic'], timeframe: match[6], stop, fail, message };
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
function valueFor(entry: Entry, s: ResultSummary, tracked:readonly number[], data:ResultAggregator, second?:number, fromMs?:number): number | null {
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
  if (subject === 'hits') return s.count;
  if (subject === 'bytes') return s.bytes;
  let count: number;
  if ((subject.startsWith('succ') || subject.startsWith('fail')) && s.unknownVerdicts) return null;
  if (subject.startsWith('succ')) count = s.outcomes.passed;
  else if (subject.startsWith('fail')) count = s.knownFailures;
  else if (subject.startsWith('rc')) {
    if (!s.responseCodes) return null;
    count = Object.entries(s.responseCodes).reduce((n,[code,num]) => n + (entry.matchesCode!(code) ? num : 0), 0);
  } else {
    if (!s.rtHist) return null;
    const level=Number(subject.slice(1));
    // The native criterion compares an untracked level with zero.
    return tracked.includes(level) ? histogramPercentiles(s.rtHist,[level],c.tier==='transaction')[level] : 0;
  }
  return c.percentage ? 100 * count / s.count : count;
}
function matches(value: number, condition: Criterion['condition'], threshold: number): boolean {
  switch (condition) { case '=': case '==': return value === threshold; case '!=': return value !== threshold;
    case '>': return value > threshold;
    case '>=': return value >= threshold; case '<': return value < threshold; case '<=': return value <= threshold; }
}

/** Receives closed seconds only; cumulative criteria are evaluated once at finish. */
export class CriteriaEvaluator {
  private readonly entries: Entry[];
  private readonly tiers: ReadonlySet<SampleKind>;
  private lastSecond = -1;
  private finished = false;
  constructor(criteria: readonly (string | CriterionConfig)[], private readonly trackedPercentiles:readonly number[]=defaultPercentiles) {
    this.entries = criteria.map(value => {
      const config = criterionConfig(value);
      const criterion = normalizeCriterion(config);
      const matchesCode = criterion.subject.startsWith('rc') ? responseCodeMatcher(criterion.subject.slice(2)) : undefined;
      return { criterion, thresholdText: String(config.threshold), countingSeconds: 0, matchesCode, triggered: false, unavailable: false, points: [] };
    });
    this.tiers = new Set(this.entries.map(entry => entry.criterion.tier));
  }
  usesTier(tier: SampleKind): boolean { return this.tiers.has(tier); }
  observeSecond(timestampMs: number, data: ResultAggregator): CriteriaState {
    if (this.finished) throw new Error('criteria already finished');
    if (!Number.isSafeInteger(timestampMs) || timestampMs < 0 || timestampMs % 1000 || timestampMs <= this.lastSecond) throw new RangeError('closed seconds must be increasing');
    this.lastSecond = timestampMs;
    for (const entry of this.entries) {
      const c = entry.criterion;
      if (!c.timeframeSeconds) continue;
      const summary = data.snapshot({ sampleKind:c.tier, label: c.label || undefined, fromMs: timestampMs, toMs: timestampMs + 1000 });
      const value = valueFor(entry, summary,this.trackedPercentiles,data,timestampMs);
      if (value === null) {
        entry.unavailable = true;
        // An absent label supplies no new point. An unmeasured value for an observed population breaks its streak.
        if (summary.count > 0 || summary.selectionUnavailable) entry.start = undefined;
        continue;
      }
      entry.unavailable = false;
      let observed = value;
      if (c.logic !== 'for') {
        entry.points.push({ timestamp: timestampMs, value });
        entry.points = entry.points.filter(p => p.timestamp > timestampMs - c.timeframeSeconds * 1000);
        const sum = entry.points.reduce((n,p) => n+p.value,0);
        const countMetric = !c.percentage && /^(hits|succ|fail|rc)/.test(c.subject);
        observed = countMetric ? sum : sum / entry.points.length;
      }
      const state = matches(observed,c.condition,c.threshold);
      if (c.logic === 'for' && !state) entry.start = undefined;
      if (!state) continue;
      if (c.logic === 'for') entry.start ??= timestampMs;
      else entry.start = c.logic === 'over' ? entry.points[0]!.timestamp : timestampMs - (c.timeframeSeconds - 1) * 1000;
      entry.countingSeconds = (timestampMs - entry.start) / 1000 + 1;
      if (entry.countingSeconds >= c.timeframeSeconds) entry.triggered = true;
    }
    return this.state();
  }
  finish(data: ResultAggregator, cumulativeStartMs?:number): CriteriaState {
    if (this.finished) throw new Error('criteria already finished');
    this.finished = true;
    for (const entry of this.entries) {
      const c = entry.criterion;
      if (c.timeframeSeconds) {
        if (this.lastSecond < 0) entry.unavailable = true;
        continue;
      }
      const value = valueFor(entry, data.snapshot({ sampleKind:c.tier, label: c.label || undefined, fromMs:c.tier==='transaction' ? cumulativeStartMs : undefined }),this.trackedPercentiles,data,undefined,cumulativeStartMs);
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
  reports(): { name: string; triggered: boolean; fail: boolean; unavailable: boolean; message?: string }[] {
    return this.entries.map(({criterion: c, triggered, unavailable}) => ({ name: c.message || `${c.subject}${c.condition}${c.threshold}${c.percentage ? '%' : ''}`, triggered, fail: c.fail, unavailable, message: c.message }));
  }
  state(): CriteriaState {
    const triggered = this.entries.filter(e => e.triggered).map(e => e.criterion);
    return { triggered, shouldStop: triggered.some(c => c.stop), failed: triggered.some(c => c.fail),
      unavailable: this.entries.filter(e => e.unavailable).map(e => e.criterion) };
  }
}
