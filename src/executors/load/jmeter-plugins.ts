import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { homedir } from 'node:os';
import { cachedPackageFile } from '../../tools.js';
import { downloadsDisabled, pathExecutable } from '../../native-tools.js';

export interface JmeterPluginFile {file:string; sha256:string; url:string}

export const jmeterCommonPlugin: JmeterPluginFile = {
  file:'cmn-0.6.jar',sha256:'1b951538abf489f0f8618ca599110f00283f42ba8c2ae52896b8f6547a3c0efb',
  url:'https://repo.maven.apache.org/maven2/kg/apc/jmeter-plugins-cmn-jmeter/0.6/jmeter-plugins-cmn-jmeter-0.6.jar',
};

export const jmeterConcurrencyPlugin: JmeterPluginFile = {
  file:'casutg-3.1.1.jar',sha256:'2a6bace601770a6932c691f7c1c9fd90b0925bfdaa7feb3dffac9cd86730bc4b',
  url:'https://repo.maven.apache.org/maven2/kg/apc/jmeter-plugins-casutg/3.1.1/jmeter-plugins-casutg-3.1.1.jar',
};

export const jmeterThroughputPlugin: JmeterPluginFile = {
  file:'tst-2.6.jar',sha256:'7ddcf371020fb7a4edaf9ed1f2a85a33ded8d388852fab859dfe99db89b13c1c',
  url:'https://repo.maven.apache.org/maven2/kg/apc/jmeter-plugins-tst/2.6/jmeter-plugins-tst-2.6.jar',
};

/** Maven Central serves the same pinned bytes from a second host; the digest is verified on every host. */
export function pluginUrls(jar:JmeterPluginFile, mirror?:string):string[] {
  const urls = [jar.url];
  if (new URL(jar.url).hostname === 'repo.maven.apache.org') urls.push(jar.url.replace('repo.maven.apache.org','maven-central.storage-download.googleapis.com'));
  if (mirror) urls.unshift(new URL(basename(new URL(jar.url).pathname), mirror.endsWith('/') ? mirror : mirror+'/').href);
  return urls;
}

/** Only a selected Apache launcher with its distribution entry jar identifies an installed library tree. */
export async function selectedJmeterHome(settings:Record<string,unknown>, env:NodeJS.ProcessEnv, selected?:string):Promise<string|undefined> {
  const launcher = selected ?? settings.path ?? env.MINIPERF_JMETER_PATH ?? await pathExecutable('jmeter',env.PATH ?? env.Path ?? '');
  if (typeof launcher !== 'string' || !isAbsolute(launcher)) return;
  try {
    const path = await realpath(launcher);
    const name = basename(path).toLowerCase();
    if (!['jmeter','jmeter.bat','jmeter.exe','apachejmeter.jar'].includes(name)) return;
    const bin = dirname(path);
    if (basename(bin).toLowerCase() !== 'bin') return;
    const home = name === 'jmeter' && env.JMETER_HOME ? env.JMETER_HOME : dirname(bin);
    if (!isAbsolute(home) || !(await stat(join(home,'bin','ApacheJMeter.jar'))).isFile()) return;
    return home;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

async function verifiedBytes(path:string, sha256:string, signal:AbortSignal) {
  const bytes = await readFile(path,{signal});
  if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw new Error(`JMeter plugin ${basename(path)} has an unexpected digest`);
  return bytes;
}

async function installedJar(home:string, jar:JmeterPluginFile, extension:boolean, signal:AbortSignal):Promise<boolean> {
  // Published names can differ from our cache filenames. Verify every matching copy on the JVM classpath.
  const names = new Set([jar.file,basename(new URL(jar.url).pathname)]);
  let found = false;
  for (const dir of ['lib/ext','lib']) {
    for (const name of names) {
      try { await verifiedBytes(join(home,dir,name),jar.sha256,signal); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
      // JMeter discovers sampler/function classes in lib/ext. Ordinary dependencies also load from lib.
      if (dir === 'lib/ext' || !extension) found = true;
    }
  }
  return found;
}

export async function prepareControlPlugins(destination:string, configuredDir:string | undefined,
  settings:Record<string,unknown>, env:NodeJS.ProcessEnv, signal:AbortSignal) {
  await stageJmeterPlugins([jmeterConcurrencyPlugin,jmeterCommonPlugin],destination,configuredDir,settings,env,signal);
}

export async function stageJmeterPlugins(files: readonly JmeterPluginFile[],
  destination:string, configuredDir:string | undefined, settings:Record<string,unknown>, env:NodeJS.ProcessEnv, signal:AbortSignal,
  home?:string, extensions?: ReadonlySet<string>, baselineCommon?:JmeterPluginFile) {
  if (!files.length) return false;
  function stringOption(key:string):string | undefined {
    if (settings[key] === undefined) return;
    if (typeof settings[key] !== 'string' || !settings[key]) throw new Error(`Invalid JMeter ${key}`);
    return settings[key] as string;
  }
  const offline = settings['downloads-disabled'];
  if (offline !== undefined && typeof offline !== 'boolean') throw new Error('Invalid JMeter downloads-disabled');
  const cache = stringOption('cache-dir') ?? join(env.XDG_CACHE_HOME || join(homedir(),'.cache'),'miniperf','tools');
  const mirror = stringOption('mirror');
  const proxy = stringOption('proxy');
  const cachePath = (jar:JmeterPluginFile) => join(cache,'jmeter-plugins',jar.sha256,jar.file);
  const present = async (jar:JmeterPluginFile) => {
    try { return (await stat(cachePath(jar))).isFile(); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
  };
  let staged = false;
  for (let jar of files) {
    signal.throwIfAborted();
    let bytes = configuredDir ? await verifiedBytes(join(configuredDir,jar.file),jar.sha256,signal) : undefined;
    if (home && await installedJar(home,jar,extensions?.has(jar.sha256) ?? false,signal)) continue;
    // The full install check resolves the shared dependency to 0.7. Reuse
    // that pin when available, preserving explicit and cold 0.6 installs.
    if (!configuredDir && baselineCommon && jar.sha256 === jmeterCommonPlugin.sha256) {
      if (home && await installedJar(home,baselineCommon,false,signal)) continue;
      if (!await present(jar) && await present(baselineCommon)) jar = baselineCommon;
    }
    const {file,sha256} = jar;
    if (!bytes) {
      const source = await cachedPackageFile(cachePath(jar),
        {urls:pluginUrls(jar,mirror),sha256,signal,proxy,offline:offline === true || downloadsDisabled(env)});
      bytes = await verifiedBytes(source,sha256,signal);
    }
    if (!staged) await mkdir(destination,{mode:0o700,recursive:true});
    await writeFile(join(destination,file),bytes,{mode:0o600,flag:'wx',signal});
    staged = true;
  }
  return staged;
}
