import { execFile, execFileSync } from 'node:child_process';
import {fetch} from './fetch.js';
import { createInterface } from 'node:readline/promises';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { SDK_VERSION } from '@maxoperf/miniperf-sdk';
import { satisfies, validRange } from 'semver';
import { CliArgumentError } from './arguments.js';
import { longOption } from './cli-options.js';
import { resolvePluginTrust, verifyPluginSignature, pluginSignatureFile } from './plugin-trust.js';
import { validate } from './schemas/index.js';
import { loadPlugins } from './plugins.js';
import { registeredParts } from './plugin-register.js';

export interface RegistryEntry { name: string; package: string; publisher: string; summary: string;
  kinds: readonly string[]; capabilities: readonly string[]; compatible: string; homepage?: string;
  deprecated: boolean; supersededBy?: string }
export interface RegistryIndex { schemaVersion: '1.0.0'; generated: string; plugins: readonly RegistryEntry[] }
export interface InstalledPlugin { name: string; version: string; sdkVersion: string; signed: boolean }

export function registryUrl(env: NodeJS.ProcessEnv = process.env): string {
  return env.MINIPERF_PLUGIN_REGISTRY_URL || 'https://miniperf.io/registry/index.json';
}
/** Same cache family as the native tools (`<cache>/miniperf/tools`). */
export function registryCacheFile(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'miniperf', 'plugin-registry', 'index.json');
}
function parseIndex(value: unknown): RegistryIndex {
  const errors = validate('plugin-registry-index', '1.0.0', value);
  if (errors.length) throw new Error(`Invalid plugin registry index: ${errors.join('; ')}`);
  return value as RegistryIndex;
}
export async function fetchIndex(url: string, cacheFile: string): Promise<RegistryIndex> {
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`Plugin registry ${url} answered HTTP ${response.status}`);
  const index = parseIndex(await response.json());
  await mkdir(dirname(cacheFile), { recursive: true });
  await writeFile(cacheFile, JSON.stringify(index));
  return index;
}
export async function loadCachedIndex(cacheFile: string): Promise<RegistryIndex | undefined> {
  try { return parseIndex(JSON.parse(await readFile(cacheFile, 'utf8'))); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
}
export function findIndexEntry(index: RegistryIndex, name: string): RegistryEntry | undefined {
  return index.plugins.find(entry => entry.name === name);
}
export function checkCompatible(entry: RegistryEntry, sdkVersion: string = SDK_VERSION): void {
  if (!validRange(entry.compatible)) throw new Error(`Registry entry ${entry.name} has an invalid compatible range "${entry.compatible}"`);
  if (!satisfies(sdkVersion, entry.compatible)) throw new Error(`Plugin ${entry.name} requires SDK ${entry.compatible}; host SDK is ${sdkVersion}`);
}
/** Plugins under the nearest node_modules: packages tagged `miniperf-plugin` or carrying a signature file.
 *  Reads package.json only and never executes plugin code. `signed` means the signature verifies against a trusted key. */
export async function installedPluginPackages(projectDir: string, env: NodeJS.ProcessEnv = process.env): Promise<InstalledPlugin[]> {
  const trust = { ...await resolvePluginTrust(undefined, env), allowUnsigned: false };
  let dir = resolve(projectDir);
  while (true) {
    const root = join(dir, 'node_modules');
    const names: string[] = [];
    try {
      for (const e of await readdir(root, { withFileTypes: true })) {
        if (e.name.startsWith('.')) continue;
        if (e.name.startsWith('@')) names.push(...(await readdir(join(root, e.name))).map(n => `${e.name}/${n}`));
        else names.push(e.name);
      }
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    if (names.length || dirname(dir) === dir) {
      const out: InstalledPlugin[] = [];
      for (const name of names.sort()) {
        let pkg: Record<string, any>;
        try { pkg = JSON.parse(await readFile(join(root, name, 'package.json'), 'utf8')); } catch { continue; }
        const hasSig = await readFile(join(root, name, pluginSignatureFile)).then(() => true, () => false);
        if (!hasSig && !(Array.isArray(pkg.keywords) && pkg.keywords.includes('miniperf-plugin'))) continue;
        const signed = await verifyPluginSignature(name, join(root, name), trust).then(() => hasSig, () => false);
        out.push({ name, version: String(pkg.version), sdkVersion: pkg.peerDependencies?.['@maxoperf/miniperf-sdk'] ?? 'unknown', signed });
      }
      return out;
    }
    dir = dirname(dir);
  }
}

const usage = 'Usage: miniperf plugin search QUERY [--kind KIND] [--json] [--offline]\n       miniperf plugin list [--built-in] [--json]\n       miniperf plugin verify PATH\n       miniperf plugin install NAME[@VERSION] [--yes] [--file PATH]\n       miniperf plugin update [NAME] [--yes]\n       miniperf plugin remove NAME';
const execFileP = promisify(execFile);
/** Every real node_modules mutation goes through here with --ignore-scripts: signatures cover only the top-level package. */
const npm = async (args: string[], cwd: string) => (await execFileP('npm', args, { cwd, maxBuffer: 16 << 20 })).stdout;

export interface InstallPreview { entry?: RegistryEntry; package: string; manifestId: string; version: string;
  capabilities: readonly string[]; optionalCapabilities: readonly string[]; kinds: readonly string[];
  /** Verified tarball in a scratch dir; `cleanup` removes it. */
  tarball: string; fromFile: boolean; cleanup: () => Promise<void> }
interface Declared { capabilities: string[]; optionalCapabilities: string[]; kinds: string[] }
const strings = (v: unknown): string[] => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
/** Static permission declaration: the package's own (signed) `miniperfPlugin` field, else the registry entry.
 *  The code-level manifest is never read here because that would execute the plugin before consent. */
function declared(pkg: Record<string, any>, entry?: RegistryEntry): Declared {
  const d = pkg.miniperfPlugin ?? {};
  return { capabilities: strings(d.capabilities ?? entry?.capabilities), optionalCapabilities: strings(d.optionalCapabilities), kinds: strings(d.kinds ?? entry?.kinds) };
}
function refuseEntry(entry: RegistryEntry | undefined): void {
  if (!entry) return;
  if (entry.supersededBy) throw new Error(`Plugin ${entry.name} is superseded by ${entry.supersededBy}; install that instead`);
  checkCompatible(entry);
  if (entry.deprecated) process.stderr.write(`Warning: plugin ${entry.name} is deprecated\n`);
}
const pkgNameOk = (n: string) => /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(n);
/** `npm pack` downloads the published tarball without installing it or running any script; verify + read it from there. */
async function packAndVerify(npmSpec: string, projectDir: string, label: string): Promise<{ dir: string; tarball: string; pkg: Record<string, any>; cleanup: () => Promise<void> }> {
  const scratch = await mkdtemp(join(tmpdir(), 'miniperf-plugin-install-'));
  const cleanup = () => rm(scratch, { recursive: true, force: true });
  try {
    const [{ filename }] = JSON.parse(await npm(['pack', npmSpec, '--json', '--ignore-scripts', '--pack-destination', scratch], projectDir)) as { filename: string }[];
    const tarball = join(scratch, filename);
    await mkdir(join(scratch, 'x'));
    execFileSync('tar', ['-xzf', tarball, '-C', join(scratch, 'x')], { stdio: 'pipe' });
    const dir = join(scratch, 'x', 'package');
    await verifyPluginSignature(label, dir, await resolvePluginTrust());
    return { dir, tarball, pkg: JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')), cleanup };
  } catch (error) { await cleanup(); throw error; }
}
export async function previewInstall(spec: { name?: string; file?: string }, index: RegistryIndex | undefined, projectDir: string): Promise<InstallPreview> {
  let entry: RegistryEntry | undefined; let npmSpec: string;
  if (spec.file) npmSpec = resolve(spec.file);
  else {
    const raw = spec.name ?? '';
    const at = raw.lastIndexOf('@');
    const [base, version] = at > 0 ? [raw.slice(0, at), raw.slice(at + 1)] : [raw, ''];
    entry = index && findIndexEntry(index, base);
    refuseEntry(entry);
    const pkgName = entry?.package ?? base;
    if (!pkgNameOk(pkgName)) throw new CliArgumentError(`Invalid plugin name: ${base}`);
    npmSpec = version ? `${pkgName}@${version}` : pkgName;
  }
  const { pkg, tarball, cleanup } = await packAndVerify(npmSpec, projectDir, spec.file ?? npmSpec);
  const d = declared(pkg, entry);
  return { ...(entry && { entry }), package: String(pkg.name), manifestId: entry?.name ?? String(pkg.name), version: String(pkg.version), ...d, tarball, fromFile: Boolean(spec.file), cleanup };
}
async function installedManifest(name: string, projectDir: string): Promise<Record<string, any> | undefined> {
  return readFile(join(projectDir, 'node_modules', name, 'package.json'), 'utf8').then(JSON.parse, () => undefined);
}
/** Installs the exact verified release, then re-verifies the installed copy; any failure uninstalls and surfaces the error. */
async function installVerified(name: string, version: string, tarball: string | undefined, projectDir: string): Promise<void> {
  await npm(['install', tarball ?? `${name}@${version}`, '--ignore-scripts', '--no-fund', '--no-audit', ...(tarball ? ['--no-save'] : [])], projectDir);
  try { await verifyPluginSignature(name, join(projectDir, 'node_modules', name), await resolvePluginTrust()); }
  catch (error) {
    await npm(['uninstall', name, '--ignore-scripts'], projectDir).catch(() => undefined);
    if (await installedManifest(name, projectDir)) throw new Error(`${(error as Error).message}; additionally failed to remove ${name} from node_modules`);
    throw error;
  }
}
export async function installPlugin(preview: InstallPreview, projectDir: string): Promise<{ version: string }> {
  await installVerified(preview.package, preview.version, preview.fromFile ? preview.tarball : undefined, projectDir);
  return { version: preview.version };
}
export async function updatePlugin(name: string, projectDir: string, index: RegistryIndex | undefined,
  confirm: (diff: { added: string[] }) => Promise<boolean>): Promise<{ from: string; to: string }> {
  const entry = index && findIndexEntry(index, name);
  refuseEntry(entry);
  const pkgName = entry?.package ?? name;
  if (!pkgNameOk(pkgName)) throw new CliArgumentError(`Invalid plugin name: ${name}`);
  const old = await installedManifest(pkgName, projectDir);
  if (!old) throw new Error(`Plugin ${pkgName} is not installed in ${projectDir}`);
  const next = await packAndVerify(pkgName, projectDir, pkgName);
  try {
    const from = String(old.version), to = String(next.pkg.version);
    if (from === to) return { from, to };
    const before = new Set(declared(old, entry).capabilities), now = declared(next.pkg, entry);
    const added = [...now.capabilities, ...now.optionalCapabilities].filter(c => !before.has(c) && !declared(old).optionalCapabilities.includes(c));
    if (added.length && !await confirm({ added })) throw new Error(`Update of ${pkgName} to ${to} declined; still at ${from}`);
    try { await installVerified(pkgName, to, undefined, projectDir); }
    catch (error) {
      await installVerified(pkgName, from, undefined, projectDir).catch(e => { throw new Error(`${(error as Error).message}; rollback to ${from} also failed: ${(e as Error).message}`); });
      throw error;
    }
    return { from, to };
  } finally { await next.cleanup(); }
}
export async function removePlugin(name: string, projectDir: string): Promise<void> {
  if (!pkgNameOk(name)) throw new CliArgumentError(`Invalid plugin name: ${name}`);
  if (!await installedManifest(name, projectDir)) throw new Error(`Plugin ${name} is not installed in ${projectDir}`);
  await npm(['uninstall', name, '--ignore-scripts', '--no-fund', '--no-audit'], projectDir);
  if (await installedManifest(name, projectDir)) throw new Error(`npm reported success but ${name} is still in node_modules`);
}
async function confirmPrompt(question: string): Promise<boolean> {
  if (!(process.stdin.isTTY && process.stdout.isTTY)) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { return /^y(es)?$/i.test((await rl.question(`${question} [y/N] `)).trim()); } finally { rl.close(); }
}
async function indexForInstall(env: NodeJS.ProcessEnv): Promise<RegistryIndex | undefined> {
  const cache = registryCacheFile(env);
  try { return await fetchIndex(registryUrl(env), cache); }
  catch (error) {
    const cached = await loadCachedIndex(cache);
    process.stderr.write(cached ? `Registry unreachable (${(error as Error).message}); using cached index\n` : `Registry unreachable (${(error as Error).message}); installing by package name\n`);
    return cached;
  }
}

const out = (text: string) => process.stdout.write(text + '\n');

async function verifyPath(path: string): Promise<void> {
  const trust = { ...await resolvePluginTrust(), allowUnsigned: false };
  const unpack = /\.(?:tgz|tar\.gz)$/.test(path);
  const tmp = unpack ? await mkdtemp(join(tmpdir(), 'miniperf-plugin-verify-')) : undefined;
  try {
    let dir = resolve(path);
    if (tmp) {
      execFileSync('tar', ['-xzf', resolve(path), '-C', tmp], { stdio: 'pipe' });
      dir = join(tmp, 'package');
    }
    const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as { name?: string };
    await verifyPluginSignature(pkg.name ?? path, dir, trust);
    out(`Plugin ${pkg.name ?? path} signature verified`);
  } finally { if (tmp) await rm(tmp, { recursive: true, force: true }); }
}

export async function runPluginCommand(argv: string[], projectDir: string, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const [sub, ...rest] = argv;
  if (!sub || ['--help', '-help', '-h'].includes(sub)) { out(usage); return sub ? 0 : 2; }
  const flags = new Set<string>(); const positional: string[] = []; let kind: string | undefined; let file: string | undefined;
  for (let i = 0; i < rest.length; i++) {
    const a = longOption(rest[i]);
    if (a === '--kind' && rest[i + 1]) kind = rest[++i];
    else if (a === '--file' && rest[i + 1]) file = rest[++i];
    else if (a === '--json' || a === '--offline' || a === '--yes' || a === '--built-in' && sub === 'list') flags.add(a);
    else if (a.startsWith('--')) throw new CliArgumentError(usage);
    else positional.push(a);
  }
  if (sub === 'verify') {
    if (positional.length !== 1) throw new CliArgumentError(usage);
    await verifyPath(positional[0]); return 0;
  }
  if (sub === 'list' && flags.has('--built-in')) {
    const { registry } = await loadPlugins({ projectDir, packages: [] });
    const parts = registeredParts(registry);
    // Code point order, so the list is the same under every locale.
    const order = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
    parts.sort((a, b) => order(a.kind, b.kind) || order(a.id, b.id));
    if (flags.has('--json')) out(JSON.stringify(parts));
    else for (const part of parts) out(`${part.kind}  ${part.id}`);
    return 0;
  }
  if (sub === 'list') {
    const plugins = await installedPluginPackages(projectDir, env);
    if (flags.has('--json')) out(JSON.stringify(plugins));
    else if (!plugins.length) out('No plugins installed');
    else for (const p of plugins) out(`${p.name}@${p.version}  sdk ${p.sdkVersion}  ${p.signed ? 'signed' : 'unsigned'}`);
    return 0;
  }
  if (sub === 'search') {
    if (positional.length > 1) throw new CliArgumentError(usage);
    const cache = registryCacheFile(env);
    let index: RegistryIndex | undefined;
    if (flags.has('--offline')) {
      index = await loadCachedIndex(cache);
      if (!index) throw new Error(`No cached plugin registry at ${cache}; run once without --offline`);
    } else index = await fetchIndex(registryUrl(env), cache);
    const q = (positional[0] ?? '').toLowerCase();
    const hits = index.plugins.filter(p => (!kind || p.kinds.includes(kind)) && (`${p.name}\n${p.summary}`).toLowerCase().includes(q));
    if (flags.has('--json')) out(JSON.stringify(hits));
    else if (!hits.length) out('No matching plugins');
    else for (const p of hits) out(`${p.name}  ${p.summary}  [${p.kinds.join(',')}]${p.deprecated ? ' (deprecated)' : ''}`);
    return 0;
  }
  if (sub === 'install') {
    if (Boolean(file) === (positional.length === 1) || positional.length > 1) throw new CliArgumentError(usage);
    const index = file ? undefined : await indexForInstall(env);
    const preview = await previewInstall({ name: positional[0], file }, index, projectDir);
    try {
      const label = `${preview.package}@${preview.version}${preview.entry ? ` (${preview.entry.publisher})` : ''}`;
      out(`${label}\nCapabilities requested: ${preview.capabilities.join(', ') || 'none'}`
        + (preview.optionalCapabilities.length ? `\nOptional capabilities: ${preview.optionalCapabilities.join(', ')}` : '')
        + `\nContributes: ${preview.kinds.join(', ') || 'unspecified'}`);
      if (!flags.has('--yes') && !await confirmPrompt('Install?')) { out('Would be installed. Re-run with --yes to install, or confirm interactively.'); return 1; }
      await installPlugin(preview, projectDir);
      out(`Installed ${preview.package}@${preview.version}. To enable it, add to settings.plugins in your Workload:\n  - ${preview.package}`);
      return 0;
    } finally { await preview.cleanup(); }
  }
  if (sub === 'update') {
    if (positional.length > 1) throw new CliArgumentError(usage);
    const index = await indexForInstall(env);
    const names = positional.length ? positional : (await installedPluginPackages(projectDir, env)).map(p => p.name);
    let code = 0;
    for (const name of names) {
      try {
        const r = await updatePlugin(name, projectDir, index, async ({ added }) => {
          out(`${name} update requests new capabilities: ${added.join(', ')}`);
          if (flags.has('--yes') || await confirmPrompt('Accept?')) return true;
          out('Re-run with --yes to accept, or confirm interactively.'); return false;
        });
        out(r.from === r.to ? `${name} is up to date (${r.to})` : `Updated ${name} ${r.from} -> ${r.to}`);
      } catch (error) { process.stderr.write(`${(error as Error).message}\n`); code = 1; }
    }
    return code;
  }
  if (sub === 'remove') {
    if (positional.length !== 1) throw new CliArgumentError(usage);
    const index = await loadCachedIndex(registryCacheFile(env)).catch(() => undefined);
    const pkgName = (index && findIndexEntry(index, positional[0]))?.package ?? positional[0];
    await removePlugin(pkgName, projectDir);
    out(`Removed ${pkgName}. Remove "${pkgName}" from settings.plugins in your Workloads, or they will fail to load.`);
    return 0;
  }
  throw new CliArgumentError(usage);
}
