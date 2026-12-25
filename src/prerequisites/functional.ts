import { pythonChildEnvironment } from './python-environment.js';
import { execFile } from 'node:child_process';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, delimiter, isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import * as tar from 'tar';
import { cachedPackageFile, PrerequisiteError } from '../tools.js';
import { cliLauncher, downloadsDisabled, pathExecutable } from '../native-tools.js';
import { installEngine } from '../installers/index.js';
import { pythonProgram } from '../installers/python.js';
import { npmInvocation } from './npm.js';
import mochaLock from './mocha-lock.json' with { type: 'json' };
import newmanLock from './newman-lock.json' with { type: 'json' };
import pytestWheels from './pytest-wheels.json' with { type: 'json' };
import robotPackages from './robot-packages.json' with { type: 'json' };

const exec = promisify(execFile);
const locks = { mocha: mochaLock, newman: newmanLock };
const pinned = {
  mocha: mochaLock.packages[''].dependencies.mocha,
  newman: newmanLock.packages[''].dependencies.newman,
  pytest: '8.3.4',
  robot: '7.2.2',
};
export type FunctionalToolName = keyof typeof pinned;
export function isFunctionalTool(name: string): name is FunctionalToolName {
  return Object.hasOwn(pinned, name);
}

function stringSetting(settings: Record<string, unknown>, key: string): string | undefined {
  const value = settings[key];
  if (value !== undefined && (typeof value !== 'string' || !value.trim())) throw new PrerequisiteError(`${key} must be a non-empty string`);
  return value as string | undefined;
}

/**
 * Managed pytest and Robot run the same way on every system: `python -m <module>` with the locked wheels on PYTHONPATH
 * (a script with a shebang line cannot start on Windows). The key is the unique path that `resolveFunctionalTool` returned.
 */
const managedPython = new Map<string, {python:string; module:string; imports:string[]}>();

/** How to start a functional tool: a managed one through its Python, Mocha or Newman on Windows through Node, any other as it is. */
export function functionalCommand(executor: string, command: string, args: string[], env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform) {
  const managed = managedPython.get(command);
  if (managed) {
    const key = process.platform === 'win32' ? Object.keys(env).find(name => name.toUpperCase() === 'PYTHONPATH') ?? 'PYTHONPATH' : 'PYTHONPATH';
    // PYTHONSAFEPATH keeps `-m` from putting the project folder first on sys.path (Python 3.11 and later; older ones ignore it).
    return { file:managed.python, args:['-m', managed.module, ...args],
      env:{...env, [key]:[...managed.imports, env[key]].filter(Boolean).join(delimiter), PYTHONSAFEPATH:'1'} };
  }
  if (platform === 'win32' && ['mocha', 'newman', 'playwright', 'wdio'].includes(executor) && isAbsolute(command) && /\.[cm]?js$/i.test(command)) {
    return { file:process.execPath, args:[command, ...args], env };
  }
  return { file:command, args, env };
}

// The interpreter launch path imports Robot directly from the generated driver.
// Keep Python's -c mode from introducing a project-local robot.py ahead of it.
const robotProbe = `import sys
if sys.path and sys.path[0] == '':
    del sys.path[0]
from robot import run, __version__
from robot.output.logger import LOGGER
from robot.output.loglevel import LogLevel
from robot.output.outputfile import OutputFile
print("Robot Framework", __version__)`;

async function probe(name: FunctionalToolName, command: string, cwd: string, signal?: AbortSignal, interpreter = false, discovered = false): Promise<string> {
  let banner: string;
  try {
    const env = name === 'pytest' || name === 'robot' ? await pythonChildEnvironment(command,cwd,process.env,signal) : process.env;
    const invocation = functionalCommand(name, command, interpreter ? ['-c', robotProbe] : ['--version'], env);
    banner = (await exec(invocation.file, invocation.args, {cwd, env:invocation.env, signal, timeout:10_000})).stdout;
  } catch (error) {
    signal?.throwIfAborted();
    // Robot reserves 251 for successful help and version requests.
    const failure = error as {code?:number; stdout?:string};
    if (name !== 'robot' || interpreter || failure.code !== 251 || !failure.stdout) {
      // Name the program that failed: a stale install found on PATH shadows the managed distribution.
      // A configured program's stderr can quote project code, so only a PATH discovery explains itself.
      const stderr = discovered ? (error as {stderr?:string}).stderr?.trim().split('\n').at(-1)?.slice(0, 200) : undefined;
      throw new PrerequisiteError(`Could not verify the ${name} executable ${command}${stderr ? ` (${stderr})` : ''}; repair or remove it, or set modules.${name}.path`, {cause:error});
    }
    banner = failure.stdout;
  }
  const version = (name === 'robot' ? /^Robot Framework (\d+\.\d+(?:\.\d+)?)(?=\s|$)/m : /^(?:pytest\s+)?(\d+\.\d+\.\d+)\s*$/m).exec(banner)?.[1];
  if (!version) throw new PrerequisiteError(`Unrecognized ${name} version`);
  return version;
}

