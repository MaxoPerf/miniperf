import { readFile, stat } from 'node:fs/promises';
import { stripVTControlCharacters } from 'node:util';
import { redactEvidenceText } from '../../evidence.js';
import { redactResultText } from '../../ldjson.js';
import { isObject } from '../../plan.js';
import type { FunctionalCase } from './readers.js';

export type SeleniumResult = FunctionalCase & {started: number; ended: number};

const limit = 16 * 1024 * 1024;
const safe = (text: string) => redactResultText(redactEvidenceText(stripVTControlCharacters(text)))
  .replace(/[\x00-\x1f\x7f-\x9f]/g, ' ');

export async function readSeleniumTransactions(path: string, labels: string[], successfulExit: boolean): Promise<SeleniumResult[]> {
  if ((await stat(path)).size > limit) throw new Error('Selenium transaction report exceeds processing budget');
  return [...parseSeleniumTransactions(await readFile(path), {labels, successfulExit})];
}

// Each completed transaction is flushed with a newline. Only a known failed
// live worker can leave an interrupted tail that is safe to discard.
export function* parseSeleniumTransactions(data: Buffer, live?: {labels: string[]; successfulExit: boolean}, first = 0): Iterable<SeleniumResult> {
  if (data.length > limit) throw new Error('Selenium transaction report exceeds processing budget');
  const decoder = new TextDecoder('utf-8', {fatal:true});
  let index = first;
  for (let offset = 0; offset < data.length;) {
    const end = data.indexOf(10, offset);
    if (end < 0) {
      if (live && !live.successfulExit) break;
      throw new Error('Incomplete Selenium transaction report');
    }
    let row: unknown;
    try {
      row = JSON.parse(decoder.decode(data.subarray(offset, end)));
    } catch { throw new Error('Invalid Selenium transaction JSON on line ' + (index + 1)); }
    offset = end + 1;
    if (!isObject(row) || Object.keys(row).length !== 7 || row.index !== index ||
        typeof row.label !== 'string' || row.label.length > 8192 ||
        (live && (index >= live.labels.length || (!live.labels[index].includes('${') && row.label !== live.labels[index]))) ||
        typeof row.start !== 'number' || !Number.isSafeInteger(Math.floor(row.start)) || row.start <= 0 ||
        typeof row.end !== 'number' || !Number.isSafeInteger(Math.floor(row.end)) || row.end < row.start ||
        typeof row.elapsed !== 'number' || !Number.isSafeInteger(Math.floor(row.elapsed)) || row.elapsed < 0 ||
        typeof row.assertion !== 'boolean' || !(row.error === null || typeof row.error === 'string') ||
        (row.error === null ? row.assertion : live?.successfulExit || !row.error.trim() || row.error.length > 8192)) {
      throw new Error('Invalid Selenium transaction report');
    }
    const label = safe(row.label);
    if (!label.trim() || label === 'COMBINED') throw new Error('Invalid Selenium transaction label');
    // Wall time and monotonic elapsed time are measured independently by Selenium.
    yield {
      label, timestampMs: Math.floor(row.start), started: row.start, ended: row.end,
      elapsedMs: row.elapsed, status: row.error === null ? 'passed' : 'failed',
      ...(row.error === null ? {} : {message: safe(row.error), failureKind: row.assertion ? 'assertion' : 'unknown'}),
    };
    index++;
  }
  if ((!live && !index) || (live?.successfulExit && index !== live.labels.length))
    throw new Error('Incomplete Selenium transaction report');
}

// CDP wallTime belongs to the initiating request, even if its response completes in a later transaction.
export function seleniumRequestLabel(results: SeleniumResult[], wallTimeMs: number): string | null {
  return results.find(row => row.started <= wallTimeMs && wallTimeMs < row.ended)?.label ?? null;
}
