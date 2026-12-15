import { constants, createWriteStream } from 'node:fs';
import { open } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { mapping } from '../../plan.js';

export const sessionKey = /^[A-Za-z_][A-Za-z0-9_]*$/;
export interface GatlingFeeder { resource: string; delimiter: string; loop: boolean; columns: string[] }

// The native CSV parser owns record quoting and width semantics. Inspect only the declared
// session columns in the immutable snapshot; in particular, short unused records are valid.
async function snapshotCsv(file: import('node:fs/promises').FileHandle, target: string, separator: string, signal: AbortSignal) {
  await pipeline(file.createReadStream(),createWriteStream(target,{flags:'wx',mode:0o600}),{signal});
  const staged = await open(target,'r');
  try {
    const {size} = await staged.stat();
    const prefix = Buffer.alloc(Math.min(size,65536));
    const {bytesRead} = await staged.read(prefix,0,prefix.length,0);
    const text = prefix.toString('utf8',0,bytesRead);
    const columns = new Set<string>();
    let cell = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
      const char = text[i];
      if (char === '"') {
        if (quoted && text[i + 1] === '"') { cell += '"'; i++; }
        else quoted = !quoted;
      } else if (!quoted && (char === separator || char === '\n' || char === '\r')) {
        // Unused columns can have arbitrary native header names.
        if (sessionKey.test(cell)) columns.add(cell);
        cell = '';
        if (char !== separator) {
          if (size === bytesRead && !text.slice(i + 1).replace(/[\r\n]/g,''))
            throw new Error('Gatling data source has no data rows');
          return [...columns];
        }
      } else cell += char;
    }
    if (size > bytesRead) throw new Error('Gatling data source header exceeds 64 KiB');
    throw new Error(quoted ? 'Unclosed quote in Gatling data source header' : 'Gatling data source has no data rows');
  } finally { await staged.close(); }
}

export async function stageGatlingFeeders(input: unknown, project: string, resources: string, signal: AbortSignal): Promise<GatlingFeeder[]> {
  if (input === undefined) return [];
  if (!Array.isArray(input)) throw new Error('Gatling data-sources must be a list');
  const feeders: GatlingFeeder[] = [];
  for (const [index,item] of input.entries()) {
    const source: Record<string,unknown> = typeof item === 'string' ? {path:item} : mapping(item,'Gatling data source');
    const unknown = Object.keys(source).filter(key=>!['path','delimiter','loop'].includes(key));
    if (unknown.length) throw new Error(`Unsupported Gatling data source options: ${unknown.join(', ')}`);
    if (typeof source.path !== 'string' || !source.path || /^[a-z][a-z\d+.-]*:\/\//i.test(source.path))
      throw new Error('Gatling data source requires a local file path');
    let delimiter = source.delimiter ?? ',';
    if (delimiter === '\\t' || (typeof delimiter === 'string' && delimiter.toLowerCase() === 'tab')) delimiter = '\t';
    if (typeof delimiter !== 'string' || delimiter.length !== 1 || /["\r\n\0\uD800-\uDFFF]/u.test(delimiter))
      throw new Error('Gatling data source delimiter must be a single separator character');
    const loop = source.loop ?? true;
    if (typeof loop !== 'boolean') throw new Error('Gatling data source loop must be a boolean');
    const resource = `miniperf-data-${index}.csv`;
    const snapshot = join(resources,resource);
    const file = await open(resolve(project,source.path),constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      if (!(await file.stat()).isFile()) throw new Error(`Gatling data source must be a regular file: ${source.path}`);
      const columns = await snapshotCsv(file,snapshot,delimiter,signal);
      feeders.push({resource,delimiter,loop,columns});
    } finally { await file.close(); }
  }
  return feeders;
}
