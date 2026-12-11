import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { LifecycleInstance } from '@maxoperf/miniperf-sdk';
import type { ShellOptions } from './shell.js';

// Several services may share the same interpreter and package directories in one run.
const addedPaths = new Map<string, number>();
function exposePath(path: string): () => void {
  const previous = process.env.PYTHONPATH;
  const paths = previous === undefined ? [] : previous.split(delimiter);
  if (paths.includes(path) && !addedPaths.has(path)) return () => {};
  if (!paths.includes(path)) process.env.PYTHONPATH = [...paths, path].join(delimiter);
  addedPaths.set(path, (addedPaths.get(path) ?? 0) + 1);
  return () => {
    const remaining = addedPaths.get(path)! - 1;
    if (remaining) { addedPaths.set(path, remaining); return; }
    addedPaths.delete(path);
    const keep = process.env.PYTHONPATH?.split(delimiter).filter(item => item !== path);
    if (keep?.length) process.env.PYTHONPATH = keep.join(delimiter);
    else delete process.env.PYTHONPATH;
  };
}

function requirements(raw: unknown): Map<string | null, string> {
  const result = new Map<string | null, string>();
  if (raw === undefined || raw === null) return result;
  if (!Array.isArray(raw)) throw new TypeError('pip-install packages must be a list');
  for (const entry of raw) {
    let name: unknown, version: unknown;
    if (typeof entry === 'string') [name, version] = entry.split('==', 2);
    else if (entry && typeof entry === 'object') ({ name, version } = entry);
    if (name == null && version) { result.set(null, String(version)); continue; }
    if (typeof name !== 'string' || !name.trim()) throw new TypeError('pip-install requires a package name');
    if (version != null && typeof version !== 'string' && typeof version !== 'number') throw new TypeError('Invalid pip-install package version');
    result.set(name, version ? String(version) : result.get(name) ?? '');
  }
  return result;
}

async function runPython(args: string[], cwd: string, signal: AbortSignal, readOutput = false) {
  signal.throwIfAborted();
  const child = spawn(process.platform === 'win32' ? 'python' : 'python3', args, {
    cwd, detached: process.platform !== 'win32', stdio: ['ignore', readOutput ? 'pipe' : 'ignore', 'ignore'],
    env: { ...process.env, PIP_DISABLE_PIP_VERSION_CHECK: '1' },
  });
  const kill = () => {
    if (!child.pid) return;
    try {
      if (process.platform === 'win32') child.kill('SIGKILL');
      else process.kill(-child.pid, 'SIGKILL');
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
  };
  const chunks: Buffer[] = [];
  let size = 0;
  const limit = 16 * 1024 * 1024;
  child.stdout?.on('data', (chunk: Buffer) => {
    size += chunk.length;
    if (size > limit) kill();
    else chunks.push(chunk);
  });
  signal.addEventListener('abort', kill, { once: true });
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', error => reject(new Error('Cannot start the Python interpreter for pip-install', { cause: error })));
      child.once('close', resolve);
    });
    signal.throwIfAborted();
    if (size > limit) throw new Error('pip-install inventory output exceeded the limit');
    return { code, output: Buffer.concat(chunks).toString('utf8') };
  } finally { signal.removeEventListener('abort', kill); }
}

const pythonVersionPattern = /^\d+\.\d+\.\d+[a-zA-Z0-9.+-]*$/;

async function pythonVersion(cwd: string, signal: AbortSignal): Promise<string> {
  const info = await runPython(['-c', 'import sys; print(sys.version.split()[0])'], cwd, signal, true);
  const version = info.output.trim();
  if (info.code !== 0 || !pythonVersionPattern.test(version)) throw new Error('Cannot determine the pip-install Python version');
  return version;
}

/** A previously installed target remains importable on later runs that omit the installer. */
export async function exposeExistingPythonPackages(cwd: string, artifactsDir: string, signal: AbortSignal): Promise<() => void> {
  const roots = [join(artifactsDir, 'python-packages'), join(homedir(), '.bzt', 'python-packages')];
  const candidates = new Set<string>();
  for (const root of roots) {
    try {
      for (const entry of await readdir(root, { withFileTypes: true })) {
        if ((entry.isDirectory() || entry.isSymbolicLink()) && pythonVersionPattern.test(entry.name)) candidates.add(entry.name);
      }
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
    }
  }
  if (!candidates.size) return () => {};
  let version: string;
  try { version = await pythonVersion(cwd, signal); }
  catch (error) {
    if (error instanceof Error && (error.cause as NodeJS.ErrnoException)?.code === 'ENOENT') return () => {};
    throw error;
  }
  if (!candidates.has(version)) return () => {};
  const release = roots.map(root => exposePath(join(root, version)));
  return () => { for (const restore of release) restore(); };
}

export function createPipInstallService(spec: Record<string, unknown>, options: ShellOptions): LifecycleInstance {
  if (!options.explicitUserConfig) throw new Error('pip-install requires an explicitly authored local configuration');
  const packages = requirements(spec.packages);
  const temporary = spec.temp ?? options.moduleSettings?.temp ?? true;
  if (typeof temporary !== 'boolean') throw new TypeError('pip-install temp must be a boolean');
  const release: Array<() => void> = [];
  let cleanup: string | undefined;
  return {
    async prepare({ signal }) {
      const invoke = (args: string[], readOutput = false) => runPython(args, options.projectDir, signal, readOutput);
      const version = await pythonVersion(options.projectDir, signal);
      const temporaryDir = join(options.artifactsDir, 'python-packages', version);
      const persistentDir = join(homedir(), '.bzt', 'python-packages', version);
      release.push(exposePath(temporaryDir), exposePath(persistentDir));
      if ((await invoke(['-m', 'pip', '--version'])).code !== 0) throw new Error('pip module not found for the selected Python interpreter');
      const target = temporary ? temporaryDir : persistentDir;
      if (packages.size) await mkdir(target, { recursive: true });
      const inventory = await invoke(['-m', 'pip', 'list', '--format=json'], true);
      if (inventory.code !== 0) throw new Error('Cannot list installed pip packages');
      const installed = new Map<string, string>((JSON.parse(inventory.output) as { name: string; version: string }[]).map(pkg => [pkg.name, pkg.version]));
      const missing = [...packages].filter(([name, pin]) => name === null || !installed.has(name) || (pin && pin !== installed.get(name)));
      if (!missing.length) return;
      if (temporary && process.platform !== 'win32') cleanup = target;
      if (packages.has(null)) {
        options.output('WARNING: pip-install requires a name for each pinned package, continuing without the installation');
        return;
      }
      const scratch = await mkdtemp(join(tmpdir(), 'miniperf-pip-'));
      try {
        const constraints = join(scratch, 'constraints.txt');
        await writeFile(constraints, 'setuptools==79.0.1\n', { mode: 0o600 });
        const args = missing.map(([name, pin]) => pin ? `${name}==${pin}` : String(name));
        const { code } = await invoke(['-m', 'pip', 'install', '-t', target, '-c', constraints, '--', ...args]);
        if (code !== 0) options.output(`WARNING: pip install failed (exit ${code ?? 'signal'}), continuing the run`);
        else options.output(`pip-install installed ${missing.length} requested package(s)`);
      } finally { await rm(scratch, { recursive: true, force: true }); }
    },
    check: () => false,
    async postProcess() {
      try { if (cleanup) await rm(cleanup, { recursive: true, force: true }); }
      finally { for (const restore of release.splice(0)) restore(); }
    },
  };
}
