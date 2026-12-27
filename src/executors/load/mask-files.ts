import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, readdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { LifecycleContext } from '@maxoperf/miniperf-sdk';
import { MASK, redactValues, secretPattern } from '../../result-profile.js';

/** The file in pieces, masked. A piece ends before any text that the next one could turn into a (longer) secret. */
async function* masked(path: string, values: readonly string[], size: number): AsyncGenerator<{ text: string; found: boolean }> {
  const secret = secretPattern(values, true);
  // The longest spelling of one character has 12, and a line feed can have a carriage return before it.
  const longest = 24 * Math.max(...values.map(value => value.length));
  let rest = '';
  // One character per byte keeps every other byte as it is.
  for await (const chunk of createReadStream(path, { encoding: 'latin1', highWaterMark: size })) {
    const raw = rest + chunk;
    let end = Math.max(0, raw.length - longest + 1);
    for (const match of raw.matchAll(secret)) {
      if (match.index >= end) break;
      end = Math.max(end, match.index + match[0].length);
    }
    const piece = raw.slice(0, end), text = piece.replace(secret, MASK);
    rest = raw.slice(end);
    yield { text, found: text !== piece };
  }
  const text = rest.replace(secret, MASK);
  yield { text, found: text !== rest };
}

/**
 * Hides the secrets named in MINIPERF_REDACT_ENV, in every spelling, in the files that an engine leaves behind.
 * Call it after the engine has ended and its files were read. Files can be many gigabytes, so none is read whole.
 * A file or folder that fails does not keep the others from being masked. The first failure is thrown at the end.
 */
export async function maskFiles(directory: string, values: readonly string[] = redactValues(), size = 1024 * 1024): Promise<void> {
  if (!values.length || !directory) return;
  const failures: unknown[] = [];
  const failed = (error: NodeJS.ErrnoException) => { if (error?.code !== 'ENOENT') failures.push(error); };
  for (const entry of await readdir(directory, { withFileTypes: true }).catch(error => { failed(error); return []; })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) await maskFiles(path, values, size).catch(failed);
    else if (entry.isFile()) await maskFile(path, values, size).catch(failed);
  }
  if (failures.length) throw failures[0];
}

async function maskFile(path: string, values: readonly string[], size: number): Promise<void> {
  let found = false;
  for await (const piece of masked(path, values, size)) if ((found = piece.found)) break;
  if (!found) return;
  const temporary = `${path}.${randomUUID()}.masking`, file = await open(temporary, 'wx', (await stat(path)).mode);
  try {
    for await (const { text } of masked(path, values, size)) await file.writeFile(text, 'latin1');
    await file.close();
    await rename(temporary, path);
  } catch (error) {
    await file.close().catch(() => {});
    await rm(temporary, { force: true });
    throw error;
  }
}

/** Masks the engine's own folder once its last results were read. */
export function masksItsFiles<T extends { postProcess(context: LifecycleContext): Promise<void> }>(engine: T, directory: () => string): T {
  const finish = engine.postProcess.bind(engine);
  engine.postProcess = async context => { try { await finish(context); } finally { await maskFiles(directory()); } };
  return engine;
}
