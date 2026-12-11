import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { cachedPackageFile } from '../../tools.js';
import { downloadsDisabled } from '../../native-tools.js';

const plugins = [
  {file:'casutg-3.1.1.jar', artifact:'jmeter-plugins-casutg', version:'3.1.1', sha256:'2a6bace601770a6932c691f7c1c9fd90b0925bfdaa7feb3dffac9cd86730bc4b'},
  {file:'cmn-0.6.jar', artifact:'jmeter-plugins-cmn-jmeter', version:'0.6', sha256:'1b951538abf489f0f8618ca599110f00283f42ba8c2ae52896b8f6547a3c0efb'},
] as const;

export async function prepareControlPlugins(destination:string, configuredDir:string | undefined,
  settings:Record<string,unknown>, env:NodeJS.ProcessEnv, signal:AbortSignal) {
  const files = plugins.map(({file,artifact,version,sha256}) => ({
    file, sha256, url:`https://repo.maven.apache.org/maven2/kg/apc/${artifact}/${version}/${artifact}-${version}.jar`,
  }));
  await stageJmeterPlugins(files,destination,configuredDir,settings,env,signal);
}

export async function stageJmeterPlugins(files: readonly {file:string; sha256:string; url:string}[],
  destination:string, configuredDir:string | undefined, settings:Record<string,unknown>, env:NodeJS.ProcessEnv, signal:AbortSignal) {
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
  await mkdir(destination, {mode:0o700,recursive:true});
  for (const {file, url, sha256} of files) {
    signal.throwIfAborted();
    let source:string;
    if (configuredDir) {
      source = join(configuredDir,file);
    } else {
      const filename = new URL(url).pathname.split('/').at(-1)!;
      const urls = [url];
      if (mirror) urls.unshift(new URL(filename, mirror.endsWith('/') ? mirror : mirror+'/').href);
      source = await cachedPackageFile(join(cache,'jmeter-plugins',sha256,file),
        {urls,sha256,signal,proxy,offline:offline === true || downloadsDisabled(env)});
    }
    const bytes = await readFile(source,{signal});
    if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw new Error(`JMeter control plugin ${file} has an unexpected digest`);
    await writeFile(join(destination,file),bytes,{mode:0o600,flag:'wx',signal});
  }
}
