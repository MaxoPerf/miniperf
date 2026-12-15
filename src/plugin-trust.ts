import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Signature file a plugin package ships beside its package.json. */
export const pluginSignatureFile = 'miniperf-plugin.sig';
export const pluginTrustEnv = 'MINIPERF_PLUGIN_TRUSTED_KEYS';
export const allowUnsignedEnv = 'MINIPERF_ALLOW_UNSIGNED_PLUGINS';
export interface PluginTrust { publicKeys: readonly string[]; allowUnsigned?: boolean }

/** Built-in MaxoPerf plugin root public key slot. Release generates keys/maxoperf-plugin-root.pub.pem with
 *  scripts/generate-plugin-root-key.mjs and ships it in the package; a source checkout has no root key and the slot is empty. */
// Kept off the `export` line: the journey purity check reads a relative path on such a line as a module import.
const rootKeyUrl = new URL('../keys/maxoperf-plugin-root.pub.pem', import.meta.url);
export const builtinRootKeyFile = fileURLToPath(rootKeyUrl);
export function builtinRootKeys(file = builtinRootKeyFile): string[] {
  return existsSync(file) ? [readFileSync(file, 'utf8')] : [];
}

async function files(root: string, dir = ''): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
    const rel = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) { if (entry.name !== 'node_modules') out.push(...await files(root, rel)); }
    else if (entry.isFile() && rel !== pluginSignatureFile) out.push(rel);
  }
  return out.sort();
}
/** SHA-256 over every shipped file path and content, excluding the signature itself and node_modules. */
export async function pluginDigest(packageDir: string): Promise<Buffer> {
  const hash = createHash('sha256');
  for (const rel of await files(packageDir))
    hash.update(`${rel}\0${createHash('sha256').update(await readFile(join(packageDir, rel))).digest('hex')}\n`);
  return hash.digest();
}
/** Trust = built-in root key + `settings.pluginTrust.keys` (inline PEM or file path) + MINIPERF_PLUGIN_TRUSTED_KEYS files.
 *  Unsigned plugins are refused unless `settings.pluginTrust.allowUnsigned`, MINIPERF_ALLOW_UNSIGNED_PLUGINS=1 or --allow-unsigned-plugin. */
export async function resolvePluginTrust(settings: unknown = undefined, env: NodeJS.ProcessEnv = process.env, root: string[] = builtinRootKeys()): Promise<PluginTrust> {
  const raw = typeof settings === 'object' && settings !== null ? (settings as Record<string, unknown>).pluginTrust : undefined;
  if (raw !== undefined && (typeof raw !== 'object' || raw === null || Array.isArray(raw))) throw new Error('settings.pluginTrust must be a mapping');
  const cfg = (raw ?? {}) as Record<string, unknown>;
  const extra = cfg.keys ?? [];
  if (!Array.isArray(extra) || extra.some(k => typeof k !== 'string' || !k)) throw new Error('settings.pluginTrust.keys must list PEM text or file paths');
  if (cfg.allowUnsigned !== undefined && typeof cfg.allowUnsigned !== 'boolean') throw new Error('settings.pluginTrust.allowUnsigned must be boolean');
  const publicKeys = [...root, ...await Promise.all((extra as string[]).map(k => k.includes('BEGIN PUBLIC KEY') ? k : readFile(k, 'utf8')))];
  for (const path of (env[pluginTrustEnv] ?? '').split(delimiter).filter(Boolean)) publicKeys.push(await readFile(path, 'utf8'));
  return { publicKeys, allowUnsigned: cfg.allowUnsigned === true || env[allowUnsignedEnv] === '1' };
}
/** Throws unless the package carries a signature made by one of the trusted keys over its current contents. */
export async function verifyPluginSignature(name: string, packageDir: string, trust: PluginTrust): Promise<void> {
  let raw: string;
  try { raw = await readFile(join(packageDir, pluginSignatureFile), 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      if (trust.allowUnsigned) return;
      throw new Error(`Plugin ${name} is unsigned: ${pluginSignatureFile} is missing. Sign it, or opt in with --allow-unsigned-plugin, settings.pluginTrust.allowUnsigned or ${allowUnsignedEnv}=1`);
    }
    throw error;
  }
  let signature: Buffer;
  try {
    const parsed: unknown = JSON.parse(raw);
    const value = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>).signature : undefined;
    if (typeof value !== 'string' || !value) throw new Error('no signature');
    signature = Buffer.from(value, 'base64');
  } catch { throw new Error(`Plugin ${name} has a malformed ${pluginSignatureFile}`); }
  const keys: KeyObject[] = trust.publicKeys.map(pem => createPublicKey(pem));
  const digest = await pluginDigest(packageDir);
  if (!keys.some(key => key.asymmetricKeyType === 'ed25519' && verify(null, digest, key, signature)))
    throw new Error(`Plugin ${name} signature does not match any trusted key or its contents changed after signing`);
}
