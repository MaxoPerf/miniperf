import {constants, type BigIntStats} from 'node:fs';
import {lstat, open, opendir, realpath} from 'node:fs/promises';
import {basename, dirname, isAbsolute, resolve} from 'node:path';
import {parseStrictJson} from '../journey/strict-json.js';

export const maxWorkers=64;
export const maxParts=256;
export const maxDirectoryEntries=4096;
export const sources=['file','files','pattern'] as const;
export const maxManifestBytes=256*1024;
export const maxShardBytes=16*1024*1024;

type Shard = {worker:string; format:string; data:Buffer; offsetMs:number};

function fields(value:unknown, keys:string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key=>!keys.includes(key)))
    throw Error('Invalid shard manifest fields');
  return value as Record<string,unknown>;
}

function reportFormat(value:unknown) {
  if(typeof value!=='string' || !value || value.trim()!==value)
    throw Error('Expected a shard format');
  return value;
}

function localPath(base:string, file:unknown) {
  if (typeof file !== 'string' || !file.trim() || isAbsolute(file) ||
      /[\p{Cc}\uD800-\uDFFF:\\]/u.test(file) ||
      file.split('/').some(part=>!part || part==='..') || file.endsWith('/.') || file==='.')
    throw Error('Expected a relative shard file under its containing directory');
  return resolve(base,file);
}

// Match literal pieces without building a backtracking expression from a glob.
async function expand(base:string, pattern:unknown, signal:AbortSignal, limit:number) {
  const path=localPath(base,pattern);
  const dir=dirname(path);
  const name=basename(path);
  if((pattern as string).split('/').slice(0,-1).some(part=>part.includes('*')) ||
     !name.includes('*') || name.startsWith('.') || name.length>255 || !/^[A-Za-z0-9_.*-]+$/.test(name))
    throw Error('Expected a visible shard filename pattern with * in the basename only');
  if(await realpath(dir)!==dir)throw Error('Shard directories must not contain links');
  const pieces=name.split('*');
  const first=pieces.shift()!, last=pieces.pop()!;
  const matches:string[]=[];
  let scanned=0;
  entries: for await(const entry of await opendir(dir)){
    signal.throwIfAborted();
    if(++scanned>maxDirectoryEntries)throw Error('Shard directory exceeds 4096 entries');
    const file=entry.name;
    if(file.startsWith('.') || !file.startsWith(first) || !file.endsWith(last))continue;
    let pos=first.length;
    for(const piece of pieces){
      const offset=file.indexOf(piece,pos);
      if(offset<0)continue entries;
      pos=offset+piece.length;
    }
    if(pos>file.length-last.length)continue;
    if(!/^[A-Za-z0-9_.-]+$/.test(file))throw Error('Unsafe shard filename matched pattern');
    if(matches.length>=limit)throw Error('Expected at most 256 shard parts');
    matches.push(resolve(dir,file));
  }
  if(!matches.length)throw Error('Shard pattern matched no files');
  return matches.sort();
}

function unchanged(original:BigIntStats, current:BigIntStats) {
  if (!current.isFile() || original.dev!==current.dev || original.ino!==current.ino ||
      original.size!==current.size || original.mtimeNs!==current.mtimeNs || original.ctimeNs!==current.ctimeNs)
    throw Error('Shard input changed during import');
}

// Pin each descriptor and recheck all paths together before publishing a file set.
export function reportFiles(signal:AbortSignal){
  signal.throwIfAborted();
  const paths=new Map<string,BigIntStats>();
  const identities=new Set<string>();
  async function snapshot(path:string, limit:number) {
    signal.throwIfAborted();
    if (paths.has(path)) throw Error('Duplicate shard file path');
    const before=await lstat(path,{bigint:true});
    if (!before.isFile() || before.nlink!==1n || await realpath(path)!==path)
      throw Error('Shard inputs must be regular files without links');
    const identity=before.dev+':'+before.ino;
    if (identities.has(identity)) throw Error('Duplicate shard file identity');
    if (!before.size || before.size>limit) throw Error('Empty or oversized shard input');
    paths.set(path,before);
    identities.add(identity);
    const fd=await open(path,constants.O_RDONLY|constants.O_NONBLOCK|constants.O_NOFOLLOW);
    try {
      unchanged(before,await fd.stat({bigint:true}));
      const data=Buffer.alloc(Number(before.size));
      for(let pos=0;pos<data.length;){
        signal.throwIfAborted();
        const {bytesRead}=await fd.read(data,pos,Math.min(data.length-pos,256*1024),pos);
        if (!bytesRead) throw Error('Shard input truncated during import');
        pos+=bytesRead;
      }
      unchanged(before,await fd.stat({bigint:true}));
      return data;
    } finally {await fd.close();}
  }

  async function verify(){
    // Earlier files, including the manifest, may have been replaced while reading later workers.
    for(const [path,stat] of paths){
      signal.throwIfAborted();
      if(await realpath(path)!==path)throw Error('Shard input path changed during import');
      unchanged(stat,await lstat(path,{bigint:true}));
    }
    signal.throwIfAborted();
  }
  return {snapshot,verify};
}

