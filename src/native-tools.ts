import { constants } from 'node:fs';
import { access, readFile, realpath, stat } from 'node:fs/promises';
import { devNull, homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { gte, valid } from 'semver';
import { systemProgram } from './installers/system-program.js';
import { runtimePin } from './installers/pins-runtimes.js';
import { installTool, PrerequisiteError, probeToolVersion } from './tools.js';

export type NativeToolName = 'k6' | 'jmeter' | 'java' | 'vegeta';
export interface NativeManifest { version:string; sha256:string; url:string; format:'tar.gz'|'zip'; executable:string; links?:boolean }
function k6Release(target:string, sha256:string): Readonly<NativeManifest> {
  const format = target.startsWith('linux-') ? 'tar.gz' : 'zip';
  const base = `k6-v0.54.0-${target}`;
  return Object.freeze({version:'0.54.0', sha256, format,
    url:`https://github.com/grafana/k6/releases/download/v0.54.0/${base}.${format}`,
    executable:`${base}/${target.startsWith('windows-') ? 'k6.exe' : 'k6'}`});
}
function vegetaRelease(target:string, sha256:string): Readonly<NativeManifest> {
  const windows = target.startsWith('windows_');
  const format = windows ? 'zip' : 'tar.gz';
  return Object.freeze({version:'12.13.0', sha256, format,
    url:`https://github.com/tsenart/vegeta/releases/download/v12.13.0/vegeta_12.13.0_${target}.${format}`,
    executable:windows ? 'vegeta.exe' : 'vegeta'});
}
const jmeter = Object.freeze({version:'5.6.3', sha256:'f68efc17fe060f698c48a6abe2599a933927486bda2924dbe14c74895318ddde',
  url:'https://downloads.apache.org/jmeter/binaries/apache-jmeter-5.6.3.tgz', format:'tar.gz', executable:'apache-jmeter-5.6.3/bin/jmeter'} as const);
// Apache's macOS shell launcher splits its icon argument when the install path contains spaces.
const jmeterJar = Object.freeze({...jmeter, executable:'apache-jmeter-5.6.3/bin/ApacheJMeter.jar'});
// A JMeter that cannot start for lack of Java is not installed. The pinned JDK is the managed Java.
function javaRelease(platform:string, arch:string): Readonly<NativeManifest> {
  const pin = runtimePin('java', platform, arch);
  return Object.freeze({version:'17.0.21.1', sha256:pin.archive.sha256, url:pin.archive.url, format:pin.format,
    executable:`jdk-17.0.21.1+2/${pin.check}`, links:true});
}
/** Release artifacts are separate third-party downloads, retaining their own licenses. */
export const nativeToolManifests: Readonly<Record<string, Readonly<NativeManifest>>> = Object.freeze({
  'k6:linux:x64': k6Release('linux-amd64', 'c7f03434854f837b6790ee81572e4b0f955241974c79a43cbb9f8d0fef069589'),
  'k6:linux:arm64': k6Release('linux-arm64', '6be08e8578af0ca79ce7d5f8f6e1adb4cae080d6752a342295260fe246655b1f'),
  'k6:darwin:x64': k6Release('macos-amd64', '244ce603e3e1f0081b5b0b444de5631c22d0204ffbfa8b7f13ea6316da1f4376'),
  'k6:darwin:arm64': k6Release('macos-arm64', '9fb42e1343d28fc26e6efa1269283edf39ddc20767249869c84aa333741fc3ae'),
  'k6:win32:x64': k6Release('windows-amd64', 'b1b1221c31b82f81b95f67c0041c8067c9cf49017b0eb05ecaafd05f330a2dac'),
  'vegeta:linux:x64': vegetaRelease('linux_amd64', 'e8759ce45c14e18374bdccd3ba6068197bc3a9f9b7e484db3837f701b9d12e61'),
  'vegeta:linux:arm64': vegetaRelease('linux_arm64', '950381173a5575e25e8e086f36fc03bf65d61a2433329b48e41e1cb5e4133bba'),
  'vegeta:darwin:x64': vegetaRelease('darwin_amd64', '4e912c83ce07db4e1e394e1cbb657f2396dff2f7ed90f03869a184cc17d0f994'),
  'vegeta:darwin:arm64': vegetaRelease('darwin_arm64', 'fc408e242c4f4839e6fe536dbf1130bb02f430134827f6d831bf367a0929a799'),
  'vegeta:win32:x64': vegetaRelease('windows_amd64', '421362edb7c8e1b97db9faf43806d2a8850067afc97c2f1bf9bc5cdcdfc9c0b6'),
  'java:linux:x64': javaRelease('linux','x64'), 'java:linux:arm64': javaRelease('linux','arm64'),
  'java:darwin:x64': javaRelease('darwin','x64'), 'java:darwin:arm64': javaRelease('darwin','arm64'), 'java:win32:x64': javaRelease('win32','x64'),
  'jmeter:linux:x64': jmeter, 'jmeter:linux:arm64': jmeter,
  'jmeter:darwin:x64': jmeterJar, 'jmeter:darwin:arm64': jmeterJar, 'jmeter:win32:x64': jmeterJar,
});
export interface NativeToolOptions {
  cacheDir?:string; configuredPath?:string; javaPath?:string; downloadsDisabled?:boolean;
  mirror?:string; proxy?:string; signal?:AbortSignal; pathEnv?:string; env?:NodeJS.ProcessEnv;
  /** Explicitly trusted, digest-pinned alternate distribution. */
  manifest?:NativeManifest;
}
export interface ResolvedNativeTool {path:string; prefixArgs:readonly string[]; version:string; source:'configured'|'path'|'managed'; env:NodeJS.ProcessEnv}
const patterns:Record<NativeToolName,string> = {
  vegeta:String.raw`(?:^|\n)Version:[ \t]+v([0-9]+\.[0-9]+\.[0-9]+)(?=\s|$)`,
  k6:'(?:^|\\s)k6(?:\\.exe)? v([0-9]+\\.[0-9]+\\.[0-9]+)',jmeter:'(?:Version\\s+|Apache JMeter \\(|\\s)([0-9]+\\.[0-9]+\\.[0-9]+)(?=\\s|\\)|$)',java:'(?:openjdk|java)(?: version)?\\s+"?([0-9][0-9._]*)'};
const args:Record<NativeToolName,string[]> = {vegeta:['-version'],k6:['version'],jmeter:['--version','-j',devNull],java:['-version']};
function supported(name:NativeToolName,version:string):boolean {
  if (name==='java') {const parts=version.split(/[._]/).map(Number); return (parts[0]===1 ? parts[1] : parts[0]) >= 8;}
  const minimum = {k6:'0.54.0', jmeter:'5.6.3', vegeta:'12.13.0'};
  return !!valid(version) && gte(version, minimum[name]);
}
async function probe(name:NativeToolName,path:string,env:NodeJS.ProcessEnv,signal?:AbortSignal,prefixArgs:readonly string[]=[]):Promise<string> {
  try {
    const output=await probeToolVersion(name,path,[...prefixArgs,...args[name]],env,signal);
    const version=new RegExp(patterns[name],'i').exec(`${output.stdout}\n${output.stderr}`)?.[1];
    if (!version || !supported(name,version)) throw new PrerequisiteError(`${name} version is missing or unsupported`);
    return version;
  } catch (error) {if (error instanceof PrerequisiteError) throw error; throw new PrerequisiteError(`Could not probe ${name}`,{cause:error});}
}
export function downloadsDisabled(env: NodeJS.ProcessEnv): boolean {
  return Boolean(env.MINIPERF_DISABLE_DOWNLOADS);
}
/** An empty or relative PATH entry means the current directory, which can be a downloaded project.
 * Never take a program from there. A trailing separator is common in a Windows PATH. */
function pathDirs(pathEnv:string, windows:boolean) {
  return pathEnv.split(windows ? ';' : delimiter)
    .map(entry => windows ? entry.replace(/^"(.*)"$/, '$1') : entry).filter(isAbsolute);
}
export async function pathExecutable(name:string, pathEnv:string, platform:NodeJS.Platform=process.platform):Promise<string|undefined> {
  const windows = platform === 'win32';
  let names = [name];
  if (windows && !name.toLowerCase().endsWith('.exe')) names = name === 'jmeter' ? ['jmeter.exe', 'jmeter.bat'] : [name + '.exe'];
  for (const dir of pathDirs(pathEnv, windows)) {
    for (const candidate of names) {
      const file = resolve(dir, candidate);
      try { await access(file, constants.X_OK); if ((await stat(file)).isFile()) return file; }
      catch { /* search the next candidate */ }
    }
  }
  return undefined;
}
export interface Launcher {command:string;args:string[]}
/** How to start an installed CLI without a shell. npm installs one on Windows as NAME.cmd, which
 * spawn cannot start. Run the file that the shim points to, so cmd.exe never parses an argument. */
export async function cliLauncher(name:string, pathEnv:string, platform:NodeJS.Platform=process.platform):Promise<Launcher|undefined> {
  if (platform !== 'win32') return await pathExecutable(name,pathEnv,platform) ? {command:name,args:[]} : undefined;
  for (const dir of pathDirs(pathEnv,true)) {
    const exe=join(dir,name+'.exe');
    if (await isFile(exe)) return {command:exe,args:[]};
    const shim=join(dir,name+'.cmd');
    if (!await isFile(shim)) continue;
    // npm and pnpm shims end with: "%dp0%\path\to\target" %*
    const relative=[...(await readFile(shim,'utf8')).matchAll(/"%(?:dp0%|~dp0)\\?([^"%]+)"[ \t]+%\*/g)].at(-1)?.[1];
    // A shim this cannot start does not hide a usable installation later on PATH.
    if (!relative) continue;
    const target=resolve(dir,...relative.split(/[\\/]+/));
    if (!await isFile(target)) continue;
    if (/\.exe$/i.test(target)) return {command:target,args:[]};
    if (/(?:\.[cm]?js|[\\/][^\\/.]+)$/i.test(target)) return {command:process.execPath,args:[target]};
  }
  return undefined;
}
async function isFile(path:string) {
  try {return (await stat(path)).isFile();} catch {return false;}
}

// The JVM 9+ module access enabled by Apache's Windows launcher.
const jmeterOpens = ['java.desktop/sun.awt', 'java.desktop/sun.swing', 'java.desktop/javax.swing.text.html',
  'java.desktop/java.awt', 'java.desktop/java.awt.font', 'java.base/java.lang', 'java.base/java.lang.invoke',
  'java.base/java.lang.reflect', 'java.base/java.util', 'java.base/java.text', 'java.desktop/sun.awt.shell'];

function jarRuntime(java:ResolvedNativeTool) {
  const opens = Number(java.version.split('.')[0]) >= 9 ? jmeterOpens.map(pkg => `--add-opens=${pkg}=ALL-UNNAMED`) : [];
  return {path:java.path, args:[...opens, '-jar']};
}

/** Resolve only installed, executable tools or the explicitly pinned managed distribution. */
export async function resolveNativeTool(name:NativeToolName,options:NativeToolOptions={}):Promise<ResolvedNativeTool> {
  if (!['k6','jmeter','java','vegeta'].includes(name)) throw new PrerequisiteError(`Unsupported native tool ${name}`);
  const env:NodeJS.ProcessEnv = {...process.env, ...options.env};
  if (process.platform === 'win32') {
    // A copy of process.env is case-sensitive even on Windows, where PATH is commonly named Path.
    for (const [key, value] of [...Object.entries(process.env), ...Object.entries(options.env ?? {})]) {
      if (key !== key.toUpperCase()) delete env[key];
      env[key.toUpperCase()] = value;
    }
  }
  const pathEnv=options.pathEnv ?? env.PATH ?? '';
  env.PATH=pathEnv;
  let java:ResolvedNativeTool|undefined;
  if (name==='jmeter') {
    java=await resolveNativeTool('java',{...options,configuredPath:options.javaPath,manifest:undefined});
    // Let Apache use /usr/libexec/java_home when PATH resolves to the macOS system shim.
    if (!(process.platform === 'darwin' && java.path === '/usr/bin/java' && !env.JAVA_HOME)) {
      env.JAVA_HOME=dirname(dirname(await realpath(java.path)));
    }
  }
  const configured=options.configuredPath ?? (name==='java' ? undefined : env[`MINIPERF_${name.toUpperCase()}_PATH`]);
  if (configured !== undefined && (!configured || !isAbsolute(configured))) throw new PrerequisiteError(`Configured ${name} path must be absolute`);
  const existing = configured ?? (name==='java' && env.JAVA_HOME
    ? join(env.JAVA_HOME,'bin',process.platform === 'win32' ? 'java.exe' : 'java') : await (name==='java' ? systemProgram : pathExecutable)(name,pathEnv));
  if (existing) {
    try {
      let path = existing;
      let prefixArgs:string[] = [];
      if (java && ['apachejmeter.jar','jmeter.bat'].includes(basename(existing).toLowerCase())) {
        await access(existing, constants.R_OK);
        const jar = basename(existing).toLowerCase() === 'jmeter.bat' ? join(dirname(existing), 'ApacheJMeter.jar') : existing;
        const runtime = jarRuntime(java);
        path = runtime.path;
        prefixArgs = [...runtime.args, jar];
      }
      const version = await probe(name,path,env,options.signal,prefixArgs);
      return {path,prefixArgs,version,source:configured ? 'configured' : 'path',env};
    } catch (error) {
      if (configured) throw new PrerequisiteError(`Configured ${name} executable failed version verification${error instanceof PrerequisiteError ? ': '+error.message : ''}`,{cause:error});
      throw error;
    }
  }
  const manifest=options.manifest ?? nativeToolManifests[`${name}:${process.platform}:${process.arch}`];
  // No Java and nothing to fetch: keep the message that the CLI and docs refer to.
  const noJava=()=>new PrerequisiteError('Java 8 or newer is required; install it or configure javaPath');
  if (name==='java' && !manifest) throw noJava();
  if (!manifest) throw new PrerequisiteError(`No managed ${name} distribution for ${process.platform}/${process.arch}; configure an installed executable`);
  if (!supported(name,manifest.version)) throw new PrerequisiteError(`Managed ${name} version is unsupported`);
  const cacheDir=options.cacheDir ?? join(env.XDG_CACHE_HOME || join(homedir(),'.cache'),'miniperf','tools');
  const urls=nativeDownloadUrls(manifest,options.mirror);
  const runtime = java && manifest.executable.toLowerCase().endsWith('.jar') ? jarRuntime(java) : undefined;
  const offlineJava=name==='java' && (options.downloadsDisabled || downloadsDisabled(env));
  const result=await installTool({name,version:manifest.version,sha256:manifest.sha256,urls,cacheDir,versionArgs:args[name],expectedVersion:manifest.version,versionPattern:patterns[name],archive:{format:manifest.format,executable:manifest.executable,links:manifest.links},offline:options.downloadsDisabled || downloadsDisabled(env),proxy:options.proxy,signal:options.signal,probeEnv:env,probeRuntime:runtime}).catch(error=>{throw offlineJava ? noJava() : error;});
  return {path:runtime?.path ?? result.path, prefixArgs:runtime ? [...runtime.args,result.path] : [], version:result.version,source:'managed',env};
}

// An explicit distribution must never acquire fallback hosts from the built-in catalog.
export function nativeDownloadUrls(manifest: NativeManifest, mirror?: string): string[] {
  const urls = new Set<string>();
  if (mirror) {
    try {
      const file = basename(new URL(manifest.url).pathname);
      urls.add(new URL(file, mirror.endsWith('/') ? mirror : mirror + '/').href);
    } catch { throw new PrerequisiteError('Invalid native tool mirror'); }
  }
  urls.add(manifest.url);
  if (manifest === jmeter || manifest === jmeterJar) {
    for (const base of ['https://dlcdn.apache.org', 'https://archive.apache.org/dist', 'https://repo.huaweicloud.com/apache'])
      urls.add(base + '/jmeter/binaries/' + basename(new URL(manifest.url).pathname));
  }
  return [...urls];
}
