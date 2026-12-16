import { pythonChildEnvironment } from './python-environment.js';
import { execFile } from 'node:child_process';
import { chmod, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import * as tar from 'tar';
import { cachedPackageFile, PrerequisiteError } from '../tools.js';
import { cliLauncher, downloadsDisabled, pathExecutable } from '../native-tools.js';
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

/** Windows runs an installed Mocha or Newman JavaScript entrypoint through Node for both probes and workloads. */
export function functionalCommand(executor: string, command: string, args: string[]) {
  if (process.platform === 'win32' && (executor === 'mocha' || executor === 'newman') && isAbsolute(command) && /\.[cm]?js$/i.test(command)) {
    return { file:process.execPath, args:[command, ...args] };
  }
  return { file:command, args };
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
    const invocation = functionalCommand(name, command, interpreter ? ['-c', robotProbe] : ['--version']);
    const env = name === 'pytest' || name === 'robot' ? await pythonChildEnvironment(command,cwd,process.env,signal) : process.env;
    banner = (await exec(invocation.file, invocation.args, {cwd, env, signal, timeout:10_000})).stdout;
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

async function discover(name: FunctionalToolName): Promise<string | undefined> {
  const pathEnv = process.env.PATH ?? '';
  // npm installs Mocha and Newman on Windows as NAME.cmd, which spawn cannot start. Use the file it points to.
  if (process.platform === 'win32' && (name === 'mocha' || name === 'newman')) {
    const launch = await cliLauncher(name, pathEnv);
    return launch && (launch.args[0] ?? launch.command);
  }
  return pathExecutable(name, pathEnv);
}

interface InstallOptions { workDir:string; cacheDir:string; offline:boolean; mirror?:string; proxy?:string; signal?:AbortSignal }

async function installPython(name: 'pytest' | 'robot', options: InstallOptions): Promise<string> {
  const {workDir, cacheDir, offline, proxy, signal, mirror} = options;
  if (!await pathExecutable('python3', process.env.PATH ?? '')) throw new PrerequisiteError(`Python 3 is required for ${name}`);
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
      await tar.x({file:path, cwd:workDir, strip:2, strict:true, filter:(entry, info) =>
        info.type === 'File' && /^pyyaml-6\.0\.3\/lib\/yaml\/[A-Za-z_]+\.py$/.test(entry)});
      imports.push(workDir);
    }
  }
  // xdist workers import pytest before they receive the controller's sys.path.
  const entrypoint = name === 'pytest' ? `if '-n' in sys.argv:
    import os
    os.environ['PYTHONPATH'] = os.pathsep.join(${JSON.stringify(imports)} + ([os.environ['PYTHONPATH']] if os.environ.get('PYTHONPATH') else []))
from pytest import console_main
sys.exit(console_main())` : 'from robot import run_cli\nrun_cli()';
  const command = join(workDir, name);
  await writeFile(command, `#!/usr/bin/env python3\nimport sys\nsys.path[:0] = ${JSON.stringify(imports)}\n${entrypoint}\n`, {mode:0o700});
  return command;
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
    try { await exec('npm', [...args, '--registry', registry], {cwd:workDir, env, signal, timeout:120_000}); break; }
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
  if (process.platform !== 'linux' || !['x64', 'arm64'].includes(process.arch)) throw new PrerequisiteError(`No managed ${name} distribution for ${process.platform}/${process.arch}`);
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
  const options = {workDir, cacheDir, offline, mirror, proxy:stringSetting(settings, 'proxy'), signal};
  const binary = name === 'pytest' || name === 'robot' ? await installPython(name, options) : await installNpm(name, options);
  const version = await probe(name, binary, workDir, signal);
  if (version !== pinned[name]) throw new PrerequisiteError(`Unexpected managed ${name} version ${version}`);
  return {path:binary, version, source:'managed'};
}
