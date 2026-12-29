import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { access, constants, cp, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { devNull } from 'node:os';
import { downloadsDisabled } from '../native-tools.js';
import { systemProgram } from './system-program.js';
import { runtimePin, runtimeProgram, runtimeVersions } from './pins-runtimes.js';
import { cachedPackageFile, extractArchive, lock, PrerequisiteError, renameWhenUnlocked } from '../tools.js';
import { npmInvocation } from '../prerequisites/npm.js';
import { enginePins, pythonRows, type ArchivePin, type EnginePin, type NpmPin, type PythonPin } from './table.js';

const exec = promisify(execFile);
interface ToolFile { source: string; sha256?: string; integrity?: string }
interface ToolEntry { name: string; version: string; files: ToolFile[] }
/** `mirror` is tried before the publisher: a folder URL that serves the pinned files by name (and an npm registry for npm engines). */
export interface InstallOptions { toolsDir: string; signal?: AbortSignal; offline?: boolean; proxy?: string; mirror?: string; python?: string }

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const exists = (path: string) => stat(path).then(() => true, () => false);

/** `name` or `name@version`. An unknown engine or version stops with its name. */
export function selectPin(spec: string, table: typeof enginePins = enginePins): {name: string; pin: EnginePin} {
  const [name, version, ...rest] = spec.split('@');
  const pins = Object.hasOwn(table, name!) ? table[name!]!.map(make => make()) : undefined;
  if (!pins || rest.length) throw new PrerequisiteError(`Unknown engine ${JSON.stringify(spec)}; known: ${Object.keys(table).join(', ')}`);
  const pin = version === undefined ? pins[0] : pins.find(p => p.version === version);
  if (!pin) throw new PrerequisiteError(`${name} ${version} is not available; known versions: ${pins.map(p => p.version).join(', ')}`);
  return {name: name!, pin};
}

// A folder is done when its marker holds the digest of everything pinned for it. Then nothing is fetched.
async function done(dir: string, marker: string, check: string): Promise<boolean> {
  return await readFile(join(dir, '.miniperf-pin'), 'utf8').catch(() => '') === marker && await exists(join(dir, check));
}

/** The hosts that serve one pinned file, in order. Maven Central has a second host. Apache's own CDN is faster than its archive, but holds current releases only: an older Maven comes from Maven Central, whose second host refuses its ZIP. The last address holds the same files as Apache's archive, which can be down or very slow. The pinned SHA-256 decides whether a file is accepted. */
export function pinnedUrls(url: string): string[] {
  const at = new URL(url);
  if (at.hostname === 'repo1.maven.org') return [url, `https://maven-central.storage-download.googleapis.com${at.pathname}`];
  const copy = `https://repo.huaweicloud.com/apache${at.pathname.replace(/^\/dist/, '')}`;
  const maven = /^\/dist\/maven\/maven-3\/([^/]+)\/binaries\/([^/]+)$/.exec(at.pathname);
  if (at.hostname === 'archive.apache.org' && maven) return [`https://repo1.maven.org/maven2/org/apache/maven/apache-maven/${maven[1]}/${maven[2]}`, url, copy];
  if (at.hostname === 'archive.apache.org') return [`https://dlcdn.apache.org${at.pathname.replace(/^\/dist/, '')}`, url, copy];
  return [url];
}

async function fetchPinned(file: {url: string; sha256: string; file: string}, opts: InstallOptions) {
  const urls = [...(opts.mirror ? [new URL(file.file, opts.mirror).href] : []), ...pinnedUrls(file.url)];
  return cachedPackageFile(join(opts.toolsDir, '.downloads', file.sha256, file.file),
    {urls, sha256: file.sha256, proxy: opts.proxy, offline: opts.offline || downloadsDisabled(process.env), signal: opts.signal});
}

async function installArchive(name: string, pin: ArchivePin, opts: InstallOptions): Promise<ToolEntry> {
  const files = [pin.archive, ...(pin.extra ?? [])];
  const entry: ToolEntry = {name, version: pin.version, files: files.map(f => ({source: f.url, sha256: f.sha256}))};
  const target = join(opts.toolsDir, name, pin.version);
  const marker = sha(JSON.stringify(entry.files));
  if (await done(target, marker, pin.check)) return entry;
  await mkdir(dirname(target), {recursive: true});
  const stage = await mkdtemp(join(dirname(target), `.stage-${pin.version}-`));
  try {
    const file = await fetchPinned(pin.archive, opts);
    if (pin.unpack) await pin.unpack(file, stage, opts.signal);
    else await extractArchive(file, stage, pin.format, opts.signal, undefined, undefined, pin.links);
    const top = await readdir(stage);
    const root = top.length === 1 && (await stat(join(stage, top[0]!))).isDirectory() ? join(stage, top[0]!) : stage;
    for (const extra of pin.extra ?? []) await cp(await fetchPinned(extra, opts), join(root, 'lib', 'ext', extra.file));
    if (!await exists(join(root, pin.check))) throw new PrerequisiteError(`${name} ${pin.version} archive lacks ${pin.check}`);
    await writeFile(join(root, '.miniperf-pin'), marker);
    await rm(target, {recursive: true, force: true});
    await renameWhenUnlocked(root, target, opts.signal);
  } finally { await rm(stage, {recursive: true, force: true}); }
  return entry;
}

async function installNpm(name: string, pin: NpmPin, opts: InstallOptions): Promise<ToolEntry> {
  const packages = Object.entries(pin.lock.packages).filter(([path]) => path) as [string, {resolved: string; integrity: string}][];
  const entry: ToolEntry = {name, version: pin.version, files: packages.map(([, p]) => ({source: p.resolved, integrity: p.integrity}))};
  const target = join(opts.toolsDir, name, pin.version);
  const marker = sha(JSON.stringify(entry.files));
  if (await done(target, marker, pin.check)) return entry;
  if (opts.offline || downloadsDisabled(process.env)) throw new PrerequisiteError(`${name} is not installed and downloads are disabled`);
  const stage = await mkdtemp(join(opts.toolsDir, `.stage-${name}-`));
  try {
    await writeFile(join(stage, 'package.json'), JSON.stringify({...pin.lock.packages[''] as object, private: true}));
    await writeFile(join(stage, 'package-lock.json'), JSON.stringify(pin.lock));
    // npm checks the integrity of each tarball from the lock file.
    const env = {...process.env, ...(opts.proxy ? {npm_config_proxy: opts.proxy, npm_config_https_proxy: opts.proxy} : {})};
    // The mirror registry is tried first and the publisher's registry after it, as for every other pinned file.
    for (const registry of opts.mirror ? [opts.mirror, undefined] : [undefined]) {
      try {
        const npm = await npmInvocation(['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--cache', join(stage, '.npm-cache'), ...(registry ? ['--registry', registry] : [])], env);
        await exec(npm.file, npm.args, {cwd: stage, signal: opts.signal, timeout: 120_000, env});
        break;
      } catch (error) {
        if (registry && !opts.signal?.aborted) { await rm(join(stage, 'node_modules'), {recursive: true, force: true}); continue; }
        throw new PrerequisiteError(`npm could not install ${name}: ${String((error as {stderr?: string}).stderr ?? error).slice(0, 400)}`, {cause: error});
      }
    }
    await rm(join(stage, '.npm-cache'), {recursive: true, force: true});
    await writeFile(join(stage, '.miniperf-pin'), marker);
    await rm(target, {recursive: true, force: true});
    await mkdir(dirname(target), {recursive: true});
    await renameWhenUnlocked(stage, target, opts.signal);
  } finally { await rm(stage, {recursive: true, force: true}); }
  return entry;
}

async function installPython(name: string, pin: PythonPin, opts: InstallOptions): Promise<ToolEntry[]> {
  const rows = pin.rows ?? pythonRows();
  if (!rows.some(r => r.arch === process.arch)) throw new PrerequisiteError(`${name} has no managed packages for ${process.platform}/${process.arch}`);
  const target = join(opts.toolsDir, 'python');
  const marker = sha(JSON.stringify(rows.map(r => r.sha256)));
  const file = (r: typeof rows[number]) => ({source: r.url, sha256: r.sha256});
  const own = rows.filter(r => pin.packages.includes(r.name));
  const entries: ToolEntry[] = [{name, version: pin.version, files: own.map(file)}, {name: 'python', version: '3.11', files: rows.map(file)}];
  if (own.length !== pin.packages.length || own[0]!.version !== pin.version && own[0]!.name === pin.packages[0])
    throw new PrerequisiteError(`${name} ${pin.version} is missing from the package lock`);
  if (await readFile(join(target, '.miniperf-pin'), 'utf8').catch(() => '') === marker) return entries;
  const search = process.env.PATH ?? '';
  const windows = process.platform === 'win32';
  // The system CPython 3.11 wins. Without one, MiniPerf installs its own into the tools folder.
  const system = opts.python ?? await systemProgram('python3.11', search) ?? await systemProgram(windows ? 'python' : 'python3', search);
  const versionOf = async (python?: string) => python ? (await exec(python, ['-I', '-c', 'import sys;print("%d.%d" % sys.version_info[:2])']).catch(() => ({stdout: ''}))).stdout.trim() : '';
  let python = system;
  if (await versionOf(python) !== (pin.python ?? '3.11')) {
    if (opts.python) throw new PrerequisiteError(`${name} needs Python 3.11 for its locked packages; ${opts.python} is not 3.11`);
    const runtime = await installArchive('cpython', runtimePin('cpython'), opts);
    entries.push(runtime);
    python = runtimeProgram('cpython', join(opts.toolsDir, 'cpython', runtimeVersions.cpython));
  }
  const stage = await mkdtemp(join(opts.toolsDir, '.stage-python-'));
  try {
    const group = async (sdist: boolean) => {
      const lines: string[] = [];
      for (const r of rows.filter(row => Boolean((row as {sdist?: boolean}).sdist) === sdist)) {
        const file = await fetchPinned({url: r.url, sha256: r.sha256, file: decodeURIComponent(r.url.split('/').at(-1)!)}, opts);
        lines.push(`${pathToFileURL(file).href} --hash=sha256:${r.sha256}`);
      }
      if (!lines.length) return;
      await writeFile(join(stage, 'requirements.txt'), lines.join('\n') + '\n');
      // Source packages build against the setuptools and wheel that the first group installed.
      await exec(python!, ['-I', '-m', 'pip', '--isolated', '--disable-pip-version-check', '--no-cache-dir', 'install', '--no-index', '--no-deps',
        '--no-build-isolation', '--require-hashes', '--target', join(stage, 'site'), '-r', join(stage, 'requirements.txt')],
        {cwd: stage, signal: opts.signal, timeout: 120_000, env: {...process.env, PIP_CONFIG_FILE: devNull, ...(sdist ? {PYTHONPATH: join(stage, 'site')} : {})}})
        .catch(error => { throw new PrerequisiteError(`pip could not install the packages of ${name}: ${String((error as {stderr?: string}).stderr ?? error).slice(-400)}`, {cause: error}); });
    };
    await group(false); await group(true);
    await writeFile(join(stage, 'site', '.miniperf-pin'), marker);
    await rm(target, {recursive: true, force: true});
    await renameWhenUnlocked(join(stage, 'site'), target, opts.signal);
  } finally { await rm(stage, {recursive: true, force: true}); }
  return entries;
}

/** Install one engine into the folder and record it in `tools.json`. A second install fetches nothing. */
export async function installEngine(spec: string, opts: InstallOptions, table: typeof enginePins = enginePins): Promise<ToolEntry[]> {
  const {name, pin} = selectPin(spec, table);
  opts = {...opts, toolsDir: resolve(opts.toolsDir)};
  if (opts.mirror) {
    let url: URL;
    try { url = new URL(opts.mirror); } catch { throw new PrerequisiteError('Invalid native tool mirror'); }
    if (!['http:', 'https:'].includes(url.protocol)) throw new PrerequisiteError('Invalid native tool mirror');
    if (!url.pathname.endsWith('/')) url.pathname += '/';
    opts.mirror = url.href;
  }
  await mkdir(opts.toolsDir, {recursive: true});
  // One install at a time in a folder: two runs that start together share the downloads, the engine folders and tools.json.
  // A folder that only reads (an image with the tools in it) needs no lock.
  const release = await access(opts.toolsDir, constants.W_OK).then(() => true, () => false) ? await lock(join(opts.toolsDir, '.install.lock'), opts.signal) : undefined;
  try {
    const added = pin.kind === 'python' ? await installPython(name, pin, opts)
      : [await (pin.kind === 'archive' ? installArchive(name, pin, opts) : installNpm(name, pin, opts))];
    const path = join(opts.toolsDir, 'tools.json');
    const known: ToolEntry[] = (JSON.parse(await readFile(path, 'utf8').catch(() => '{"tools":[]}')).tools as ToolEntry[])
      .filter(t => !added.some(a => a.name === t.name && a.version === t.version));
    const text = JSON.stringify({tools: [...known, ...added].sort((a, b) => (a.name + a.version).localeCompare(b.name + b.version))}, null, 1) + '\n';
    if (text !== await readFile(path, 'utf8').catch(() => '')) await writeFile(path, text);
    return added;
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error;
    throw new PrerequisiteError(`${spec}: ${error instanceof Error ? error.message : String(error)}`, {cause: error});
  } finally {
    if (release) {
      // Windows holds a setup program for a moment after it ends. What is still held then is removed by the next install.
      try { await rm(join(opts.toolsDir, '.downloads'), {recursive: true, force: true, maxRetries: 10, retryDelay: 200}).catch(() => undefined); }
      finally { await release(); }
    }
  }
}
