import {constants, type BigIntStats} from 'node:fs';
import {createHash} from 'node:crypto';
import {validate as validateSchema} from '../schemas/index.js';
import {lstat, open, opendir, realpath} from 'node:fs/promises';
import {basename, dirname, isAbsolute, resolve} from 'node:path';
import {parseStrictJson} from '../journey/strict-json.js';

export const maxWorkers=64;
export const maxParts=256;
export const maxDirectoryEntries=4096;
export const sources=['file','files','pattern'] as const;
export const maxManifestBytes=256*1024;
export const maxShardBytes=16*1024*1024;
export const maxStreamBytes=4*1024*1024*1024;
export const streamBlockBytes=64*1024;

export const remoteReports=Object.freeze({
  'remote-pytest':'report.xml','remote-selenium':'report.xml','remote-playwright':'report.json',
});
export type RemoteFormat=keyof typeof remoteReports;
export const isRemoteFormat=(value:unknown):value is RemoteFormat=>
  typeof value==='string' && Object.hasOwn(remoteReports,value);

export type ReportBlock = {bytes:Buffer; final:boolean};
export type Shard = {worker:string; format:string; data:Buffer|AsyncIterable<ReportBlock>; final?:Buffer; offsetMs:number};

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

// Every entry is one complete report. Nothing is skipped silently except dot files.
async function listReports(dir:string, signal:AbortSignal) {
  const names:string[]=[];
  let scanned=0;
  for await(const entry of await opendir(dir)){
    signal.throwIfAborted();
    if(++scanned>maxDirectoryEntries)throw Error('Result directory exceeds 4096 entries');
    if(entry.name.startsWith('.'))continue;
    if(!entry.isFile())throw Error('Result directories may contain only regular files, not links or subdirectories');
    if(!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/.test(entry.name))throw Error('Unsafe report filename in result directory');
    if(names.length>=maxWorkers)throw Error('Result directory exceeds 64 reports');
    names.push(entry.name);
  }
  if(!names.length)throw Error('Result directory contains no reports');
  return names.sort();
}

const newlines=(bytes:Buffer)=>{let n=0;for(let at=bytes.indexOf(10);at>=0;at=bytes.indexOf(10,at+1))n++;return n;};
// A header alone is not a measurement: a delimited report needs a header plus a row before its prefix counts as a partial upload.
const isPartialCopy=(prefix:{digest:string; lines:number}|undefined,digest:string,format:string)=>
  prefix?.digest===digest && prefix.lines>=(/(csv|tsv)$/.test(format)?2:1);

/** Drop whole-report retries: identical bytes, or a byte-for-byte start of a longer report
 * (a partial upload of a growing file). Samples repeated inside one report are untouched. */
