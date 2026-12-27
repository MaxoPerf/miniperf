import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {homedir} from 'node:os';
import {isAbsolute, resolve} from 'node:path';
import type {LifecycleContext, LifecycleInstance} from '@maxoperf/miniperf-sdk';
import {parseCsvRows} from '../../csv.js';
import {isObject} from '../../plan.js';
import {sniffCsvDelimiter} from '../load/jmeter-csv.js';

export type FeederRow = {variables: Record<string,string>; iteration: number; missingPath?:string};
type Source = {fields: string[]; records: string[][]; loop: boolean};
type FeederOptions = {projectDir: string; searchPaths: readonly string[]; functionalMode: boolean; advance?: (before: number) => Promise<void>};

class MissingSource extends Error {
  constructor(readonly path:string) { super('Selenium data source file not found'); }
}

async function readLocalFile(name: string, options: FeederOptions) {
  const local = name.startsWith('~/') ? resolve(homedir(),name.slice(2)) : name;
  const paths = isAbsolute(local) ? [local] :
    [process.cwd(),options.projectDir,...options.searchPaths].map(dir => resolve(dir,local));
  for (const path of new Set(paths)) {
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK).catch(error => {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      return undefined;
    });
    if (!file) continue;
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > 16 * 1024 * 1024) throw new Error('Selenium data source requires a regular file of at most 16 MiB');
      return await file.readFile();
    } finally { await file.close(); }
  }
  throw new MissingSource(paths[0]);
}

