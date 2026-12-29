import { constants, createWriteStream } from 'node:fs';
import {fetch} from '../../fetch.js';
import { mkdir, mkdtemp, open, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { mapping } from '../../plan.js';

const candidates = [',','\t',';'];

// Inspect up to 4096 characters for comma, semicolon or tab. Prefer quoted
// field boundaries, then consistent per-line frequencies.
export function sniffCsvDelimiter(sample: string): string {
  const quotePatterns = [
    /(?<delimiter>[^\w\n"']) ?(?<quote>["']).*?\k<quote>\k<delimiter>/gs,
    /(?:^|\n)(?<quote>["']).*?\k<quote>(?<delimiter>[^\w\n"']) ?/gs,
    /(?<delimiter>[^\w\n"']) ?(?<quote>["']).*?\k<quote>(?:$|\n)/gs,
  ];
  for (const pattern of quotePatterns) {
    const matches = [...sample.matchAll(pattern)];
    if (!matches.length) continue;
    const counts = new Map<string,number>();
    for (const match of matches) {
      const delim = match.groups!.delimiter!;
      if (candidates.includes(delim)) counts.set(delim,(counts.get(delim) ?? 0)+1);
    }
    const winner = [...counts].sort((a,b)=>b[1]-a[1])[0];
    if (winner) return winner[0];
    break;
  }
  const lines = sample.split('\n').filter(Boolean);
  const counts = candidates.map(()=>new Map<number,number>());
  let accepted: string[] = [];
  for (let start=0; start<lines.length; start+=10) {
    const end = Math.min(start+10,lines.length);
    for (const line of lines.slice(start,end)) {
      candidates.forEach((delim,i)=>{
        const n = line.split(delim).length-1;
        counts[i]!.set(n,(counts[i]!.get(n) ?? 0)+1);
      });
    }
    if (!accepted.length) {
      const scores = counts.map(freq=>{
        const mode = [...freq].sort((a,b)=>b[1]-a[1])[0];
        return mode && mode[0]>0 ? (mode[1]*2-end)/end : 0;
      });
      const best = Math.max(...scores);
      if (best>=0.9) accepted = candidates.filter((_,i)=>scores[i]!>=Math.floor(best*100+1e-8)/100);
    }
    if (accepted.length===1) break;
  }
  return accepted[0] ?? ',';
}

export interface JmeterCsvInputs {
  projectDir?: string;
  fileSearchPaths?: readonly string[];
  artifactsDir: string;
  signal: AbortSignal;
  functionalMode?: boolean;
  properties?: Record<string,unknown>;
}

async function resolveCsvPath(name: string, inputs: JmeterCsvInputs) {
  if (/^https?:\/\//i.test(name)) {
    const result = await fetch(name,{signal:AbortSignal.any([inputs.signal,AbortSignal.timeout(30_000)])});
    if (!result.ok || !result.body) {
      await result.body?.cancel();
      throw new Error(`JMeter CSV data source returned HTTP ${result.status}`);
    }
    await mkdir(inputs.artifactsDir,{recursive:true});
    const dir = await mkdtemp(join(inputs.artifactsDir,'csv-'));
    const path = join(dir,'data.csv');
    const reader = result.body.getReader();
    async function* chunks() {
      try { for (;;) { const {value,done} = await reader.read(); if (done) return; yield value; } }
      finally { await reader.cancel(); reader.releaseLock(); }
    }
    try { await pipeline(chunks(),createWriteStream(path,{flags:'wx',mode:0o600}),{signal:inputs.signal}); }
    catch (error) {await rm(dir,{recursive:true,force:true});throw error;}
    return path;
  }
  const expanded = name === '~' || name.startsWith('~/') ? resolve(homedir(),name.slice(2)) : name;
  const paths = isAbsolute(expanded) ? [expanded] :
    [process.cwd(),inputs.projectDir ?? process.cwd(),...(inputs.fileSearchPaths ?? [])].map(dir=>resolve(dir,expanded));
  for (const path of new Set(paths)) {
    const file = await open(path,constants.O_RDONLY | constants.O_NONBLOCK).catch(error=>{
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      return undefined;
    });
    if (!file) continue;
    try {
      if (!(await file.stat()).isFile()) throw new Error(`JMeter CSV data source must be a regular file: ${name}`);
      return path;
    } finally {await file.close();}
  }
  throw new Error(`JMeter data-sources path not found: ${name}`);
}

// JMeter shares a cursor by filename. Every reference to the same wide file
// in this plan must name the same private copy, including scenario includes.
const wideFiles = new WeakMap<JmeterCsvInputs,Map<string,string>>();

async function nativeCsvPath(source: string, inputs: JmeterCsvInputs) {
  const prior = wideFiles.get(inputs)?.get(source);
  if (prior) return prior;
  const file = await open(source,constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const prefix = Buffer.alloc(4);
    const {bytesRead} = await file.read(prefix);
    if (bytesRead===4 && [0xfffe0000,0x0000feff].includes(prefix.readUInt32BE()))
      throw new Error('Unsupported UTF-32 JMeter CSV. Export the file as UTF-8 or UTF-16.');
    const bom = prefix.readUInt16BE();
    if (bom!==0xfffe && bom!==0xfeff) return source;
    const decoder = new TextDecoder(bom===0xfffe ? 'utf-16le' : 'utf-16be',{fatal:true});
    await mkdir(inputs.artifactsDir,{recursive:true});
    const dir = await mkdtemp(join(inputs.artifactsDir,'csv-'));
    const path = join(dir,'data.csv');
    try {
      await pipeline(file.createReadStream({start:0}),async function* (chunks:AsyncIterable<Buffer>) {
        for await (const chunk of chunks) yield decoder.decode(chunk,{stream:true});
        yield decoder.decode();
      },createWriteStream(path,{flags:'wx',mode:0o600}),{signal:inputs.signal});
    } catch (error) {
      await rm(dir,{recursive:true,force:true});
      throw error;
    }
    const files = wideFiles.get(inputs) ?? new Map<string,string>();
    files.set(source,path);
    wideFiles.set(inputs,files);
    return path;
  } finally { await file.close(); }
}

async function guessDelimiter(path: string) {
  const file = await open(path,constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const buffer = Buffer.alloc(4096*4);
    const {bytesRead} = await file.read(buffer);
    // Find the byte boundary for 4096 UTF-8 code points. A bad byte far
    // beyond the sniff window must not invalidate earlier, readable records.
    let end=0, points=0;
    for (; end<bytesRead; end++) {
      if ((buffer[end]! & 0xc0) !== 0x80) {
        if (points===4096) break;
        points++;
      }
    }
    const sample = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(buffer.subarray(0,end));
    return sniffCsvDelimiter(sample.replace(/\r\n?/g,'\n'));
  } finally { await file.close(); }
}

export async function prepareJmeterCsv(raw: unknown, inputs: JmeterCsvInputs) {
  const spec = typeof raw==='string' ? {path:raw} : mapping(raw,'JMeter CSV data source');
  const unknown = Object.keys(spec).filter(key=>!['path','delimiter','variable-names','quoted','loop','random-order'].includes(key));
  if (unknown.length) throw new Error(`Unsupported JMeter CSV options: ${unknown.join(', ')}`);
  if (typeof spec.path!=='string' || !spec.path) throw new Error('JMeter data-sources requires a nonempty file path');
  for (const key of ['quoted','loop','random-order']) {
    if (spec[key]!==undefined && typeof spec[key]!=='boolean') throw new Error(`JMeter CSV ${key} must be boolean`);
  }
  if (spec['variable-names']!==undefined && typeof spec['variable-names']!=='string') throw new Error('JMeter CSV variable-names must be a comma-separated string');
  if (spec.delimiter!=null && typeof spec.delimiter!=='string') throw new Error('JMeter CSV delimiter must be a string');
  // A property configured for this run names a real file now. JMeter would look for it beside the generated plan.
  const named = spec.path.replace(/\$\{__P\(\s*([^,(){}$]+?)\s*(?:,[^(){}$]*)?\)\}/g,
    (call,name:string) => Object.hasOwn(inputs.properties ?? {},name) ? String(inputs.properties![name]) : call);
  const dynamic = /\$\{[^}]+\}/.test(named);
  inputs.signal.throwIfAborted();
  const source = dynamic ? named : await resolveCsvPath(named,inputs);
  const path = dynamic ? source : await nativeCsvPath(source,inputs);
  const delimiter = typeof spec.delimiter==='string' && spec.delimiter
    ? spec.delimiter.replaceAll('\\t','\t').replace(/^tab$/i,'\t')
    : dynamic ? ',' : await guessDelimiter(path);
  return {path,label:basename(source),delimiter,variables:String(spec['variable-names'] ?? ''),
    loop:spec.loop===undefined ? !inputs.functionalMode : spec.loop===true,quoted:spec.quoted===true,random:spec['random-order']===true};
}
