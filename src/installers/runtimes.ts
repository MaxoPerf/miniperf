import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { downloadsDisabled, pathExecutable } from '../native-tools.js';
import { PrerequisiteError } from '../tools.js';
import { installEngine } from './index.js';
import { runtimeProgram, runtimeVersions, type RuntimeName } from './pins-runtimes.js';

/** What each runtime must provide on PATH before MiniPerf brings its own. JUnit and TestNG compile, so they need javac. */
const programs: Record<RuntimeName, readonly string[]> = { java: ['java', 'javac'], dotnet: ['dotnet'], cpython: ['python3'] };

const toolsDir = (env: NodeJS.ProcessEnv) => join(env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'miniperf', 'tools', 'runtimes');

/**
 * Make a runtime available to this process. A runtime on PATH wins. Otherwise a pinned private copy is installed
 * into the MiniPerf cache and put first on PATH (with JAVA_HOME or DOTNET_ROOT) for this process only.
 * Returns the folder of the private copy, or undefined when the system provides it.
 */
export async function ensureRuntime(name: RuntimeName, opts: { need?: readonly string[]; env?: NodeJS.ProcessEnv; signal?: AbortSignal; proxy?: string; platform?: NodeJS.Platform } = {}): Promise<string | undefined> {
  const env = opts.env ?? process.env, platform = opts.platform ?? process.platform;
  const pathKey = Object.keys(env).find(key => key.toUpperCase() === 'PATH') ?? 'PATH';
  const need = opts.need ?? programs[name];
  const found = await Promise.all(need.map(program => pathExecutable(program, env[pathKey] ?? '', platform)));
  if (found.every(Boolean)) return undefined;
  if (downloadsDisabled(env)) throw new PrerequisiteError(`${name} (${need.filter((_, i) => !found[i]).join(', ')}) is not on PATH and downloads are disabled; install it or unset MINIPERF_DISABLE_DOWNLOADS`);
  const dir = toolsDir(env);
  await installEngine(name, { toolsDir: dir, signal: opts.signal, proxy: opts.proxy });
  const root = join(dir, name, runtimeVersions[name]);
  const program = runtimeProgram(name, root, platform);
  env[pathKey] = [dirname(program), env[pathKey] ?? ''].filter(Boolean).join(delimiter);
  if (name === 'java') env.JAVA_HOME = dirname(dirname(program));
  if (name === 'dotnet') env.DOTNET_ROOT = root;
  return root;
}
