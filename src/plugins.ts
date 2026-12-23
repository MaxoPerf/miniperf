import { pathToFileURL } from 'node:url';
import { resolvePluginPackage } from './plugin-package.js';
import { newLoadState, registerPlugin, type PluginRegistry, type ResolvedPlugin } from './plugin-register.js';
import { builtinPlugin } from './builtin-plugin.js';
import { resolvePluginTrust, verifyPluginSignature, type PluginTrust } from './plugin-trust.js';
export { ownOptions, resolvePluginPackage } from './plugin-package.js';
export { boundPlugin, lookup, type PluginRegistry, type ResolvedPlugin } from './plugin-register.js';
export const runtimePluginCapabilities = ['lifecycle','samples','reporter:lifecycle','capture:error-bodies'] as const;
export interface LoadPluginsOptions { projectDir: string; packages: readonly string[]; capabilities?: readonly string[];
  /** Trusted signers. Defaults to the built-in root key, settings.pluginTrust and MINIPERF_PLUGIN_TRUSTED_KEYS; unsigned plugins are refused unless opted in. */
  trust?: PluginTrust;
  /** Config `settings`, for `pluginTrust`. */
  settings?: unknown;
  /** Where a package is resolved from, when it is not projectDir. */
  packageDirs?: ReadonlyMap<string, string>;
  /** Project files the caller has granted. Each passes the same checks as a package, without a signature. */
  files?: readonly {name: string; load: () => Promise<unknown>}[] }

export async function loadPlugins(options: LoadPluginsOptions): Promise<{registry: PluginRegistry; resolved: ResolvedPlugin[];
  /** Manifest option schema per plugin ID. Kept apart from `resolved`, which run output records. */
  configSchemas: Map<string, Record<string, unknown>>}> {
  const state = newLoadState(options.capabilities);
  registerPlugin(state, {name: 'miniperf', version: builtinPlugin.manifest.packageVersion, loaded: builtinPlugin, host: true});
  const trust = options.trust ?? await resolvePluginTrust(options.settings);
  const sources = [...options.packages.map(name => ({name, load: async () => {
    const located = await resolvePluginPackage(options.packageDirs?.get(name) ?? options.projectDir, name);
    await verifyPluginSignature(name, located.dir, trust);
    return {version: located.version, loaded: (await import(pathToFileURL(located.entry).href)).default as unknown};
  }})), ...(options.files ?? []).map(file => ({name: file.name, load: async () => ({version: '0.0.0', loaded: await file.load()})}))];
  for (const source of sources) registerPlugin(state, {name: source.name, ...await source.load()});
  return {registry: state.registry, resolved: state.resolved, configSchemas: state.configSchemas};
}