/** The script that npm's `NAME.cmd` points to. Windows cannot spawn the `.cmd` of a project's own program (Playwright, WebdriverIO, Mocha, Newman) without a shell, so Node runs the script. */
export async function windowsScript(name: string, pathEnv: string, platform: NodeJS.Platform = process.platform): Promise<string | undefined> {
  if (platform !== 'win32') return undefined;
  const launch = await cliLauncher(name, pathEnv, platform);
  return launch && (launch.args[0] ?? launch.command);
}

async function discover(name: FunctionalToolName): Promise<string | undefined> {
  const pathEnv = process.env.PATH ?? '';
  if (name === 'mocha' || name === 'newman') { const script = await windowsScript(name, pathEnv); if (script) return script; }
  return pathExecutable(name, pathEnv);
}

interface InstallOptions { workDir:string; cacheDir:string; offline:boolean; mirror?:string; proxy?:string; signal?:AbortSignal }

async function installPython(name: 'pytest' | 'robot', options: InstallOptions): Promise<string> {
  const {workDir, cacheDir, offline, proxy, signal, mirror} = options;
  // The wheels are pure Python, so any Python 3.8 or later runs them: the one on PATH, or the private CPython of the MiniPerf cache.
  const python = await pythonProgram({names:process.platform === 'win32' ? ['python'] : ['python3'], env:process.env, cacheDir, offline, proxy, mirror, signal,
    accept:async program => exec(program, ['-I', '-c', 'import sys; sys.exit(sys.version_info < (3, 8))'], {signal, timeout:10_000}).then(() => true, () => false)});
  const imports: string[] = [];
  for (const {url, sha256} of name === 'pytest' ? pytestWheels : robotPackages) {
    const file = basename(new URL(url).pathname);
    const urls = mirror ? [new URL(file, mirror).href, url] : [url];
    const path = await cachedPackageFile(join(cacheDir, 'python', sha256, file), {urls, sha256, offline, proxy, signal});
    if (file.endsWith('.whl')) {
      // These pure-Python wheels support zipimport directly from their verified bytes.
      imports.push(path);
    } else {
      // Robot YAML variables use the portable Python implementation in the official PyYAML sdist.
      const site = join(workDir, 'yaml-site');
      await mkdir(site, {recursive:true});
      await tar.x({file:path, cwd:site, strip:2, strict:true, filter:(entry, info) =>
        info.type === 'File' && /^pyyaml-6\.0\.3\/lib\/yaml\/[A-Za-z_]+\.py$/.test(entry)});
      imports.push(site);
    }
  }
  const command = join(workDir, name);
  managedPython.set(command, {python, module:name, imports});
  return command;
}

/**
 * Selenium and Apiritif tests run under pytest with their Python packages. On a machine with no pytest, they come from the locked
 * package set (all of it, for Python 3.11) in the MiniPerf cache. A pytest on PATH, a configured one or a `command` is the user's.
 */
export async function resolvePytestPackages(name: 'selenium' | 'apiritif', settings: Record<string, unknown>, workDir: string, signal?: AbortSignal) {
  const configured = stringSetting(settings, 'path') ?? process.env.MINIPERF_PYTEST_PATH;
  if (configured) return {path:configured, source:'configured'};
  const onPath = await pathExecutable('pytest', process.env.PATH ?? '');
  if (onPath) return {path:'pytest', source:'path'};
  const options = managedOptions(settings, workDir, signal);
  const python = await pythonProgram({names:process.platform === 'win32' ? ['python'] : ['python3.11', 'python3'], env:process.env, ...options,
    accept:async program => (await exec(program, ['-I', '-c', 'import sys; print("%d.%d" % sys.version_info[:2])'], {signal, timeout:10_000}).catch(() => ({stdout:''}))).stdout.trim() === '3.11'});
  // Its own folder: `<cache>/python` already holds the downloaded wheels of the other managed runners.
  const toolsDir = join(options.cacheDir, 'engines');
  await installEngine(name, {toolsDir, python, offline:options.offline, proxy:options.proxy, mirror:options.mirror, signal});
  const command = join(workDir, 'pytest');
  managedPython.set(command, {python, module:'pytest', imports:[join(toolsDir, 'python')]});
  return {path:command, source:'managed'};
}

