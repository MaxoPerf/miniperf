/** The one place that draws terminal panels and charts. Every view builds on these primitives.
 * Charts take measured values only: a missing value is a gap, never a zero. */
import {stripVTControlCharacters} from 'node:util';

export interface Look { color: boolean; unicode: boolean }
/** A plain log with no terminal: no colour, block characters kept when the locale allows them. */
export const plainLook: Look = {color:false, unicode:true};

export function detectLook(stream?: {isTTY?:boolean; getColorDepth?():number}, env: NodeJS.ProcessEnv = process.env): Look {
  const locale = env.LC_ALL || env.LC_CTYPE || env.LANG;
  return {
    color: Boolean(stream?.isTTY) && !env.NO_COLOR && env.TERM !== 'dumb' && (stream?.getColorDepth?.() ?? 1) >= 4,
    unicode: env.TERM !== 'dumb' && (!locale || /utf-?8/i.test(locale) || process.platform === 'win32'),
  };
}

// Single-cell replacements keep columns aligned on terminals without Unicode.
const asciiGlyphs: Record<string,string> = {'·':'-','—':'-','–':'-','…':'~','›':'>','↑':'^','↓':'v','→':'>','↵':'=','×':'x','≥':'>','≤':'<',
  '▶':'>','●':'*','‖':'=','✓':'+','✗':'x','│':'|','─':'-','━':'=','┤':'+','├':'|','└':'`','╭':'+','╮':'+','╰':'+','╯':'+','⋮':':','█':'#','▁':'_'};
export const transliterate = (text: string, look: Look) =>
  look.unicode ? text : text.replace(/[^\x00-\x7f]/g, ch => asciiGlyphs[ch] ?? ch);

/** Remove anything a terminal would interpret. Applied to every string that reaches the screen. */
export const safe = (value: unknown) => stripVTControlCharacters(String(value ?? ''))
  .replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu, ' ');

const graphemes = new Intl.Segmenter(undefined, {granularity:'grapheme'});
const ascii = /^[\x20-\x7e]*$/;
function cells(cluster: string): number {
  if (/^[\p{Mark}\p{Default_Ignorable_Code_Point}]+$/u.test(cluster)) return 0;
  if (/[\p{Emoji_Presentation}\ufe0f\u20e3]/u.test(cluster)) return 2;
  return /^[\u1100-\u115f\u2329\u232a\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]/u.test(cluster) ? 2 : 1;
}
export function width(text: string): number {
  if (ascii.test(text)) return text.length;
  let length = 0;
  for (const {segment} of graphemes.segment(text)) length += cells(segment);
  return length;
}
/** Cut at a display width, marking the cut. */
export function fit(value: unknown, limit: number): string {
  const text = safe(value);
  if (limit <= 0) return '';
  if (ascii.test(text)) return text.length <= limit ? text : text.slice(0, limit-1) + '…';
  let used = 0, cut = 0;
  for (const {segment, index} of graphemes.segment(text)) {
    used += cells(segment);
    if (used > limit) return text.slice(0, cut) + '…';
    if (used < limit) cut = index + segment.length;
  }
  return text;
}
export function pad(value: unknown, limit: number, end = false): string {
  const fitted = fit(value, limit), space = ' '.repeat(Math.max(0, limit - width(fitted)));
  return end ? space + fitted : fitted + space;
}
/** Break a value into rows of a display width without splitting a grapheme. */
export function* wrap(text: string, limit: number): Generator<string> {
  if (!text || limit < 1) { yield ''; return; }
  if (ascii.test(text)) {
    for (let start = 0; start < text.length; start += limit) yield text.slice(start, start+limit);
    return;
  }
  let start = 0, used = 0;
  for (const {segment, index} of graphemes.segment(text)) {
    const size = cells(segment);
    if (used+size > limit && used) { yield text.slice(start, index); start = index; used = 0; }
    used += size;
  }
  yield text.slice(start);
}
/** Wrap prose at spaces, for help and messages. Words longer than the line are split. */
export function wrapWords(text: string, limit: number, indent = ''): string[] {
  const out: string[] = [];
  for (const source of text.split('\n')) {
    let rest = source;
    const lead = /^\s*/.exec(source)![0];
    // A two-column line ("  --flag   description") continues under its description.
    const column = /^(\s*\S.*?\s{2,})\S/.exec(source)?.[1].length;
    const hang = indent || (column && column < limit/2 ? ' '.repeat(column) : lead);
    while (width(rest) > limit) {
      let cut = rest.lastIndexOf(' ', limit);
      if (cut <= width(hang)) cut = limit;
      out.push(rest.slice(0, cut).trimEnd());
      rest = hang + rest.slice(cut).trimStart();
    }
    out.push(rest);
  }
  return out;
}

