import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { pathExecutable } from '../native-tools.js';
import { PrerequisiteError } from '../tools.js';
import { installEngine } from './index.js';
import { runtimeProgram, runtimeVersions } from './pins-runtimes.js';

const exec = promisify(execFile);

export interface PythonOptions {
  /** Program names to look for on PATH, in order. */
  names: readonly string[];
  /** Whether a program found on PATH (or the private copy) can be used. */
  accept: (python: string) => Promise<boolean>;
  env: NodeJS.ProcessEnv;
  /** The MiniPerf tools folder. The private copy lives in `<cacheDir>/runtimes`, as for every other runtime. */
  cacheDir: string;
  offline: boolean;
  proxy?: string;
  mirror?: string;
  signal?: AbortSignal;
}

/**
 * The Python that MiniPerf runs a module with, on every system: one on PATH that `accept` approves, otherwise the pinned private CPython
 * from the cache (installed once, then used offline). The system is never changed.
 */
export async function pythonProgram(opts: PythonOptions): Promise<string> {
  const path = opts.env.PATH ?? opts.env.Path ?? '';
  for (const name of opts.names) {
    const found = await pathExecutable(name, path);
    // Without the command line developer tools, macOS's /usr/bin/python3 opens an install dialog when it starts. Never start it then.
    if (found === '/usr/bin/python3' && process.platform === 'darwin' && !await exec('xcode-select', ['-p']).then(() => true, () => false)) continue;
    if (found && await opts.accept(found)) return found;
  }
  const toolsDir = join(opts.cacheDir, 'runtimes');
  try { await installEngine('cpython', { toolsDir, offline: opts.offline, proxy: opts.proxy, mirror: opts.mirror, signal: opts.signal }); }
  catch (error) {
    if (opts.signal?.aborted) throw error;
    throw new PrerequisiteError(`No usable ${opts.names.join(' or ')} is on PATH, and MiniPerf could not set up its own CPython ${runtimeVersions.cpython}: `
      + `${error instanceof Error ? error.message : String(error)}${opts.offline ? '. Downloads are disabled; install CPython or unset MINIPERF_DISABLE_DOWNLOADS' : ''}`, { cause: error });
  }
  const python = runtimeProgram('cpython', join(toolsDir, 'cpython', runtimeVersions.cpython));
  if (!await opts.accept(python)) throw new PrerequisiteError(`The CPython ${runtimeVersions.cpython} that MiniPerf installed at ${python} cannot be used on this system`);
  return python;
}