/** Read one complete report set before any worker can publish observations. */
export async function readShards(project:string,file:string,signal:AbortSignal,formats?:readonly string[]):Promise<Shard[]> {
  const {snapshot,verify}=reportFiles(signal);
  try {
    const manifest=localPath(project,file);
    const raw=await snapshot(manifest,maxManifestBytes);
    const json=parseStrictJson(new TextDecoder('utf-8',{fatal:true}).decode(raw));
    const {version,shards,format:defaultFormat}=fields(json,['version','shards','format']);
    if(defaultFormat!==undefined){
      const name=reportFormat(defaultFormat);
      if(formats&&!formats.includes(name))throw Error('Unsupported default snapshot format');
    }
    if(version!==1 || !Array.isArray(shards) || !shards.length || shards.length>maxWorkers)
      throw Error('Expected a version 1 shard manifest with 1–64 entries');
    const workers=new Set<string>();
    const result:Shard[]=[];
    const base=dirname(manifest);
    const scans:{pattern:unknown; files:string[]}[]=[];
    let remaining=maxShardBytes, slots=maxParts;
    for(const entry of shards){
      const row=fields(entry,['worker','format',...sources,'offsetMs','offset-ms']);
      const {worker}=row;
      const format=reportFormat(row.format===undefined ? defaultFormat : row.format);
      if(typeof worker!=='string' || !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/.test(worker) ||
          Object.hasOwn(Object.prototype,worker) || worker==='prototype' || workers.has(worker))
        throw Error('Expected unique safe shard worker IDs');
      workers.add(worker);
      if(Object.hasOwn(row,'offsetMs') && Object.hasOwn(row,'offset-ms'))
        throw Error('Duplicate shard offsetMs');
      const offsetMs=Object.hasOwn(row,'offset-ms') ? row['offset-ms'] : row.offsetMs===undefined ? 0 : row.offsetMs;
      if(typeof offsetMs!=='number' || !Number.isInteger(offsetMs) || Math.abs(offsetMs)>86400000)
        throw Error('Expected an integer shard offsetMs within one day');
      if(formats&&!formats.includes(format))throw Error('Unsupported snapshot format for worker '+worker);
      const chunks:Buffer[]=[];
      try{
        if(sources.filter(key=>Object.hasOwn(row,key)).length!==1)
          throw Error('Expected exactly one of file, files or pattern');
        let files:string[];
        if(row.pattern!==undefined){
          files=await expand(base,row.pattern,signal,slots);
          scans.push({pattern:row.pattern,files});
        }else{
          const values=row.files===undefined?[row.file]:row.files;
          if(!Array.isArray(values)||!values.length||values.length>slots)
            throw Error('Expected a nonempty file list within 256 shard parts');
          files=values.map(value=>localPath(base,value));
        }
        slots-=files.length;
        for(const path of files){
          const chunk=await snapshot(path,remaining);
          remaining-=chunk.length;
          chunks.push(chunk);
        }
      }
      catch(error){
        signal.throwIfAborted();
        const reason=error instanceof Error&&!('code' in error)?error.message:'Cannot read input file';
        throw Error('Worker '+worker+': '+reason);
      }
      // Decode only after joining. A rotation may cut a record or UTF-8 character.
      const data=chunks.length===1 ? chunks[0]! : Buffer.concat(chunks);
      result.push({worker,format,data,offsetMs});
    }
    for(const {pattern,files} of scans){
      const current=await expand(base,pattern,signal,maxParts);
      if(current.length!==files.length || current.some((name,i)=>name!==files[i]))
        throw Error('Shard pattern matches changed during import');
    }
    await verify();
    return result;
  } catch(error) {
    signal.throwIfAborted();
    // Filesystem errors include untrusted local paths. Never forward those to results.
    if(error instanceof Error && !('code' in error)) throw error;
    throw Error('Cannot read shard manifest or input file');
  }
}
