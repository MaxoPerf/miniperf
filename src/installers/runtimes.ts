import './playwright-platform.js';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { readdir } from 'node:fs/promises';
import { basename, delimiter, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { downloadsDisabled, pathExecutable } from '../native-tools.js';
import { systemProgram } from './system-program.js';
import { PrerequisiteError } from '../tools.js';
import { browserPin, driverTool, type BrowserTool } from './browsers.js';
import { classicInstalled, classicPin, classicProgram } from './classic.js';
import { installEngine } from './index.js';
import type { ClassicTool } from './pins-classic.js';
import { junitConsoleJar, testngJar } from './pins-jvm.js';
import { runtimeProgram, runtimeVersions, type RuntimeName } from './pins-runtimes.js';

/** What each runtime must provide on PATH before MiniPerf brings its own. JUnit and TestNG compile, so they need javac. */
const programs: Record<RuntimeName, readonly string[]> = { java: ['java', 'javac'], dotnet: ['dotnet'], cpython: ['python3'], java8: ['java'], maven: ['mvn'] };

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
  const found = await Promise.all(need.map(program => systemProgram(program, env[pathKey] ?? '', { platform })));
  if (found.every(Boolean)) return undefined;
  const dir = toolsDir(env);
  // With downloads off, a copy that is already in the cache still starts; a missing one stops and names the program.
  await installEngine(name, { toolsDir: dir, signal: opts.signal, proxy: opts.proxy, offline: downloadsDisabled(env) }).catch(error => {
    if (!downloadsDisabled(env)) throw error;
    throw new PrerequisiteError(`${name} (${need.filter((_, i) => !found[i]).join(', ')}) is not on PATH and downloads are disabled; install it or unset MINIPERF_DISABLE_DOWNLOADS`, { cause: error });
  });
  const root = join(dir, name, runtimeVersions[name]);
  const program = runtimeProgram(name, root, platform);
  env[pathKey] = [dirname(program), env[pathKey] ?? ''].filter(Boolean).join(delimiter);
  if (name === 'java') env.JAVA_HOME = dirname(dirname(program));
  if (name === 'dotnet') env.DOTNET_ROOT = root;
  return root;
}

const exec = promisify(execFile);

/** An engine from the table (Grinder) in the MiniPerf cache. Returns its folder. */
export async function ensureEngine(name: string, opts: { env?: NodeJS.ProcessEnv; signal?: AbortSignal; proxy?: string } = {}): Promise<string> {
  const dir = toolsDir(opts.env ?? process.env);
  const [entry] = await installEngine(name, { toolsDir: dir, signal: opts.signal, proxy: opts.proxy, offline: downloadsDisabled(opts.env ?? process.env) });
  return join(dir, name, entry!.version);
}

/** JUnit's console launcher jar, from the MiniPerf cache. */
export async function ensureJunitJar(opts: { env?: NodeJS.ProcessEnv; signal?: AbortSignal; proxy?: string } = {}): Promise<string> {
  return join(await ensureEngine('junit', opts).catch(error => { throw jvmFailure('JUnit', 'moduleSettings.consoleJar', opts.env, error); }), junitConsoleJar);
}

/** TestNG and the libraries it needs, as classpath entries, from the MiniPerf cache. */
export async function ensureTestngClasspath(opts: { env?: NodeJS.ProcessEnv; signal?: AbortSignal; proxy?: string } = {}): Promise<string[]> {
  const root = await ensureEngine('testng', opts).catch(error => { throw jvmFailure('TestNG', 'moduleSettings.testngClasspath', opts.env, error); });
  return [join(root, testngJar), join(root, 'lib', 'ext', '*')];
}
const jvmFailure = (tool: string, setting: string, env: NodeJS.ProcessEnv = process.env, cause: unknown) => !downloadsDisabled(env) ? cause
  : new PrerequisiteError(`${tool} is not in the MiniPerf cache and downloads are disabled; set ${setting}, or unset MINIPERF_DISABLE_DOWNLOADS`, { cause });

/**
 * The program of ab, Siege or Tsung. The copy in MINIPERF_TOOLS_DIR wins, then the program on PATH, then the copy that
 * MiniPerf downloads into its cache. `managed` is true when the copy is one of MiniPerf's builds.
 */
