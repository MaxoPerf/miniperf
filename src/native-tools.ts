import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, realpath } from 'node:fs/promises';
import { devNull, homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { gte, valid } from 'semver';
import { installTool, PrerequisiteError } from './tools.js';

const exec = promisify(execFile);
export type NativeToolName = 'k6' | 'jmeter' | 'java';
export interface NativeManifest { version:string; sha256:string; url:string; format:'tar.gz'|'zip'; executable:string }
/** Release artifacts are separate third-party downloads, retaining their own licenses. */
export const nativeToolManifests: Readonly<Record<string, Readonly<NativeManifest>>> = Object.freeze({
  'k6:linux:x64': Object.freeze({version:'0.54.0',sha256:'c7f03434854f837b6790ee81572e4b0f955241974c79a43cbb9f8d0fef069589',url:'https://github.com/grafana/k6/releases/download/v0.54.0/k6-v0.54.0-linux-amd64.tar.gz',format:'tar.gz',executable:'k6-v0.54.0-linux-amd64/k6'}),
  'k6:linux:arm64': Object.freeze({version:'0.54.0',sha256:'6be08e8578af0ca79ce7d5f8f6e1adb4cae080d6752a342295260fe246655b1f',url:'https://github.com/grafana/k6/releases/download/v0.54.0/k6-v0.54.0-linux-arm64.tar.gz',format:'tar.gz',executable:'k6-v0.54.0-linux-arm64/k6'}),
  'jmeter:linux:x64': Object.freeze({version:'5.6.3',sha256:'f68efc17fe060f698c48a6abe2599a933927486bda2924dbe14c74895318ddde',url:'https://downloads.apache.org/jmeter/binaries/apache-jmeter-5.6.3.tgz',format:'tar.gz',executable:'apache-jmeter-5.6.3/bin/jmeter'}),
  'jmeter:linux:arm64': Object.freeze({version:'5.6.3',sha256:'f68efc17fe060f698c48a6abe2599a933927486bda2924dbe14c74895318ddde',url:'https://downloads.apache.org/jmeter/binaries/apache-jmeter-5.6.3.tgz',format:'tar.gz',executable:'apache-jmeter-5.6.3/bin/jmeter'}),
});
export interface NativeToolOptions {
  cacheDir?:string; configuredPath?:string; javaPath?:string; downloadsDisabled?:boolean;
  mirror?:string; proxy?:string; signal?:AbortSignal; pathEnv?:string; env?:NodeJS.ProcessEnv;
  /** Explicitly trusted, digest-pinned alternate distribution. */
  manifest?:NativeManifest;
}
export interface ResolvedNativeTool {path:string; version:string; source:'configured'|'path'|'managed'; env:NodeJS.ProcessEnv}
const patterns:Record<NativeToolName,string> = {k6:'k6 v([0-9]+\\.[0-9]+\\.[0-9]+)',jmeter:'(?:Version\\s+|Apache JMeter \\(|\\s)([0-9]+\\.[0-9]+\\.[0-9]+)(?=\\s|\\)|$)',java:'(?:openjdk|java)(?: version)?\\s+"?([0-9][0-9._]*)'};
const args:Record<NativeToolName,string[]> = {k6:['version'],jmeter:['--version','-j',devNull],java:['-version']};
function supported(name:NativeToolName,version:string):boolean {
  if (name==='java') {const parts=version.split(/[._]/).map(Number); return (parts[0]===1 ? parts[1] : parts[0]) >= 8;}
  return !!valid(version) && gte(version,name==='k6'?'0.54.0':'5.6.3');
}
async function probe(name:NativeToolName,path:string,env:NodeJS.ProcessEnv,signal?:AbortSignal):Promise<string> {
  try {
    const output=await exec(path,args[name],{env,signal,timeout:10000,maxBuffer:64*1024});
    const version=new RegExp(patterns[name],'i').exec(`${output.stdout}\n${output.stderr}`)?.[1];
    if (!version || !supported(name,version)) throw new PrerequisiteError(`${name} version is missing or unsupported`);
    return version;
  } catch (error) {if (error instanceof PrerequisiteError) throw error; throw new PrerequisiteError(`Could not probe ${name}`,{cause:error});}
}
export function downloadsDisabled(env: NodeJS.ProcessEnv): boolean { return Boolean(env.TAURUS_DISABLE_DOWNLOADS); }
export async function pathExecutable(name:string,pathEnv:string):Promise<string|undefined> {
  for (const dir of pathEnv.split(delimiter)) {
    const path=resolve(dir || '.',name);
    try { await access(path,constants.X_OK); return path; } catch { /* search the next directory */ }
  }
  return undefined;
}
/** Resolve only installed, executable tools or the explicitly pinned managed distribution. */
export async function resolveNativeTool(name:NativeToolName,options:NativeToolOptions={}):Promise<ResolvedNativeTool> {
  if (!['k6','jmeter','java'].includes(name)) throw new PrerequisiteError(`Unsupported native tool ${name}`);
  const env:NodeJS.ProcessEnv={...process.env,...options.env};
  const pathEnv=options.pathEnv ?? env.PATH ?? '';
  env.PATH=pathEnv;
  if (name==='jmeter') {
    const java=await resolveNativeTool('java',{...options,configuredPath:options.javaPath,manifest:undefined});
    env.JAVA_HOME=dirname(dirname(await realpath(java.path)));
  }
  const configured=options.configuredPath ?? (name==='k6'?env.MINIPERF_K6_PATH:name==='jmeter'?env.MINIPERF_JMETER_PATH:undefined);
  if (configured !== undefined) {
    if (!configured || !isAbsolute(configured)) throw new PrerequisiteError(`Configured ${name} path must be absolute`);
    try { const version=await probe(name,configured,env,options.signal); return {path:configured,version,source:'configured',env}; }
    catch (error) { throw new PrerequisiteError(`Configured ${name} executable failed version verification`,{cause:error}); }
  }
  const existing = name==='java' && env.JAVA_HOME ? join(env.JAVA_HOME,'bin','java') : await pathExecutable(name,pathEnv);
  if (existing) { const version=await probe(name,existing,env,options.signal); return {path:existing,version,source:'path',env}; }
  if (name==='java') throw new PrerequisiteError('Java 8 or newer is required; install it or configure javaPath');
  const manifest=options.manifest ?? nativeToolManifests[`${name}:${process.platform}:${process.arch}`];
  if (!manifest) throw new PrerequisiteError(`No managed ${name} distribution for ${process.platform}/${process.arch}; configure an installed executable`);
  if (!supported(name,manifest.version)) throw new PrerequisiteError(`Managed ${name} version is unsupported`);
  const cacheDir=options.cacheDir ?? join(env.XDG_CACHE_HOME || join(homedir(),'.cache'),'miniperf','tools');
  let urls=[manifest.url];
  if (options.mirror) { try { urls=[new URL(basename(new URL(manifest.url).pathname),options.mirror.endsWith('/')?options.mirror:`${options.mirror}/`).href,manifest.url]; } catch { throw new PrerequisiteError('Invalid native tool mirror'); } }
  const result=await installTool({name,version:manifest.version,sha256:manifest.sha256,urls,cacheDir,versionArgs:args[name],expectedVersion:manifest.version,versionPattern:patterns[name],archive:{format:manifest.format,executable:manifest.executable},offline:options.downloadsDisabled || downloadsDisabled(env),proxy:options.proxy,signal:options.signal,probeEnv:env});
  return {...result,source:'managed',env};
}