async function installNpm(name: keyof typeof locks, options: InstallOptions): Promise<string> {
  const {workDir, cacheDir, offline, mirror, proxy, signal} = options;
  const lock = locks[name];
  await writeFile(join(workDir, 'package.json'), JSON.stringify({...lock.packages[''], private:true}));
  await writeFile(join(workDir, 'package-lock.json'), JSON.stringify(lock));
  // npm checks the committed SRI of each tarball while installing into this fresh directory.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^npm_config_/i.test(key)));
  if (proxy) { env.npm_config_proxy = proxy; env.npm_config_https_proxy = proxy; }
  const args = ['ci', '--ignore-scripts', '--omit=optional', '--no-audit', '--no-fund', '--logs-max=0', '--no-update-notifier', '--bin-links=false',
    '--cache', join(cacheDir, 'npm'), '--userconfig', join(workDir, 'user.npmrc'), '--globalconfig', join(workDir, 'global.npmrc')];
  if (offline) args.push('--offline');
  const upstream = 'https://registry.npmjs.org/';
  for (const registry of mirror && mirror !== upstream ? [mirror, upstream] : [upstream]) {
    try { const npm = await npmInvocation([...args, '--registry', registry], env); await exec(npm.file, npm.args, {cwd:workDir, env, signal, timeout:120_000}); break; }
    catch (error) {
      if (signal?.aborted || registry === upstream) {
        const code = /^npm (?:error|ERR!) code (\S+)/m.exec((error as {stderr?:string}).stderr ?? '')?.[1];
        throw new PrerequisiteError(offline ? `Tool ${name} is missing or corrupt in offline cache` : `Could not install the locked ${name} packages with npm${code ? ` (${code})` : ''}; check the network and proxy, set modules.${name}.mirror, or pre-populate the cache and set MINIPERF_DISABLE_DOWNLOADS=1`, {cause:error});
      }
    }
  }
  const command = join(workDir, 'node_modules', name, 'bin', name === 'mocha' ? 'mocha.js' : 'newman.js');
  await chmod(command, 0o700);
  return command;
}

/** Materialize locked packages in a private, disposable directory. Only verified downloads persist. */
export async function resolveFunctionalTool(name: FunctionalToolName, settings: Record<string, unknown>, workDir: string, signal?: AbortSignal, projectDir = process.cwd()) {
  const command = stringSetting(settings, 'command');
  const path = stringSetting(settings, 'path');
  const interpreter = name === 'robot' ? stringSetting(settings, 'interpreter') : undefined;
  if (interpreter) {
    if (path || command) throw new PrerequisiteError('Specify one Robot interpreter, command or path');
    const python = /[/\\]/.test(interpreter) ? resolve(projectDir,interpreter) : interpreter;
    return {path:python, version:await probe(name,python,projectDir,signal,true), source:'configured'};
  }
  if (path && command) throw new PrerequisiteError('Specify either command or path for the functional executor');
  const configured = path ?? process.env[`MINIPERF_${name.toUpperCase()}_PATH`];
  if (!command && configured !== undefined && !isAbsolute(configured)) throw new PrerequisiteError(`Configured ${name} path must be absolute`);
  const existing = command ? (/[/\\]/.test(command) ? resolve(projectDir, command) : command) : configured ?? await discover(name);
  if (existing) {
    const cwd = command && (name === 'pytest' || name === 'robot') ? projectDir : workDir;
    const source = configured || command ? 'configured' : 'path';
    return {path:existing, version:await probe(name, existing, cwd, signal, false, source === 'path'), source};
  }
  const options = managedOptions(settings, workDir, signal);
  const binary = name === 'pytest' || name === 'robot' ? await installPython(name, options) : await installNpm(name, options);
  const version = await probe(name, binary, workDir, signal);
  if (version !== pinned[name]) throw new PrerequisiteError(`Unexpected managed ${name} version ${version}`);
  return {path:binary, version, source:'managed'};
}

/** The cache folder, mirror, proxy and offline switch of a managed install, from the module settings and the environment. */
function managedOptions(settings: Record<string, unknown>, workDir: string, signal?: AbortSignal): InstallOptions {
  const cacheDir = resolve(stringSetting(settings, 'cache-dir') ?? join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'miniperf', 'tools'));
  if (settings['downloads-disabled'] !== undefined && typeof settings['downloads-disabled'] !== 'boolean') throw new PrerequisiteError('downloads-disabled must be boolean');
  const offline = settings['downloads-disabled'] === true || downloadsDisabled(process.env);
  let mirror = stringSetting(settings, 'mirror');
  if (mirror) {
    let url: URL;
    try { url = new URL(mirror); } catch { throw new PrerequisiteError('Invalid native tool mirror'); }
    if (!['https:','http:'].includes(url.protocol)) throw new PrerequisiteError('Invalid native tool mirror');
    if (!url.pathname.endsWith('/')) url.pathname += '/';
    mirror = url.href;
  }
  return {workDir, cacheDir, offline, mirror, proxy:stringSetting(settings, 'proxy'), signal};
}
