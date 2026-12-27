import { execFile } from 'node:child_process';
import { readFile, readdir, stat } from 'node:fs/promises';
import { delimiter, dirname, extname, join } from 'node:path';
import { promisify } from 'node:util';
import { downloadsDisabled } from '../../native-tools.js';
import { ensureBrowser, findEdge, playwrightInstallEnv, type BrowserName } from '../../installers/runtimes.js';
import { functionalCommand } from '../../prerequisites/functional.js';
import { PrerequisiteError } from '../../tools.js';

const exec = promisify(execFile);

/** The browsers that Python test code names (Selenium classes). Files are read up to a limit; nothing is run. */
export async function seleniumBrowsers(script: string): Promise<BrowserName[]> {
  const files: string[] = [];
  const walk = async (path: string, depth: number) => {
    if ((await stat(path)).isFile()) { if (extname(path) === '.py') files.push(path); return; }
    if (depth > 3 || files.length >= 200) return;
    for (const entry of await readdir(path)) if (!/^(?:\.|node_modules$|__pycache__$|venv$)/.test(entry)) await walk(join(path, entry), depth + 1);
  };
  await walk(script, 0).catch(() => undefined);
  const found = new Set<BrowserName>();
  for (const file of files.slice(0, 200)) {
    const text = (await readFile(file, 'utf8').catch(() => '')).slice(0, 1_000_000);
    if (/\b(?:webdriver\.Chrome|ChromeOptions|ChromeService)\b/.test(text)) found.add('chrome');
    if (/\b(?:webdriver\.Firefox|FirefoxOptions|FirefoxService)\b/.test(text)) found.add('firefox');
    if (/\b(?:webdriver\.Edge|EdgeOptions|EdgeService)\b/.test(text)) found.add('edge');
  }
  return [...found];
}

/** The browser and driver of each named browser: drivers go first on PATH, and a single browser is named to Selenium. */
export async function seleniumBrowserSetup(names: readonly BrowserName[], signal?: AbortSignal): Promise<{ dirs: string[]; env: Record<string, string> }> {
  const setup = { dirs: [] as string[], env: {} as Record<string, string> };
  if (process.env.SE_CHROMEDRIVER) return setup;
  for (const name of names) {
    const { binary, driver } = await ensureBrowser(name, { signal });
    if (driver) setup.dirs.push(dirname(driver));
    if (binary && names.length === 1) setup.env.SE_BROWSER_PATH = binary;
  }
  return setup;
}

/** The environment with these folders first on PATH (whatever case the system spells it in). */
export function withPathFirst(env: NodeJS.ProcessEnv, dirs: readonly string[]): Record<string, string> {
  const [key, path] = Object.entries(env).find(([name]) => name.toUpperCase() === 'PATH') ?? ['PATH', ''];
  return dirs.length ? { [key]: [...dirs, path].filter(Boolean).join(delimiter) } : {};
}

type PlaywrightId = 'chromium' | 'firefox' | 'webkit' | 'chrome' | 'msedge';

/** The Playwright browsers that the project's config names. A config that names none uses Chromium. */
export async function playwrightBrowsers(cwd: string): Promise<PlaywrightId[]> {
  let text = '';
  for (const name of ['playwright.config.ts', 'playwright.config.js', 'playwright.config.mjs', 'playwright.config.cjs', 'playwright.config.mts'])
    text += await readFile(join(cwd, name), 'utf8').catch(() => '');
  const found = new Set<PlaywrightId>();
  for (const [, name] of text.matchAll(/\bdevices\[\s*['"]([^'"]+)['"]\s*\]/g)) {
    if (/Firefox/i.test(name!)) found.add('firefox');
    else if (/Safari|iPhone|iPad/i.test(name!)) found.add('webkit');
    else if (/Edge/i.test(name!)) found.add('msedge');
    else found.add('chromium');
  }
  for (const [, name] of text.matchAll(/\bbrowserName\s*:\s*['"](chromium|firefox|webkit)['"]/g)) found.add(name as PlaywrightId);
  for (const [, name] of text.matchAll(/\bchannel\s*:\s*['"](chrome|msedge)['"]/g)) found.add(name as PlaywrightId);
  return found.size ? [...found] : ['chromium'];
}

/** What the Playwright installer says about its last attempt, without the call stack behind it. */
const reason = (stderr: string) => stderr.slice(Math.max(0, stderr.lastIndexOf('Error: '))).split('\n').filter(line => !/^\s+at /.test(line)).join('\n').trim().slice(0, 500);

/**
 * Install what the project's Playwright needs, with the project's own `playwright` command, so the revisions match its version.
 * Playwright's own cache is used, so a present install is reused and a second run needs no network. The installed Edge is used;
 * without one, MiniPerf's own copy is unpacked and its path comes back as `MINIPERF_EDGE_PATH` for the test process.
 */
export async function installPlaywrightBrowsers(command: string, cwd: string, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<Record<string, string>> {
  const ids = await playwrightBrowsers(cwd);
  const edge = ids.includes('msedge') && !findEdge(env) ? (await ensureBrowser('edge', { env, signal, driver: false, sandbox: false })).binary : undefined;
  const result: Record<string, string> = edge ? { MINIPERF_EDGE_PATH: edge } : {};
  const install = ids.filter(id => id !== 'msedge');
  if (!install.length) return result;
  if (downloadsDisabled(env)) return result;
  // Chrome comes from Playwright's system installer, which needs administrator rights on Linux: only root may run it.
  const withDeps = process.platform === 'linux' && process.getuid?.() === 0;
  const list = install.filter(id => id !== 'chrome' || process.platform !== 'linux' || withDeps);
  if (!list.length) return result;
  const installer = functionalCommand('playwright', command, ['install', ...(withDeps ? ['--with-deps'] : []), ...list], env);
  await exec(installer.file, installer.args, { cwd, env: playwrightInstallEnv(env), signal, timeout: 600_000, shell: process.platform === 'win32' && installer.file === command })
    .catch(error => {
      // A missing command is reported by the test start itself, with its own name.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw new PrerequisiteError(`playwright could not install ${list.join(', ')}: ${reason(String((error as { stderr?: string }).stderr || error))}`, { cause: error });
    });
  return result;
}