async function withoutCopies(shards:Shard[], sizes:number[], read:(index:number)=>AsyncIterable<Buffer>,
    signal:AbortSignal, warning:(message:string)=>void) {
  if(shards.length<2)return shards;
  const digests:string[]=[], prefixes:Map<number,{digest:string; lines:number}>[]=[];
  for(const [index,size] of sizes.entries()){
    const marks=[...new Set(sizes.filter(other=>other<size))].sort((a,b)=>a-b);
    const hash=createHash('sha256'), found=new Map<number,{digest:string; lines:number}>();
    let done=0,next=0,lines=0;
    for await(let bytes of read(index)){
      signal.throwIfAborted();
      while(next<marks.length && marks[next]!<=done+bytes.length){
        const cut=marks[next]!-done;
        const head=bytes.subarray(0,cut);
        hash.update(head);
        lines+=newlines(head);
        bytes=bytes.subarray(cut);
        done+=cut;
        found.set(marks[next++]!,{digest:hash.copy().digest('hex'),lines});
      }
      hash.update(bytes);
      lines+=newlines(bytes);
      done+=bytes.length;
    }
    digests.push(hash.digest('hex'));
    prefixes.push(found);
  }
  return shards.filter((shard,i)=>{
    const source=shards.findIndex((other,j)=>j!==i && other.format===shard.format &&
      (sizes[j]===sizes[i] ? j<i && digests[j]===digests[i] : isPartialCopy(prefixes[j]!.get(sizes[i]!),digests[i]!,shard.format)));
    if(source<0)return true;
    warning(`Skipped worker ${shard.worker}: its report repeats ${shards[source]!.worker}. Set duplicates: keep to count both.`);
    return false;
  });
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
  async function register(path:string, limit:number) {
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
    return Number(before.size);
  }

  // Reuse a single block across all parts of one worker. The consumer must
  // finish decoding each block before asking for the next. Part boundaries
  // must not change the correlation windows seen by the native readers.
  async function* blocks(files:string[]){
    const data=Buffer.alloc(streamBlockBytes);
    let used=0;
    for(const path of files){
      signal.throwIfAborted();
      const before=paths.get(path)!;
      const fd=await open(path,constants.O_RDONLY|constants.O_NONBLOCK|constants.O_NOFOLLOW);
      try {
        unchanged(before,await fd.stat({bigint:true}));
        const size=Number(before.size);
        for(let pos=0;pos<size;){
          signal.throwIfAborted();
          const {bytesRead}=await fd.read(data,used,Math.min(data.length-used,size-pos),pos);
          signal.throwIfAborted();
          if (!bytesRead) throw Error('Shard input truncated during import');
          pos+=bytesRead;
          used+=bytesRead;
          if(used===data.length){
            yield {bytes:data,final:pos===size && path===files.at(-1)};
            used=0;
          }
        }
        unchanged(before,await fd.stat({bigint:true}));
      } finally {await fd.close();}
    }
    if(used)yield {bytes:data.subarray(0,used),final:true};
  }

  async function snapshot(path:string,limit:number) {
    const data=Buffer.alloc(await register(path,limit));
    let offset=0;
    for await(const {bytes} of blocks([path]))offset+=bytes.copy(data,offset);
    return data;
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
  return {snapshot,verify,register,blocks};
}

/** Read one complete report set before any worker can publish observations. */
export async function readShards(project:string,file:string,signal:AbortSignal,formats?:readonly string[],
    streaming?:{formats:readonly string[]; consume:(shards:Shard[])=>Promise<void>},
    options:{directoryFormat?:string; duplicates?:unknown; warning?:(message:string)=>void; manifest?:unknown}={}):Promise<Shard[]> {
  const {directoryFormat,warning=message=>process.emitWarning(message)}=options;
  // A manifest names independent workers, so equal reports stay unless asked. A folder often holds retries.
  const duplicates=options.duplicates??(directoryFormat===undefined?'keep':'skip');
  if(duplicates!=='skip' && duplicates!=='keep')throw Error('duplicates must be skip or keep');
  const {snapshot,verify,register,blocks}=reportFiles(signal);
  try {
    // The project root is operator-chosen and may sit under a symlinked ancestor; links below it stay rejected.
    const inline=options.manifest!==undefined;
    const manifest=inline ? resolve(await realpath(project),'inline-manifest.json') : localPath(await realpath(project),file.replace(/\/+$/,''));
    let json:unknown, names:string[]|undefined;
    if(inline){
      json=options.manifest;
    }else if(directoryFormat===undefined){
      const raw=await snapshot(manifest,maxManifestBytes);
      json=parseStrictJson(new TextDecoder('utf-8',{fatal:true}).decode(raw));
    }else{
      if(await realpath(manifest)!==manifest)throw Error('Result directories must not contain links');
      names=await listReports(manifest,signal);
      json={version:1,format:directoryFormat,shards:names.map(name=>({worker:name,file:name}))};
    }
    const schemaErrors=validateSchema('result-manifest','1.0.0',json);
    if(schemaErrors.length)throw Error('Invalid result manifest v1: '+schemaErrors[0]);
    const {version,shards,format:defaultFormat}=fields(json,['version','shards','format']);
    if(defaultFormat!==undefined){
      const name=reportFormat(defaultFormat);
      if(formats&&!formats.includes(name))throw Error('Unsupported default snapshot format');
    }
    if(version!==1 || !Array.isArray(shards) || !shards.length || shards.length>maxWorkers)
      throw Error('Expected a version 1 shard manifest with 1–64 entries');
    const workers=new Set<string>();
    const result:Shard[]=[];
    const base=names ? manifest : dirname(manifest);
    const sizes:number[]=[];
    const parts=new Map<Shard,string[]>();
    const scans:{pattern:unknown; files:string[]}[]=[];
    let remaining=maxShardBytes, streamRemaining=maxStreamBytes, slots=maxParts;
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
      let final:Buffer|undefined;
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
        if(isRemoteFormat(format)){
          if(row.file===undefined || basename(files[0])!=='cases.ndjson')
            throw Error('Remote replay requires one cases.ndjson file');
          if(slots<2)throw Error('Expected at most 256 shard parts including remote reports');
          const report=resolve(dirname(files[0]),remoteReports[format]);
          final=await snapshot(report,remaining);
          remaining-=final.length;
          slots--;
        }
        slots-=files.length;
        if(streaming?.formats.includes(format)){
          let size=0;
          for(const path of files){
            const bytes=await register(path,streamRemaining);
            streamRemaining-=bytes;
            size+=bytes;
          }
          const shard={worker,format,data:blocks(files),offsetMs};
          sizes.push(size);
          parts.set(shard,files);
          result.push(shard);
          continue;
        }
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
      sizes.push(data.length+(final?.length??0));
      result.push({worker,format,data,offsetMs,...(final && {final})});
    }
    const kept=duplicates==='keep' ? result : await withoutCopies(result,sizes,async function*(index){
      const shard=result[index]!;
      if(Buffer.isBuffer(shard.data)){
        yield shard.data;
        if(shard.final)yield shard.final;
      }else for await(const {bytes} of blocks(parts.get(shard)!))yield bytes;
    },signal,warning);
    await streaming?.consume(kept);
    for(const {pattern,files} of scans){
      const current=await expand(base,pattern,signal,maxParts);
      if(current.length!==files.length || current.some((name,i)=>name!==files[i]))
        throw Error('Shard pattern matches changed during import');
    }
    if(names && (await listReports(manifest,signal)).join('/')!==names.join('/'))
      throw Error('Result directory changed during import');
    await verify();
    return kept;
  } catch(error) {
    signal.throwIfAborted();
    // Filesystem errors include untrusted local paths. Never forward those to results.
    if(error instanceof Error && !('code' in error)) throw error;
    throw Error('Cannot read shard manifest or input file');
  }
}
