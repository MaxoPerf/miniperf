// `check` problems with the source line, a caret and, where one is certain, a fix.
import {Canvas, safe, type Look} from './chart.js';

export interface Problem {line: number; column: number; message: string; file?: string}

const required = /^(.*?) must have required property '([^']+)'$/;

/** A step that matches no step type fails every alternative: say that once, with the choices. */
export function collapse(found: readonly Problem[]): Problem[] {
  const places = new Map<string, Problem[]>();
  for (const item of found) {
    const key = item.file + ':' + item.line + ':' + item.column;
    places.set(key, [...places.get(key) ?? [], item]);
  }
  return [...places.values()].flatMap(items => {
    const choices = items.map(item => required.exec(item.message)).filter(match => match !== null);
    if (choices.length < 3) return items;
    const path = choices[0]![1];
    // A strict alternative can also reject the misspelled step at this same caret.
    const extra = items.find(item => item.message.startsWith('Unknown key '));
    const prefix = extra ? extra.message + '. ' : '';
    return [{...items[0]!, message:`${prefix}${path} needs one of: ${choices.map(match => match[2]).join(', ')}`},
      ...items.filter(item => item !== extra && !required.test(item.message) && !item.message.startsWith(path + ' must be '))];
  }).sort((a, b) => a.line - b.line || a.column - b.column);
}

// One edit or swapped pair away, such as "lable" for "label", "goo" for "go" or "reqest" for "request".
export function near(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i) ||
    a.length === b.length && a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
}

const WIDTH = 120;

/** Keep location and message readable in 120 columns: a long path takes its own line, the message wraps under it (a `needs one of:` list does not). */
export function locate(place: string, message: string): string {
  const safePlace = safe(place);
  if ([...safePlace].length + 1 + [...message].length <= WIDTH) return `${safePlace} ${message}`;
  // The list of step types stays one line, as before: wrapped it would bury a one-typo report and break grep and the did-you-mean.
  if (message.includes(' needs one of: ')) return `${safePlace}\n  ${message}`;
  const rows: string[] = [];
  let row = '';
  for (const word of message.split(' ')) {
    if (row && [...row].length + 1 + [...word].length > WIDTH - 2) { rows.push(row); row = word; }
    else row = row ? `${row} ${word}` : word;
  }
  if (row) rows.push(row);
  return [safePlace, ...rows.map(part => '  ' + part)].join('\n');
}

export function checkReport(file: string, source: string, found: readonly Problem[], look: Look, kind = 'problem'): string {
  const lines = source.split(/\r?\n/);
  const paint = (text: string, style: string) => {
    const canvas = new Canvas(Math.max(1, [...text].length * 2), 1, look);
    canvas.put(0, 0, text, style);
    return canvas.painted()[0]!;
  };
  const problems = collapse(found);
  let out = paint(`${look.unicode ? '✗ ' : ''}${problems.length} ${kind}${problems.length === 1 ? '' : 's'} in ${file}`, kind === 'problem' ? 'b rd' : 'b ye') + '\n';
  for (const item of problems) {
    out += '\n' + locate(`${item.file ?? file}:${item.line}:${item.column}`, safe(item.message)) + '\n';
    // Only the project source is at hand.
    if (item.file) continue;
    for (let n = Math.max(1, item.line - 1); n <= Math.min(lines.length, item.line + 1); n++) {
      out += paint(`${String(n).padStart(5)} ${look.unicode ? '│' : '|'} ${lines[n-1]}`, n === item.line ? '' : 'dim') + '\n';
      if (n !== item.line) continue;
      const key = /^[\w-]+(?=\s*:)/.exec(lines[n-1]!.slice(item.column - 1))?.[0];
      out += paint(`${' '.repeat(5)} ${look.unicode ? '│' : '|'} ${' '.repeat(item.column - 1)}${'^'.repeat(key?.length ?? 1)}`, 'b ye') + '\n';
      const fix = key && item.message.split('needs one of: ')[1]?.split(', ').find(choice => near(key, choice));
      if (fix) out += paint(`        did you mean "${fix}"?`, 'ye') + '\n';
    }
  }
  return out + '\n' + paint('--json prints the diagnostics as one object.', 'dim') + '\n';
}