export const num = (value: number) => Math.round(value).toLocaleString('en-US');
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds)), hours = Math.floor(s/3600);
  const text = String(Math.floor(s/60) % 60).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  return hours ? hours + ':' + text : text;
}
/** 0% and 100% are reserved for exact outcomes, even at very high volumes. */
export function percent(part: number, whole: number): string {
  if (!whole || !part) return '0%';
  if (part === whole) return '100%';
  const rate = 100*part/whole;
  return (rate < 0.01 ? '<0.01' : rate > 99.99 ? '>99.99' : String(Number(rate.toFixed(2)))) + '%';
}

// Style names combine with spaces: "b rd" is bold red.
const sgr: Record<string,string> = {b:'1', dim:'2', bd:'90', ti:'1', cy:'36', gr:'32', ye:'33', rd:'31', mg:'35', bl:'34',
  sel:'1;7', key:'7', inv:'1;7'};

export class Canvas {
  private readonly grid: [string,string][][];
  constructor(readonly width: number, readonly height: number, readonly look: Look = plainLook) {
    this.grid = Array.from({length:height}, () => Array.from({length:width}, (): [string,string] => [' ', '']));
  }
  /** Write sanitized text, clipped at the right edge. Returns the column after it. */
  put(x: number, y: number, value: unknown, style = ''): number {
    const row = this.grid[y];
    const text = transliterate(safe(value), this.look);
    const clusters = ascii.test(text) ? text : [...graphemes.segment(text)].map(item => item.segment);
    for (const cluster of clusters) {
      const size = cells(cluster);
      if (!size) { if (row && x > 0 && x <= this.width) row[x-1][0] += cluster; continue; }
      if (row && x >= 0 && x + size <= this.width) {
        row[x] = [cluster, style];
        for (let i = 1; i < size; i++) row[x+i] = ['', style];
      }
      x += size;
    }
    return x;
  }
  right(x: number, y: number, value: unknown, style = ''): void {
    const text = safe(value);
    this.put(x - width(text), y, text, style);
  }
  segments(x: number, y: number, ...parts: ([unknown,string]|string)[]): number {
    for (const part of parts) x = typeof part === 'string' ? this.put(x, y, part) : this.put(x, y, part[0], part[1]);
    return x;
  }
  fill(y: number, style: string): void { this.put(0, y, ' '.repeat(this.width), style); }
  box(x: number, y: number, w: number, h: number, title = '', note = '', style = 'bd'): void {
    if (w < 2 || h < 2) return;
    this.put(x, y, '╭' + '─'.repeat(w-2) + '╮', style);
    this.put(x, y+h-1, '╰' + '─'.repeat(w-2) + '╯', style);
    for (let j = y+1; j < y+h-1; j++) { this.put(x, j, '│', style); this.put(x+w-1, j, '│', style); }
    if (title) this.put(x+2, y, ' ' + fit(title, w-6) + ' ', 'ti');
    const room = w - 6 - (title ? width(title) + 2 : 0);
    if (note && room > 1) this.right(x+w-2, y, ' ' + fit(note, room) + ' ', 'dim');
  }
  lines(): string[] { return this.grid.map(row => row.map(cell => cell[0]).join('').trimEnd()); }
  /** The same rows with colour, when the terminal supports it. */
  painted(): string[] {
    if (!this.look.color) return this.lines();
    return this.grid.map(row => {
      let line = '', text = '', current = '';
      const flush = () => {
        if (!text) return;
        const codes = current.split(' ').map(name => sgr[name]).filter(Boolean).join(';');
        line += codes ? `\x1b[${codes}m${text}\x1b[0m` : text;
        text = '';
      };
      let end = row.length;
      while (end && row[end-1][0] === ' ' && !/sel|key|inv/.test(row[end-1][1])) end--;
      for (let i = 0; i < end; i++) {
        const [ch, style] = row[i];
        if (style !== current) { flush(); current = style; }
        text += ch;
      }
      flush();
      return line;
    });
  }
}

