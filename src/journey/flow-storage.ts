import {createHash} from 'node:crypto';
import {closeSync,constants,fstatSync,openSync,readFileSync,realpathSync} from 'node:fs';
import {lstat,mkdir,mkdtemp,rename,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {FlowPin} from './flows.js';

const sha=/^[a-f0-9]{64}$/;
export const hashBytes=(text:string|Buffer)=>createHash('sha256').update(text).digest('hex');
export type Pins=Record<string,FlowPin>;
const folder='flow-snapshots';

export function describePins(pins:Pins){
  const files=Object.keys(pins).sort().map(path=>({path,sha256:pins[path].sha256}));
  const manifest=JSON.stringify({version:1,files},null,2)+'\n';
  if(Buffer.byteLength(manifest)>131072) throw Error('Flow snapshot manifest exceeds 128 KiB');
  return {files,manifest,snapshot:hashBytes(manifest)};
}

// Physical names depend only on verified hashes. Never resolve a manifest key
// against the filesystem, even if the snapshot came from an untrusted archive.
export function readSnapshot(root:string,snapshot:unknown){
  if(typeof snapshot!=='string'||!sha.test(snapshot)) throw Error('Expected a SHA-256 flow snapshot');
  const base=realpathSync(root);
  const hashes:Record<string,string>={};
  let remaining=8*1024*1024;
  function read(name:string,digest:string,limit:number){
    const path=[folder,snapshot,name].join('/');
    const file=join(base,path);
    if(realpathSync(file)!==file) throw Error();
    const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try {
      const stat=fstatSync(fd);
      if(!stat.isFile()||stat.nlink!==1||stat.size>limit) throw Error();
      const bytes=readFileSync(fd);
      if(bytes.length!==stat.size||hashBytes(bytes)!==digest) throw Error();
      hashes[path]=digest;
      return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
    } finally {closeSync(fd);}
  }
  try {
    const text=read('manifest.json',snapshot,131072);
    const {files}=JSON.parse(text);
    if(!Array.isArray(files)||files.length<1||files.length>128) throw Error();
    const pins:Pins=Object.create(null);
    for(const {path,sha256} of files){
      if(typeof path!=='string'||!path||typeof sha256!=='string'||!sha.test(sha256)||Object.hasOwn(pins,path)) throw Error();
      const content=read(sha256+'.txt',sha256,Math.min(remaining,1048576));
      remaining-=Buffer.byteLength(content);
      pins[path]={sha256,content};
    }
    if(describePins(pins).manifest!==text) throw Error();
    return {pins,hashes};
  } catch {throw Error('Missing or invalid flow snapshot '+snapshot+'. Restore the reviewed files before continuing.');}
}

export async function saveSnapshot(root:string,pins:Pins){
  const {manifest,snapshot}=describePins(pins);
  const parent=join(realpathSync(root),folder);
  await mkdir(parent,{recursive:true,mode:0o700});
  if(!(await lstat(parent)).isDirectory()||realpathSync(parent)!==parent) throw Error('Unsafe flow snapshot directory');
  const destination=join(parent,snapshot);
  if(await lstat(destination).catch((e:NodeJS.ErrnoException)=>{if(e.code!=='ENOENT')throw e;})){
    readSnapshot(root,snapshot);
    return;
  }
  const temp=await mkdtemp(join(parent,'.writing-'));
  try {
    const contents=new Map(Object.values(pins).map(({content,sha256})=>[sha256+'.txt',content]));
    contents.set('manifest.json',manifest);
    for(const [name,content] of contents) await writeFile(join(temp,name),content,{flag:'wx',mode:0o600});
    await rename(temp,destination);
  } finally {await rm(temp,{recursive:true,force:true});}
  readSnapshot(root,snapshot);
}