export async function ensureClassic(tool: ClassicTool, opts: { env?: NodeJS.ProcessEnv; signal?: AbortSignal } = {}): Promise<{ binary: string; managed: boolean }> {
  const env = opts.env ?? process.env, installed = classicInstalled(tool, env);
  if (installed) return { binary: installed, managed: true };
  const pathKey = Object.keys(env).find(key => key.toUpperCase() === 'PATH') ?? 'PATH';
  const found = await pathExecutable(tool, env[pathKey] ?? '');
  if (found) return { binary: found, managed: false };
  classicPin(tool); // a system without a build stops here with what to do instead
  const root = await ensureEngine(tool, { env, signal: opts.signal }).catch(error => {
    if (!downloadsDisabled(env)) throw error;
    throw new PrerequisiteError(`${tool} is not on PATH and downloads are disabled; install it, set MINIPERF_${tool.toUpperCase()}_PATH, or unset MINIPERF_DISABLE_DOWNLOADS`, { cause: error });
  });
  return { binary: join(root, classicProgram(tool, process.platform)), managed: true };
}

export type BrowserName = 'chrome' | 'firefox' | 'edge';
export interface BrowserPaths { binary?: string; driver?: string }

/** The version of a browser program. Windows programs print nothing for `--version`, so their file version is read instead. */
export async function browserVersion(binary: string, platform: NodeJS.Platform = process.platform): Promise<string | undefined> {
  if (platform === 'win32') {
    // Chrome and Edge keep their files in a folder named after the version. Two folders mean an update that waits for a restart: then the program is asked.
    const versions = (await readdir(dirname(binary)).catch(() => [])).filter(name => /^\d+\.\d+\.\d+\.\d+$/.test(name));
    if (versions.length === 1) return versions[0];
  }
  const text = platform === 'win32'
    ? (await exec('powershell', ['-NoProfile', '-NonInteractive', '-Command', '(Get-Item -LiteralPath $env:MINIPERF_BROWSER).VersionInfo.ProductVersion'],
        { env: { ...process.env, MINIPERF_BROWSER: binary }, timeout: 30_000 }).catch(() => ({ stdout: '' }))).stdout
    : (await exec(binary, ['--version'], { timeout: 30_000 }).catch(() => ({ stdout: '' }))).stdout;
  return /\d+\.\d+(?:\.\d+)*/.exec(text)?.[0];
}

