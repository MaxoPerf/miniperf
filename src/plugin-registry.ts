import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { SDK_VERSION } from '@maxoperf/miniperf-sdk';
import { satisfies, validRange } from 'semver';
import { CliArgumentError } from './arguments.js';
import { longOption } from './cli-options.js';
import { resolvePluginTrust, verifyPluginSignature, pluginSignatureFile } from './plugin-trust.js';
import { validate } from './schemas/index.js';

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

const usage = 'Usage: miniperf plugin search QUERY [--kind KIND] [--json] [--offline]\n       miniperf plugin list [--json]\n       miniperf plugin verify PATH';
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
  const flags = new Set<string>(); const positional: string[] = []; let kind: string | undefined;
  for (let i = 0; i < rest.length; i++) {
    const a = longOption(rest[i]);
    if (a === '--kind' && rest[i + 1]) kind = rest[++i];
    else if (a === '--json' || a === '--offline') flags.add(a);
    else if (a.startsWith('--')) throw new CliArgumentError(usage);
    else positional.push(a);
  }
  if (sub === 'verify') {
    if (positional.length !== 1) throw new CliArgumentError(usage);
    await verifyPath(positional[0]); return 0;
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
  if (['install', 'update', 'remove'].includes(sub)) throw new CliArgumentError(`miniperf plugin ${sub} is not yet available`);
  throw new CliArgumentError(usage);
}
