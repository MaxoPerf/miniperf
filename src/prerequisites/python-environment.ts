import { AsyncLocalStorage } from 'node:async_hooks';
import { homedir } from 'node:os';
import { execFile } from 'node:child_process';
import { open, stat } from 'node:fs/promises';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { pathExecutable } from '../native-tools.js';

const exec = promisify(execFile);
export const pythonVersionPattern = /^\d+\.\d+\.\d+[a-zA-Z0-9.+-]*$/;
const pythonName = /^python(?:w|\d+(?:\.\d+)*)?(?:\.exe)?$/i;
const targets = new Map<string, number>();
const artifactPackages = new AsyncLocalStorage<string>();

export function withPythonPackageScope<T>(artifactsDir: string, run: () => T): T {
  return artifactPackages.run(resolve(artifactsDir,'python-packages'), run);
}

export function registerPythonTarget(path: string): () => void {
  path = resolve(path);
  targets.set(path, (targets.get(path) ?? 0) + 1);
  return () => {
    const count = targets.get(path)! - 1;
    if (count) targets.set(path, count);
    else targets.delete(path);
  };
}

async function launcherInterpreter(command: string, cwd: string, env: NodeJS.ProcessEnv) {
  // The launcher runs in cwd, so its relative PATH entries are relative to cwd.
  const search = (env.PATH ?? (process.platform === 'win32' ? env.Path : undefined) ?? '')
    .split(delimiter).filter(Boolean).map(entry => resolve(cwd,
      process.platform === 'win32' ? entry.replace(/^"(.*)"$/, '$1') : entry)).join(delimiter);
  const file = /[/\\]/.test(command) ? resolve(cwd, command) : await pathExecutable(command, search);
  if (!file) return;
  if (pythonName.test(basename(file))) return file;
  // pip's Windows console launchers live beside the virtual environment's python.exe.
  if (process.platform === 'win32' && file.toLowerCase().endsWith('.exe')) {
    return pathExecutable('python', dirname(file));
  }
  if (!(await stat(file)).isFile()) return;
  const input = await open(file, 'r');
  let prefix: string;
  try {
    const bytes = Buffer.alloc(4096);
    const { bytesRead } = await input.read(bytes);
    prefix = bytes.toString('utf8', 0, bytesRead);
  } finally { await input.close(); }
  const first = /^#!\s*([^\r\n]+)/.exec(prefix)?.[1]?.trim();
  if (!first) return;
  const [interpreter, name] = first.split(/\s+/);
  if (interpreter && basename(interpreter) === 'env' && name && pythonName.test(name)) return pathExecutable(name, search);
  if (interpreter && pythonName.test(basename(interpreter))) return interpreter;
  // pip emits a shell trampoline when the interpreter path is long or contains spaces.
  const trampoline = /^#!\/bin\/sh\r?\n'''exec' (?:"([^"\r\n]+)"|([^\s]+)) "\$0" "\$@"/.exec(prefix);
  const target = trampoline?.[1] ?? trampoline?.[2];
  return target && pythonName.test(basename(target)) ? target : undefined;
}

/** Choose only the package directories owned by this Python child. Preserve other search path entries and their order. */
export async function pythonChildEnvironment(command: string, cwd: string, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<NodeJS.ProcessEnv> {
  if (!targets.size) return env;
  const key = process.platform === 'win32' ? Object.keys(env).find(key => key.toUpperCase() === 'PYTHONPATH') ?? 'PYTHONPATH' : 'PYTHONPATH';
  const current = env[key]?.split(delimiter) ?? [];
  const managed = new Set(targets.keys());
  const keep = current.filter(path => !managed.has(resolve(cwd, path)));
  const clean = { ...env };
  if (key !== 'PYTHONPATH') delete clean[key];
  if (keep.length) clean.PYTHONPATH = keep.join(delimiter);
  else delete clean.PYTHONPATH;

  let version: string | undefined;
  try {
    const interpreter = await launcherInterpreter(command, cwd, clean);
    if (interpreter) {
      const probe = await exec(interpreter, ['-I', '-S', '-c', 'import sys; print(sys.version.split()[0])'],
        { cwd, env:clean, signal, timeout:5000, maxBuffer:4096 });
      version = probe.stdout.trim();
      if (!pythonVersionPattern.test(version)) throw new Error('Invalid Python interpreter version');
    }
  } catch (error) {
    signal?.throwIfAborted();
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  // An opaque launcher keeps its inherited packages, but must not see the
  // temporary targets of a different concurrent MiniPerf session.
  const local = artifactPackages.getStore();
  const persistent = join(homedir(), '.miniperf', 'python-packages');
  const matches = (path: string) => (!version || basename(path) === version) && (!local || dirname(path) === local || dirname(path) === persistent);
  const selected = current.filter(path => !managed.has(resolve(cwd,path)) || matches(resolve(cwd,path)));
  if (version) {
    const seen = new Set(selected.map(path => resolve(cwd, path)));
    for (const path of managed) if (matches(path) && !seen.has(path)) selected.push(path);
  }
  if (selected.length) clean.PYTHONPATH = selected.join(delimiter);
  return clean;
}
