import { pythonChildEnvironment } from './python-environment.js';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { devNull, homedir, tmpdir } from 'node:os';
import { basename, delimiter, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { downloadsDisabled, pathExecutable } from '../native-tools.js';
import { pythonProgram } from '../installers/python.js';
import { cachedPackageFile, PrerequisiteError } from '../tools.js';
import lock from './load-python-lock.json' with {type:'json'};

const exec = promisify(execFile);
type Engine = keyof typeof lock.engines;
type Settings = Record<string, unknown>;
type Artifact = {url:string; sha256:string};
// One file per package: `any`, or one for the system (`x64`/`arm64` on Linux, `darwin-arm64`, `win32-x64`, ...).
const packages: Record<string, Record<string, Artifact|undefined>> = lock.packages;
const systems = ['linux-x64','linux-arm64','darwin-x64','darwin-arm64','win32-x64'];

function option(settings: Settings, key: string): string | undefined {
  const value = settings[key];
  if (value !== undefined && (typeof value !== 'string' || !value.trim())) throw new PrerequisiteError(`${key} must be a non-empty string`);
  return value as string | undefined;
}

async function probe(name: Engine, path: string, env: NodeJS.ProcessEnv, cwd: string, signal?: AbortSignal, prefix: readonly string[] = []) {
  try {
    const childEnv = await pythonChildEnvironment(path,cwd,env,signal);
    const {stdout} = await exec(path, [...prefix, '--version'], {env:childEnv, cwd, signal, timeout:10_000});
    const version = (name === 'locust' ? /^locust\s+(\S+)/m : /^(\d+\.\S+)$/m).exec(stdout.trim())?.[1];
    if (version) return version;
  } catch (cause) {
    throw new PrerequisiteError(`Could not verify the ${name} executable`, {cause});
  }
  throw new PrerequisiteError(`Unrecognized ${name} version`);
}

/** Only verified distribution files persist. Return ownership of the disposable venv to the caller. */
export async function resolveLoadPython(name: Engine, settings: Settings, env: NodeJS.ProcessEnv, projectDir: string, signal?: AbortSignal) {
  const expected = option(settings, 'version');
  for (const key of ['downloads-disabled','auto-install']) {
    if (settings[key] !== undefined && typeof settings[key] !== 'boolean') throw new PrerequisiteError(`${key} must be boolean`);
  }
  const autoInstall = settings['auto-install'] ?? true;
  // Generated workloads and venv creation run outside the project. Pin the
  // executable used for the probe, including searches through a relative PATH.
  const search = (env.PATH ?? (process.platform === 'win32' ? env.Path : undefined) ?? '')
    .split(delimiter).filter(Boolean).map(entry => resolve(projectDir,
      process.platform === 'win32' ? entry.replace(/^"(.*)"$/, '$1') : entry)).join(delimiter);
  const executable = async (command: string) => /[/\\]/.test(command)
    ? resolve(projectDir, command) : search ? pathExecutable(command, search) : undefined;
  const override = option(settings, 'path') ?? option(env, `MINIPERF_${name.toUpperCase()}_PATH`);
  const path = await executable(override ?? name);
  if (override && !path) throw new PrerequisiteError(`Could not verify the ${name} executable`);
  if (path) {
    const version = await probe(name, path, env, projectDir, signal);
    if (!expected || version === expected) return {path, version, source:override ? 'configured' : 'path', workDir:undefined, prefix:[] as readonly string[]};
    if (override || !autoInstall) throw new PrerequisiteError(`Expected ${name} ${expected}, found ${version}`);
  }
  if (!autoInstall) throw new PrerequisiteError(`${name} executable is required`);
  const release = lock.engines[name];
  if (expected && expected !== release.version) throw new PrerequisiteError(`No managed distribution for ${name} ${expected}`);
  const arch = process.arch, windows = process.platform === 'win32';
  const system = `${process.platform}-${arch}`;
  if (!systems.includes(system)) throw new PrerequisiteError(`No managed ${name} distribution for ${process.platform}/${arch}`);
  const cacheDir = resolve(option(settings, 'cache-dir') ?? join(env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'miniperf', 'tools'));
  const mirrorSetting = option(settings, 'mirror');
  let mirror: URL | undefined;
  if (mirrorSetting) {
    try { mirror = new URL(mirrorSetting); } catch { throw new PrerequisiteError('Invalid native tool mirror'); }
    if (!['http:','https:'].includes(mirror.protocol)) throw new PrerequisiteError('Invalid native tool mirror');
    if (!mirror.pathname.endsWith('/')) mirror.pathname += '/';
  }
  const proxy = option(settings, 'proxy');
  const offline = settings['downloads-disabled'] === true || downloadsDisabled(env);
  // These are the highest minimum manylinux tags among the engine's locked wheels.
  const minimumLibc = name === 'locust' ? 26 : 17;
  const inspect = [
    'import platform, sys',
    'libc, version = platform.libc_ver()',
    `compatible = sys.maxsize > 2**32 and (sys.platform != "linux" or (libc == "glibc" and tuple(map(int, version.split(".")[:2])) >= (2, ${minimumLibc})))`,
    'print(sys.implementation.name, sys.version_info[:2] == (3, 11), platform.machine().lower(), compatible)',
  ].join('\n');
  const machine = arch === 'x64' ? /^(x86_64|amd64)$/ : /^(arm64|aarch64)$/;
  const options = {env, cwd:projectDir, signal, timeout:60_000};
  const usable = async (python: string) => {
    const [implementation, three11, cpu, compatible] = (await exec(python, ['-I','-c',inspect], options).catch(() => ({stdout:''}))).stdout.trim().split(' ');
    return implementation === 'cpython' && three11 === 'True' && machine.test(cpu ?? '') && compatible === 'True';
  };
  const configured = option(settings, 'python-path');
  let python: string | undefined;
  if (configured) {
    python = await executable(configured);
    if (!python || !await usable(python)) {
      signal?.throwIfAborted();
      throw new PrerequisiteError(`Managed ${name} requires CPython 3.11 for ${system}${process.platform === 'linux' ? `, glibc 2.${minimumLibc} or later` : ''}, and venv with ensurepip`);
    }
  // A usable CPython 3.11 on PATH wins; otherwise MiniPerf brings its own into the cache.
  } else python = await pythonProgram({names:windows ? ['python'] : ['python3.11','python3'], accept:usable, env:{...env, PATH:search}, cacheDir, offline, proxy, mirror:mirror?.href, signal});
  const files = [];
  for (const pkg of [...release.packages, ...(windows ? (release as {win32?:string[]}).win32 ?? [] : [])]) {
    const artifact = packages[pkg].any ?? packages[pkg][process.platform === 'linux' ? arch : system];
    if (!artifact) throw new PrerequisiteError(`No locked ${pkg} distribution for ${system}`);
    const {url, sha256} = artifact;
    const filename = basename(new URL(url).pathname);
    const urls = mirror ? [new URL(filename, mirror).href, url] : [url];
    const file = await cachedPackageFile(join(cacheDir, 'python', sha256, filename), {urls, sha256, proxy, offline, signal});
    files.push({wheel:file.endsWith('.whl'), requirement:`${pathToFileURL(file).href} --hash=sha256:${sha256}`});
  }
  const workDir = await mkdtemp(join(tmpdir(), 'miniperf-python-load-'));
  try {
    const local = join(workDir, windows ? 'Scripts' : 'bin', windows ? 'python.exe' : 'python');
    const installEnv = {...env, PIP_CONFIG_FILE:devNull};
    const installOptions = {...options, cwd:workDir, env:installEnv};
    await exec(python, ['-I','-m','venv',workDir], installOptions);
    const install = ['-I','-m','pip','--isolated','--disable-pip-version-check','--no-cache-dir','install','--no-index','--no-deps','--no-build-isolation','--require-hashes'];
    // Molotov publishes a source archive. Install its locked build backend before building it offline.
    const requirements = join(workDir, 'requirements.txt');
    for (const wheel of [true,false]) {
      const group = files.filter(file => file.wheel === wheel);
      if (!group.length) continue;
      await writeFile(requirements, group.map(file => file.requirement).join('\n') + '\n', {mode:0o600});
      await exec(local, [...install, '-r', requirements], installOptions);
    }
    // One way on every system: the module runs with the environment's Python (a script with a shebang line cannot start on Windows).
    // Molotov has no `__main__`, so its entry function is started the same way.
    // On Windows asyncio has no signal handlers, and Molotov asks for one at its start. Without it, a stop ends the process, as Windows does.
    const prefix = name === 'locust' ? ['-m', 'locust']
      : ['-c', (windows ? 'import asyncio; asyncio.AbstractEventLoop.add_signal_handler = lambda *_: None; ' : '') + 'from molotov.run import main; main()'];
    const version = await probe(name, local, env, workDir, signal, prefix);
    if (version !== release.version) throw new Error(`Unexpected managed ${name} version ${version}`);
    return {path:local, version, source:'managed', workDir, prefix:prefix as readonly string[]};
  } catch (cause) {
    await rm(workDir, {recursive:true, force:true, maxRetries:5});
    signal?.throwIfAborted();
    throw new PrerequisiteError(`Could not install the verified ${name} distribution with the selected CPython interpreter`, {cause});
  }
}
