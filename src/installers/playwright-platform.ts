import { readFileSync } from 'node:fs';

/**
 * Playwright picks its builds by the name of the Linux release, once, when it is loaded. It has none for an Ubuntu that is newer than it
 * knows, and then neither installs nor finds a browser. The builds for 24.04 run there. A value that the user set wins.
 */
export function playwrightPlatform(release: string, arch: string = process.arch): string | undefined {
  const value = (key: string) => new RegExp(`^${key}="?([^"\\n]*)`, 'm').exec(release)?.[1] ?? '';
  // ponytail: remove a release from here once the pinned playwright-core has builds for it.
  return ['ubuntu', 'pop', 'neon', 'tuxedo'].includes(value('ID')) && parseInt(value('VERSION_ID'), 10) >= 26 && ['x64', 'arm64'].includes(arch)
    ? 'ubuntu24.04-' + arch : undefined;
}

// This runs on import, before anything loads playwright-core.
if (process.platform === 'linux' && !process.env.PLAYWRIGHT_HOST_PLATFORM_OVERRIDE) {
  let release = '';
  try { release = readFileSync('/etc/os-release', 'utf8'); } catch { /* another kind of Linux: Playwright has its own default */ }
  const platform = playwrightPlatform(release);
  if (platform) process.env.PLAYWRIGHT_HOST_PLATFORM_OVERRIDE = platform;
}