export type Values = readonly (number|null)[];
/** Stretch or compress a series to n columns. Compressing keeps the largest measured value. */
export function resample(values: Values, n: number): (number|null)[] {
  return Array.from({length:n}, (_, i) => {
    if (!values.length) return null;
    const from = Math.floor(i*values.length/n), to = Math.max(from+1, Math.floor((i+1)*values.length/n));
    let found: number|null = null;
    for (let k = from; k < to && k < values.length; k++) { const v = values[k]; if (v !== null && (found === null || v > found)) found = v; }
    return found;
  });
}
export function scaleTop(value: number): number {
  if (!(value > 0)) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  for (const factor of [1, 2, 3, 4, 5, 6, 8, 10]) if (factor*magnitude >= value) return Math.max(1, factor*magnitude);
  return value;
}
export const peak = (...series: Values[]) => series.reduce((top, values) => values.reduce<number>((m, v) => v !== null && v > m ? v : m, top), 0);

const eighths = ' ▁▂▃▄▅▆▇█';
/** One row, one cell per value. Zero draws the baseline; a missing value draws nothing. */
export function spark(values: Values, w: number, look: Look = plainLook, top = peak(values)): string {
  const marks = look.unicode ? eighths : ' _.:-=+*#';
  return resample(values, w).map(v => v === null ? ' ' : marks[Math.max(1, Math.min(8, Math.round(v/(top||1)*8)))]).join('');
}
export function hbar(value: number, top: number, w: number, look: Look = plainLook): string {
  let units = top > 0 ? Math.round(value/top*w*8) : 0;
  if (value > 0) units = Math.max(1, units);
  units = Math.min(units, w*8);
  if (!look.unicode) return '#'.repeat(value > 0 ? Math.max(1, Math.round(units/8)) : 0);
  return '█'.repeat(Math.floor(units/8)) + (units % 8 ? ' ▏▎▍▌▋▊▉'[units % 8] : '');
}

export interface Layer { values: Values; style: string; fill?: boolean; mark?: string }
/** Stacked columns, bottom first. Half-row steps without Unicode. */
export function stackedColumns(c: Canvas, x: number, y: number, w: number, h: number, layers: readonly Layer[], top?: number): number {
  const sampled = layers.map(layer => resample(layer.values, w));
  const totals = Array.from({length:w}, (_, i) => sampled.reduce((sum, values) => sum + (values[i] ?? 0), 0));
  const scale = top ?? scaleTop(Math.max(1, ...totals));
  for (let i = 0; i < w; i++) {
    if (!(totals[i] > 0)) continue;
    let dominant = 0;
    for (let k = 1; k < layers.length; k++) if ((sampled[k][i] ?? 0) > (sampled[dominant][i] ?? 0)) dominant = k;
    const level = Math.max(1, Math.min(h*8, Math.round(totals[i]/scale*h*8)));
    const {style, mark = '#'} = layers[dominant];
    for (let r = 0; r < h; r++) {
      const v = Math.max(0, Math.min(8, level - r*8));
      if (v) c.put(x+i, y+h-1-r, c.look.unicode ? eighths[v] : v >= 4 || r === 0 ? mark : '.', style);
    }
  }
  return scale;
}

// Braille cells hold 2×4 dots.
const dots = [[0x01, 0x08], [0x02, 0x10], [0x04, 0x20], [0x40, 0x80]];
/** Plot series as lines (or filled areas) in a w×h cell region. */
export function plot(c: Canvas, x: number, y: number, w: number, h: number, layers: readonly Layer[], top: number): void {
  if (w < 1 || h < 1) return;
  if (!c.look.unicode) {
    for (const {values, style, fill, mark = '*'} of layers) {
      let previous: number|null = null;
      resample(values, w).forEach((v, i) => {
        if (v === null) { previous = null; return; }
        const row = h-1 - Math.max(0, Math.min(h-1, Math.round(v/top*(h-1))));
        const [from, to] = fill ? [row, h-1] : previous === null ? [row, row] : [Math.min(row, previous+1), Math.max(row, previous-1)];
        for (let r = from; r <= to; r++) c.put(x+i, y+r, fill ? '#' : mark, style);
        previous = row;
      });
    }
    return;
  }
  const painted = new Map<string,{bits:number; style:string; cx:number; cy:number}>();
  for (const {values, style, fill} of layers) {
    let previous: number|null = null;
    resample(values, w*2).forEach((v, i) => {
      if (v === null) { previous = null; return; }
      const row = h*4-1 - Math.max(0, Math.min(h*4-1, Math.round(v/top*(h*4-1))));
      const [from, to] = fill ? [row, h*4-1] : previous === null ? [row, row] : [Math.min(row, previous+1), Math.max(row, previous-1)];
      for (let r = from; r <= to; r++) {
        const cx = i >> 1, cy = r >> 2, key = cx + ':' + cy;
        const cell = painted.get(key) ?? {bits:0, style, cx, cy};
        cell.bits |= dots[r % 4][i % 2];
        cell.style = style;
        painted.set(key, cell);
      }
      previous = row;
    });
  }
  for (const {bits, style, cx, cy} of painted.values()) c.put(x+cx, y+cy, String.fromCharCode(0x2800 + bits), style);
}