async function source(input: unknown, options: FeederOptions): Promise<Source> {
  let spec = typeof input === 'string' ? {path:input} : input;
  if (isObject(spec) && ('recycle' in spec || 'stop-thread-at-eof' in spec)) {
    const {recycle, 'stop-thread-at-eof': stop, ...csv} = spec;
    const flag = (value: unknown) => {
      if (value === undefined || typeof value === 'boolean') return value;
      if (value === 'True' || value === 'False') return value === 'True';
      throw new Error('Invalid Selenium CSV exhaustion option');
    };
    const loop = flag(recycle) ?? csv.loop ?? (flag(stop) === true ? false : undefined);
    if (csv.loop !== undefined && csv.loop !== loop) throw new Error('Conflicting Selenium CSV loop settings');
    spec = {...csv, loop};
  }
  if (!isObject(spec) || typeof spec.path !== 'string' || !spec.path || /^[a-z][a-z0-9+.-]*:\/\//i.test(spec.path) ||
      Object.keys(spec).some(k => !['path','variable-names','delimiter','quoted','loop','encoding'].includes(k)))
    throw new Error('Invalid local Selenium data source');
  for (const key of ['quoted','loop'])
    if (spec[key] !== undefined && typeof spec[key] !== 'boolean') throw new Error(`Invalid Selenium data source ${key}`);
  const fieldNames = spec['variable-names'];
  if (fieldNames !== undefined && (typeof fieldNames !== 'string' || !fieldNames)) throw new Error('Invalid Selenium variable-names');
  if (spec.encoding !== undefined && typeof spec.encoding !== 'string') throw new Error('Invalid Selenium data source encoding');
  const bytes = await readLocalFile(spec.path,options);
  let text: string;
  try {
    const encoding = String(spec.encoding ?? (bytes[0]===0xff && bytes[1]===0xfe ? 'utf-16le' : bytes[0]===0xfe && bytes[1]===0xff ? 'utf-16be' : 'utf-8'));
    text = /^(latin-?1|iso-8859-1)$/i.test(encoding) ? bytes.toString('latin1') : new TextDecoder(encoding,{fatal:true}).decode(bytes);
  } catch { throw new Error('Invalid Selenium data source encoding or file content'); }
  text = text.replace(/\r\n?/g,'\n');
  const delimiter = typeof spec.delimiter === 'string' && ['tab','\\t'].includes(spec.delimiter.toLowerCase()) ?
    '\t' : (spec.delimiter ?? sniffCsvDelimiter(text.slice(0,4096)));
  if (typeof delimiter !== 'string' || delimiter.length !== 1 || delimiter === '\n') throw new Error('Invalid Selenium data source delimiter');
  const quoted = typeof spec.quoted === 'boolean' ? spec.quoted : spec.encoding === undefined && /["']\w+["'].["']\w+["']/.test(text.split('\n',1)[0]);
  const records = parseCsvRows(text,true,'Selenium data source',{delimiter,quoting:quoted,skipBlankLines:true});
  const fields = typeof fieldNames === 'string' ? fieldNames.split(',') : records.shift() ?? [];
  if (fields.some(k => !k) || new Set(fields).size !== fields.length || records.some(row => row.length !== fields.length))
    throw new Error('Selenium data source requires consistent columns and unique field names');
  return {fields,records,loop:typeof spec.loop === 'boolean' ? spec.loop : !options.functionalMode};
}

export async function seleniumDataRows(input: unknown, options: FeederOptions) {
  if (!Array.isArray(input) || !input.length) throw new Error('Selenium data-sources must be a nonempty list');
  const sources = await Promise.all(input.map(spec => source(spec,options)));
  return (worker: number, iteration: number, concurrency: number): FeederRow | undefined => {
    const index = worker + iteration * concurrency;
    const entries: [string,string][] = [];
    for (const data of sources) {
      const row = data.records[data.loop ? index % data.records.length : index];
      if (!row) return undefined;
      for (const [i,key] of data.fields.entries()) entries.push([key,row[i]]);
    }
    return {variables:Object.fromEntries(entries),iteration};
  };
}

type Worker = {index:number; iteration:number; due?:number; child?:LifecycleInstance; startedAt?:number; joinedAt?:number; leftAt?:number};
export type SeleniumLoad = {concurrency:number; iterations:number; holdMs:number; rampMs:number};

/** Repeats a journey per user. Without data sources every row is empty. */
export function seleniumFeederRun(input:unknown, options:FeederOptions, {concurrency,iterations,holdMs,rampMs}:SeleniumLoad,
  create:(row:FeederRow, context:LifecycleContext)=>Promise<LifecycleInstance>):LifecycleInstance {
  const workers:Worker[] = [];
  let rows: Awaited<ReturnType<typeof seleniumDataRows>>;
  let firstFailure: unknown;
  let missing:MissingSource|undefined;
  let deadline = Infinity;
  async function loadRows() {
    if (input === undefined) { rows = (_worker,iteration) => ({variables:{},iteration}); return; }
    try { rows = await seleniumDataRows(input,options); missing = undefined; }
    catch (error) {
      if (!(error instanceof MissingSource)) throw error;
      missing = error;
      rows = (_worker,iteration) => ({variables:{},iteration,missingPath:error.path});
    }
  }
  async function start(worker:Worker, ctx:LifecycleContext) {
    worker.leftAt = Date.now();
    if (worker.iteration >= iterations || ctx.signal.aborted || Date.now() >= deadline) return;
    if (missing) await loadRows();
    const row = rows(worker.index,worker.iteration,concurrency);
    if (!row) return;
    worker.child = await create(row,ctx);
    worker.startedAt = Date.now();
    worker.joinedAt ??= worker.startedAt;
    worker.leftAt = undefined;
    await worker.child.prepare?.(ctx);
    await worker.child.startup?.(ctx);
  }
  async function finish(worker:Worker, ctx:LifecycleContext) {
    const child = worker.child;
    if (!child) return;
    try { await child.shutdown?.(ctx); }
    finally { await child.postProcess?.(ctx); worker.child = undefined; }
  }
  async function each(operation:(worker:Worker)=>Promise<void>) {
    const statuses = await Promise.allSettled(workers.map(operation));
    for (const status of statuses) if (status.status === 'rejected') throw status.reason;
  }
  // A sample is reported after its journey ends. Count the users present in the second it belongs to.
  const present = (w: Worker, at: number) => w.joinedAt !== undefined && w.joinedAt < at + 1000 && !(w.leftAt! < at);
  const counted = (outer: LifecycleContext): LifecycleContext => ({...outer, emit: event => outer.emit(event.sampleKind ?
    {...event, concurrency: Math.max(1, workers.filter(w => present(w, Number(event.timestampMs))).length), partitionId: 'users'} : event)});
  return {
    async prepare() {
      await loadRows();
      for (let index=0; index<concurrency && rows(index,0,concurrency); index++) workers.push({index,iteration:0});
    },
    async startup(ctx) {
      if (!workers.length) throw new Error('Selenium data sources exhausted before the first browser journey');
      const began = Date.now();
      // As with other timed runs, the hold period follows the ramp.
      if (holdMs) deadline = began + rampMs + holdMs;
      for (const worker of workers) if (rampMs && worker.index) worker.due = began + rampMs * worker.index / concurrency;
      try { await each(async worker => { if (worker.due === undefined) await start(worker,ctx); }); }
      catch (error) { await each(worker => finish(worker,ctx)); throw error; }
    },
    async check(outer) {
      const ctx = counted(outer);
      await each(async worker => {
        if (worker.due !== undefined && (ctx.signal.aborted || Date.now() >= worker.due)) {
          worker.due = undefined;
          await start(worker,ctx);
          return;
        }
        if (!worker.child) return;
        try { if (!await worker.child.check(ctx)) return; }
        catch (error) { firstFailure ??= error; }
        await finish(worker,ctx);
        worker.iteration++;
        await start(worker,ctx);
      });
      if (options.advance) {
        let before = Date.now();
        for (const worker of workers) if (worker.child && worker.startedAt !== undefined) before = Math.min(before, worker.startedAt);
        await options.advance(Math.floor(before / 1000) * 1000);
      }
      if (workers.some(worker => worker.child || worker.due !== undefined)) return false;
      if (firstFailure) throw firstFailure;
      return true;
    },
    async shutdown(outer) { const ctx = counted(outer); await each(worker => finish(worker,ctx)); },
  };
}


// Let pytest time the same failed open the browser worker would perform during setup.
export function seleniumMissingSourceScript(path:string) {
  return `import pytest

@pytest.fixture(autouse=True)
def source_file():
    with open(${JSON.stringify(path)}, 'rb'):
        raise RuntimeError('Selenium data source changed during setup')

def test_source():
    pass
`;
}
