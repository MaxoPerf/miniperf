import {resolve} from 'node:path';
import {pathExecutable, resolveNativeTool, type ResolvedNativeTool} from '../native-tools.js';
import {PrerequisiteError} from '../tools.js';

/** Prewarming, fixed attacks and controlled cohorts must select the same binary. */
export async function resolveVegeta(
  settings: Record<string, unknown>, projectDir: string, signal: AbortSignal, offline = false,
): Promise<ResolvedNativeTool> {
  const option = (key: string) => {
    const value = settings[key];
    if (value === undefined) return;
    if (typeof value !== 'string' || !value.trim()) throw new PrerequisiteError(`Invalid vegeta ${key}`);
    return value;
  };
  const disabled = settings['downloads-disabled'];
  if (disabled !== undefined && typeof disabled !== 'boolean')
    throw new PrerequisiteError('vegeta downloads-disabled must be a boolean');
  const requested = option('path') ?? process.env.MINIPERF_VEGETA_PATH;
  let configuredPath: string | undefined;
  if (requested !== undefined) {
    configuredPath = /[\\/]/.test(requested) ? resolve(projectDir, requested)
      : await pathExecutable(requested, process.env.PATH ?? '');
    if (!configuredPath) throw new PrerequisiteError('Configured vegeta executable not found');
  }
  const cache = option('cache-dir');
  return resolveNativeTool('vegeta', {
    configuredPath, signal, downloadsDisabled: offline || disabled === true,
    cacheDir: cache && resolve(projectDir, cache), mirror: option('mirror'), proxy: option('proxy'),
  });
}