/** The Edge that is installed on this machine. It wins over MiniPerf's own copy. */
export function findEdge(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | undefined {
  const files = platform === 'win32'
    ? [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter(Boolean).map(root => join(root!, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
    : platform === 'darwin' ? ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
    : ['/opt/microsoft/msedge/msedge', '/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable'];
  return files.find(file => existsSync(file));
}

/** What a Playwright command says about its failure. It writes some reasons to stdout. */
function installFailure(error: unknown): string {
  const { stdout, stderr } = error as { stdout?: string; stderr?: string };
  return ([stdout, stderr].filter(Boolean).join('\n').trim() || String(error)).slice(-300);
}

/** Linux browsers need system libraries. As root they are installed with Playwright's list; otherwise stop before the test with the one command. */
async function ensureLibraries(binary: string, kind: 'chromium' | 'firefox', signal?: AbortSignal): Promise<void> {
  if (process.platform !== 'linux') return;
  // Firefox loads its GTK and media libraries through libxul.so, which the program itself does not list. The browser's own libraries sit beside it.
  const libxul = join(dirname(binary), 'libxul.so');
  const env = { ...process.env, LD_LIBRARY_PATH: dirname(binary) };
  const missing = [...new Set((await Promise.all([binary, ...(existsSync(libxul) ? [libxul] : [])].map(file => exec('ldd', [file], { timeout: 30_000, env }).then(r => r.stdout, () => ''))))
    .flatMap(text => text.split('\n')).filter(line => line.includes('not found')).map(line => line.trim().split(' ')[0]!))];
  if (!missing.length) return;
  const core = dirname(createRequire(import.meta.url).resolve('playwright-core/package.json'));
  const version = (createRequire(import.meta.url)('playwright-core/package.json') as { version: string }).version;
  if (process.getuid?.() !== 0) throw new PrerequisiteError(`${basename(binary)} needs system libraries that are missing (${missing.join(', ')}). MiniPerf never asks for a password. Run once as root: npx playwright-core@${version} install-deps ${kind}`);
  await exec(process.execPath, [join(core, 'cli.js'), 'install-deps', kind], { signal, timeout: 600_000 })
    .catch(error => { throw new PrerequisiteError(`Could not install the system libraries of ${kind}: ${installFailure(error)}`, { cause: error }); });
}

/**
 * Why a Chrome or Edge from the MiniPerf cache may not start: Ubuntu 23.10 and later let only programs with an AppArmor profile open
 * the namespaces of the browser's sandbox. MiniPerf never turns the sandbox off on its own. Undefined when nothing blocks it.
 */
export function blockedSandbox(system: { platform?: string; uid?: number; restricted?: string } = {}): string | undefined {
  const { platform = process.platform, uid = process.getuid?.() } = system;
  if (platform !== 'linux' || uid === 0) return undefined;
  let { restricted } = system;
  if (restricted === undefined) try { restricted = readFileSync('/proc/sys/kernel/apparmor_restrict_unprivileged_userns', 'utf8'); } catch { return undefined; }
  return restricted.trim() !== '1' ? undefined
    : 'This Linux blocks the sandbox of a browser that is not installed system-wide. If the browser does not start, allow the browsers of MiniPerf once as root: https://miniperf.io/library/docs-native-tools.html#a-browser-that-ubuntu-does-not-start';
}
let sandboxTold = false;
function tellBlockedSandbox(): void {
  const reason = sandboxTold ? undefined : blockedSandbox();
  if (!reason) return;
  sandboxTold = true;
  process.stderr.write(`WARNING: ${reason}\n`);
}

/**
 * The browser and the driver that match it, for one test run. A browser the test names (`binary`) is used as it is and gets the driver of its
 * version. Otherwise the pinned browser comes from the MiniPerf cache. A driver the test names (`driver`) is used as it is.
 * An installed browser of another version than the pinned driver comes back without a driver: Selenium and WebdriverIO then fetch the one
 * that fits, which keeps working when Chrome or Edge updates itself.
 * Without downloads and without a cached copy nothing is changed, so the system's own browser handling stays in charge.
 * `driver: false` asks for the browser only. `sandbox: false` is for a caller that starts it without the sandbox, as Playwright does.
 */
export async function ensureBrowser(name: BrowserName, opts: { binary?: string; driver?: string | false; env?: NodeJS.ProcessEnv; signal?: AbortSignal; proxy?: string; sandbox?: false } = {}): Promise<BrowserPaths> {
  const env = opts.env ?? process.env, dir = toolsDir(env);
  const program = (tool: BrowserTool) => join(dir, tool, browserPin(tool).version, browserPin(tool).check);
  // Fetch one pinned tool when it is not cached yet. Undefined when downloads are off and the cache has nothing.
  const get = async (tool: BrowserTool) => {
    if (!existsSync(program(tool))) {
      if (downloadsDisabled(env)) return undefined;
      await installEngine(tool, { toolsDir: dir, signal: opts.signal, proxy: opts.proxy });
    }
    return program(tool);
  };
  let binary = opts.binary, version: string | undefined;
  const pinned = !binary && name !== 'firefox';
  // A browser and a driver that the test names both are used as they are, without running either.
  if (binary && opts.driver) return { binary, driver: opts.driver };
  if (binary) version = await browserVersion(binary);
  else if (name === 'edge') {
    // The Edge of the machine wins. Without one, Linux x64 and macOS get the official package unpacked into the cache; Windows ships Edge.
    binary = findEdge(env);
    if (binary) version = await browserVersion(binary);
    else {
      binary = await get('edge');
      if (!binary) throw new PrerequisiteError('Microsoft Edge is not installed and downloads are disabled; install Edge, or unset MINIPERF_DISABLE_DOWNLOADS so that MiniPerf can unpack its own copy');
      version = browserPin('edge').version;
      await ensureLibraries(binary, 'chromium', opts.signal);
    }
  } else {
    binary = await get(name);
    version = binary && browserPin(name).version;
    if (binary && name !== 'firefox') await ensureLibraries(binary, 'chromium', opts.signal);
    if (binary && name === 'firefox') await ensureLibraries(binary, 'firefox', opts.signal);
  }
  if (pinned && binary?.startsWith(dir) && opts.sandbox !== false) tellBlockedSandbox();
  if (opts.driver) return { binary, driver: opts.driver };
  if (!binary) return {};
  if (opts.driver === false) return { binary };
  let tool: ReturnType<typeof driverTool>;
  try { tool = driverTool(name, name === 'firefox' ? undefined : version); }
  catch (error) { if (downloadsDisabled(env)) throw error; return { binary }; }
  return { binary, driver: await get(tool) };
}

/** Playwright removes browsers that no registered Playwright version uses unless told not to; another version's browsers are not ours to remove. */
export const playwrightInstallEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({ ...env, PLAYWRIGHT_SKIP_BROWSER_GC: '1' });

export type PlaywrightProgram = 'chromium' | 'chromium-headless-shell' | 'firefox' | 'webkit' | 'chrome' | 'msedge' | 'ffmpeg';
/** Playwright browsers for the engine and for Playwright tests. Playwright's own cache is used, so a present install is reused. */
export async function ensurePlaywrightBrowser(id: PlaywrightProgram, opts: { env?: NodeJS.ProcessEnv; signal?: AbortSignal } = {}): Promise<string | undefined> {
  const env = opts.env ?? process.env;
  const require = createRequire(import.meta.url);
  const registry = require('playwright-core/lib/server/registry/index').registry;
  const found = () => { const path = registry.findExecutable(id)?.executablePath() as string | undefined; return path && existsSync(path) ? path : undefined; };
  let path = found();
  if (path) return path;
  // An installed Chrome or Edge is the user's. Without one, MiniPerf's own copy is used.
  if (id === 'msedge' || id === 'chrome') return (await ensureBrowser(id === 'chrome' ? 'chrome' : 'edge', { env, signal: opts.signal, driver: false, sandbox: false })).binary;
  const core = dirname(require.resolve('playwright-core/package.json'));
  // Another Playwright release would install revisions that this one does not start.
  const { version } = require('playwright-core/package.json') as { version: string };
  if (downloadsDisabled(env)) throw new PrerequisiteError(`${id} is not installed and downloads are disabled; unset MINIPERF_DISABLE_DOWNLOADS or run: npx playwright-core@${version} install ${id}`);
  await exec(process.execPath, [join(core, 'cli.js'), 'install', id], { env: playwrightInstallEnv(env), signal: opts.signal, timeout: 600_000 })
    .catch(error => { throw new PrerequisiteError(`Could not install ${id}: ${installFailure(error)}`, { cause: error }); });
  path = found();
  if (!path) throw new PrerequisiteError(`${id} is still missing after its install`);
  await ensureLibraries(path, id === 'firefox' ? 'firefox' : 'chromium', opts.signal);
  return path;
}

/** The `java` program for Grinder, which needs exactly Java 8: one on PATH if it is Java 8, otherwise the pinned copy from the cache. */
export async function ensureJava8(opts: { env?: NodeJS.ProcessEnv; signal?: AbortSignal; proxy?: string } = {}): Promise<string> {
  const env = opts.env ?? process.env;
  const system = await systemProgram('java', Object.entries(env).find(([key]) => key.toUpperCase() === 'PATH')?.[1] ?? '');
  // `java -version` writes to stderr, as `1.8.0_xxx` for Java 8 and `17.0.1` for newer ones.
  if (system && /version "1\.8\./.test((await exec(system, ['-version'], { timeout: 30_000 }).then(r => r.stderr, error => String((error as { stderr?: string }).stderr ?? '')))))
    return system;
  return runtimeProgram('java8', await ensureEngine('java8', opts));
}

/**
 * Maven for a build when none is on PATH. It is started through its class loader launcher, not its `mvn` or `mvn.cmd` script,
 * so the same command works on every system and needs no shell. Returns the program (Java) and the arguments to put before Maven's own.
 */
export async function managedMaven(env: NodeJS.ProcessEnv, project: string, signal?: AbortSignal): Promise<{ binary: string; args: string[]; repository: string } | undefined> {
  const path = Object.entries(env).find(([key]) => key.toUpperCase() === 'PATH')?.[1] ?? '';
  if (await pathExecutable('mvn', path)) return undefined;
  const home = await ensureEngine('maven', { env, signal });
  const java = env.JAVA_HOME ? join(env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java') : await systemProgram('java', path);
  if (!java) throw new PrerequisiteError('Maven needs Java, and no Java was found');
  return { binary: java, repository: join(dirname(dirname(home)), 'maven-repository'), args: ['-classpath', join(home, 'boot', 'plexus-classworlds-2.8.0.jar'), `-Dclassworlds.conf=${join(home, 'bin', 'm2.conf')}`,
    `-Dmaven.home=${home}`, `-Dmaven.multiModuleProjectDirectory=${project}`, 'org.codehaus.plexus.classworlds.launcher.Launcher'] };
}
