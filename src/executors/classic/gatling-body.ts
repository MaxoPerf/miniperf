import { constants } from 'node:fs';
import {fetch} from '../../fetch.js';
import { open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, resolve } from 'node:path';
import { isObject } from '../../plan.js';

export interface GatlingBodyFiles {
  enabled: boolean;
  resources: string;
  searchPaths: readonly string[];
  signal: AbortSignal;
}

// In explicit file-reading mode, follow the shared HTTP parser’s inline precedence.
// Empty lists and mappings, like empty strings and zero, fall back to the file.
export function needsBodyFile(body: unknown, file: unknown) {
  if (!file) return false;
  if (Array.isArray(body)) return body.length === 0;
  if (isObject(body)) return Object.keys(body).length === 0;
  return !body;
}

async function bodyBytes(name: string, inputs: GatlingBodyFiles) {
  inputs.signal.throwIfAborted();
  if (/^https?:\/\//i.test(name)) {
    const signal = AbortSignal.any([inputs.signal,AbortSignal.timeout(30_000)]);
    const response = await fetch(name,{signal});
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Gatling body-file download returned HTTP ${response.status}`);
    }
    return response.arrayBuffer();
  }
  const expanded = name === '~' || name.startsWith('~/') ? resolve(homedir(),name.slice(2)) : name;
  const paths = isAbsolute(expanded) ? [expanded] : inputs.searchPaths.map(dir => resolve(dir,expanded));
  for (const path of new Set(paths)) {
    const file = await open(path,constants.O_RDONLY | constants.O_NONBLOCK).catch(error => {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      return undefined;
    });
    if (!file) continue;
    try {
      if (!(await file.stat()).isFile()) throw new Error('Gatling body-file must be a regular file');
      return await file.readFile({signal:inputs.signal});
    } finally { await file.close(); }
  }
  throw new Error(`Gatling body-file not found: ${name}`);
}

export async function readGatlingBody(name: unknown, inputs: GatlingBodyFiles) {
  if (typeof name !== 'string') throw new Error('Gatling body-file requires a file path or HTTP URL');
  const bytes = await bodyBytes(name,inputs);
  try {
    // Match Python text mode, including universal newlines and a literal UTF-8 BOM.
    return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes).replace(/\r\n?/g,'\n');
  } catch { throw new Error('Gatling body-file must contain valid UTF-8 text'); }
}
