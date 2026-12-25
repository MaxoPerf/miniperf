import { access, constants, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ensureBrowser } from '../../installers/runtimes.js';
import { pathExecutable } from '../../native-tools.js';

/** The programs that k6 looks for when it is not told where Chrome is, by system. */
const linuxNames = ['headless_shell', 'headless-shell', 'chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable', 'google-chrome-beta', 'google-chrome-unstable', 'chrome'];
const files = (env: NodeJS.ProcessEnv, platform: NodeJS.Platform) => platform === 'darwin'
  ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium']
  : platform === 'win32' ? [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(Boolean).map(root => join(root!, 'Google', 'Chrome', 'Application', 'chrome.exe'))
  : ['/opt/google/chrome/chrome'];

/**
 * `K6_BROWSER_EXECUTABLE_PATH` for a k6 script that opens a browser. The user's own setting wins, then a Chrome that k6 finds itself;
 * without either, the pinned Chrome from the MiniPerf cache is installed. Returns nothing to add when no change is needed.
 */
export async function k6BrowserEnvironment(script: string, env: NodeJS.ProcessEnv, signal?: AbortSignal, platform: NodeJS.Platform = process.platform): Promise<Record<string, string>> {
  const text = (await readFile(script, 'utf8').catch(() => '')).slice(0, 1_000_000);
  if (!/['"]k6\/(?:experimental\/)?browser['"]/.test(text)) return {};
  if (env.K6_BROWSER_EXECUTABLE_PATH || process.env.K6_BROWSER_EXECUTABLE_PATH) return {};
  const path = env.PATH ?? process.env.PATH ?? '';
  for (const name of platform === 'linux' ? linuxNames : []) if (await pathExecutable(name, path, platform)) return {};
  for (const file of files(env, platform)) if (await access(file, constants.X_OK).then(() => true, () => false)) return {};
  const { binary } = await ensureBrowser('chrome', { env: { ...process.env, ...env }, signal, driver: false });
  return binary ? { K6_BROWSER_EXECUTABLE_PATH: binary } : {};
}
