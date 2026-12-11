import { readFile, stat } from 'node:fs/promises';
import { redactResultText } from '../../ldjson.js';
import { isObject } from '../../plan.js';
import type { FunctionalCase } from './readers.js';

export type SeleniumResult = FunctionalCase & {started: number; ended: number};

export async function readSeleniumTransactions(path: string, labels: string[], successfulExit: boolean): Promise<SeleniumResult[]> {
  if ((await stat(path)).size > 16 * 1024 * 1024) throw new Error('Selenium transaction report exceeds processing budget');
  const text = await readFile(path, 'utf8');
  const lines = text.split('\n');
  // The writer flushes one newline-terminated record per completed transaction.
  const tail = lines.pop();
  if (successfulExit && (tail || lines.length !== labels.length)) throw new Error('Incomplete Selenium transaction report');
  return lines.map((line, index) => {
    const row: unknown = JSON.parse(line);
    if (!isObject(row) || index >= labels.length || row.index !== index ||
        typeof row.label !== 'string' || !row.label || row.label === 'COMBINED' ||
        (!labels[index].includes('${') && row.label !== labels[index]) ||
        typeof row.start !== 'number' || !Number.isFinite(row.start) || row.start <= 0 ||
        typeof row.end !== 'number' || !Number.isFinite(row.end) || row.end < row.start ||
        typeof row.elapsed !== 'number' || !Number.isFinite(row.elapsed) || row.elapsed < 0 ||
        typeof row.assertion !== 'boolean' || !(row.error === null || typeof row.error === 'string') ||
        (row.error === null && row.assertion) || (successfulExit && row.error !== null)) {
      throw new Error('Invalid Selenium transaction report');
    }
    return {
      label: redactResultText(row.label), timestampMs: Math.floor(row.start), started: row.start, ended: row.end,
      elapsedMs: row.elapsed, status: row.error === null ? 'passed' : 'failed',
      ...(row.error === null ? {} : {message: row.error, failureKind: row.assertion ? 'assertion' : 'unknown'}),
    };
  });
}

// CDP wallTime belongs to the initiating request, even if its response completes in a later transaction.
export function seleniumRequestLabel(results: SeleniumResult[], wallTimeMs: number): string | null {
  return results.find(row => row.started <= wallTimeMs && wallTimeMs < row.ended)?.label ?? null;
}