export interface ChartOptions {
  title: string; note?: string; layers: readonly Layer[]; style?: string; top?: number;
  /** Seconds covered by the x axis. Omit for a chart without an axis row. */
  span?: number;
  /** Run time of the left edge of the axis. */
  from?: number;
}
/** A bordered chart with a y scale and, given a span, a time axis. */
export function chart(c: Canvas, x: number, y: number, w: number, h: number, {title, note = '', layers, style = 'bd', top, span, from}: ChartOptions): void {
  c.box(x, y, w, h, title, note, style);
  const scale = top ?? scaleTop(peak(...layers.map(layer => layer.values)));
  const labels = num(scale).length, plotX = x + labels + 3, plotW = w - labels - 4;
  const plotH = h - 2 - (span === undefined ? 0 : 1);
  if (plotW < 4 || plotH < 1) return;
  for (let row = 0; row < plotH; row++) c.put(plotX-1, y+1+row, '│', 'bd');
  const ticks: [number,number][] = plotH > 1 ? [[0, scale], [plotH-1, 0]] : [[0, scale]];
  if (plotH > 4 && (plotH-1) % 2 === 0 && scale % 2 === 0) ticks.push([(plotH-1)/2, scale/2]);
  for (const [row, value] of ticks) { c.right(plotX-1, y+1+row, num(value), 'dim'); c.put(plotX-1, y+1+row, '┤', 'bd'); }
  plot(c, plotX, y+1, plotW, plotH, layers, scale);
  if (span !== undefined) timeAxis(c, plotX, y+h-2, plotW, span, from);
}
export function timeAxis(c: Canvas, x: number, y: number, w: number, span: number, from = 0): void {
  const label = clock(from+span).length;
  const count = Math.max(1, Math.min(5, Math.floor(w/(label+4)), Math.max(1, Math.floor(span))));
  for (let k = 0; k <= count; k++) c.put(x + Math.round(k*(w-label)/count), y, clock(from+span*k/count), 'dim');
}
/** How many dot columns a chart of this width and scale draws: the most data points worth computing. */
export const plotColumns = (w: number) => Math.max(8, (w - 8)*2);

export interface Column { head: string; width: number; left?: boolean; priority: number }
/** Choose the columns that fit, most important first, keeping their authored order. */
export function fitColumns<T extends Column>(columns: readonly T[], room: number): T[] {
  const chosen = new Set<T>();
  let used = 0;
  for (const column of [...columns].sort((a, b) => a.priority - b.priority)) {
    if (used + column.width + 1 > room + 1) continue;
    chosen.add(column);
    used += column.width + 1;
  }
  return columns.filter(column => chosen.has(column));
}
export function tableRow<T extends Column>(c: Canvas, x: number, y: number, columns: readonly T[], value: (column: T) => [string,string]|string): void {
  for (const column of columns) {
    const cell = value(column), [text, style] = typeof cell === 'string' ? [cell, ''] : cell;
    c.put(x, y, pad(text, column.width, !column.left), style);
    x += column.width + 1;
  }
}

/** Key hints. Wraps onto further rows rather than dropping a key. */
export function keyRows(keys: readonly (readonly [string,string])[], columns: number): (readonly [string,string])[][] {
  const rows: (readonly [string,string])[][] = [[]];
  let used = 0;
  for (const key of keys) {
    const size = width(key[0]) + width(key[1]) + 3;
    if (used + size > columns && rows.at(-1)!.length) { rows.push([]); used = 0; }
    rows.at(-1)!.push(key);
    used += size;
  }
  return rows;
}
export function keyBar(c: Canvas, y: number, rows: readonly (readonly (readonly [string,string])[])[]): void {
  rows.forEach((keys, i) => {
    let x = 0;
    for (const [key, label] of keys) x = c.segments(x, y+i, [key, 'key'], ' ', [label, 'dim'], '  ');
  });
}
