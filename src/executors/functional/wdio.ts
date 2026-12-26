import type { FunctionalCase } from './readers.js';
import { AssertionError } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ensureBrowser, type BrowserName } from '../../installers/runtimes.js';

const startProperty = 'miniperf.case-attempt';
const assertionProperty = 'miniperf.assertion-attempt';
const attempt = Symbol('case attempt');

type Test = {[attempt]?: string};
type Config = {rootDir?: string; framework?: string; beforeTest?: Hook | Hook[]; afterTest?: Hook | Hook[]};
type Hook = (test: Test, context: {test?: Test}, result?: {error?: unknown; passed?: boolean}) => void;

function hooks(original: Hook | Hook[] | undefined, observer: Hook): Hook[] {
  return [observer, ...(original === undefined ? [] : Array.isArray(original) ? original : [original])];
}

// The stock JUnit reporter attaches this event to its current native test UID.
function property(name: string, value: string) {
  const events: NodeJS.EventEmitter = process;
  events.emit('junit:addProperty', {name,value});
}

export function observeWdio(config: Config, originalFile: string): Config {
  const resolved = {rootDir: dirname(originalFile), ...config};
  if (config.framework !== undefined && config.framework !== 'mocha') return resolved;
  const require = createRequire(originalFile);
  function assertion(error: unknown) {
    if (error instanceof AssertionError) return true;
    if (!(error instanceof Error) || error.constructor.name !== 'JestAssertionError') return false;
    try {
      if (error instanceof require('expect').JestAssertionError) return true;
    } catch { /* The consuming project may isolate the matcher's dependency. */ }
    try {
      // Resolve the matcher's own assertion class in isolated dependency layouts.
      const matcherRequire = createRequire(require.resolve('expect-webdriverio'));
      const {JestAssertionError} = matcherRequire('expect');
      return typeof JestAssertionError === 'function' && error instanceof JestAssertionError;
    } catch { return false; }
  }
  return {...resolved, beforeTest: hooks(config.beforeTest, (_test, context) => {
    if (!context?.test) return;
    // The Mocha adapter snapshots this test before execution, including enumerable symbols.
    const id = randomUUID();
    context.test[attempt] = id;
    property(startProperty, id);
  }), afterTest: hooks(config.afterTest, (test, _context, result) => {
    if (test?.[attempt] && result?.passed === false && assertion(result.error)) property(assertionProperty, test[attempt]);
  })};
}

type Caps = Record<string, unknown>;
const kinds: Record<string, {browser: BrowserName; options: string; driver: string}> = {
  chrome: {browser: 'chrome', options: 'goog:chromeOptions', driver: 'wdio:chromedriverOptions'},
  firefox: {browser: 'firefox', options: 'moz:firefoxOptions', driver: 'wdio:geckodriverOptions'},
  microsoftedge: {browser: 'edge', options: 'ms:edgeOptions', driver: 'wdio:edgedriverOptions'},
};

/**
 * The browser that each capability names (Chrome, Firefox, Edge) and the driver of its version come from the MiniPerf cache.
 * A binary that the test already names is kept and gets the driver of its version. A remote grid or a cloud service is left alone.
 */
export async function installWdioBrowsers<T extends Config>(config: T, signal?: AbortSignal): Promise<T> {
  const {capabilities: list, hostname, user} = config as {capabilities?: unknown; hostname?: unknown; user?: unknown};
  if (hostname !== undefined || user !== undefined || !Array.isArray(list)) return config;
  const capabilities = await Promise.all(list.map(async (cap: Caps) => {
    const kind = kinds[String(cap?.browserName ?? '').toLowerCase().replace(/[^a-z]/g, '')];
    if (!kind) return cap;
    const options = {...(cap[kind.options] as Caps | undefined)}, driver = {...(cap[kind.driver] as Caps | undefined)};
    if (driver.binary !== undefined) return cap;
    const found = await ensureBrowser(kind.browser, {binary: options.binary as string | undefined, signal});
    return {...cap, [kind.options]: {...options, ...(found.binary && {binary: found.binary})}, [kind.driver]: {...driver, ...(found.driver && {binary: found.driver})}};
  }));
  return {...config, capabilities};
}

export async function wdioConfig(original: string, dir: string): Promise<string> {
  const extension = extname(original);
  if (!/^\.[cm]?[jt]sx?$/.test(extension)) return original;
  // WDIO activates its TS loader based on the CLI config extension.
  const wrapper = join(dir, /tsx?$/.test(extension) ? 'config.mts' : 'config.mjs');
  await writeFile(wrapper, [
    'import * as authored from ' + JSON.stringify(pathToFileURL(original).href) + ';',
    'import {observeWdio} from ' + JSON.stringify(import.meta.url) + ';',
    'import {installWdioBrowsers} from ' + JSON.stringify(import.meta.url) + ';',
    'export const config = await installWdioBrowsers(observeWdio(authored.config ?? authored.default?.config, ' + JSON.stringify(original) + '));',
  ].join('\n'));
  return wrapper;
}

type XmlProperty = {'@_name'?: string; '@_value'?: string};
// One native attempt can qualify one JUnit testcase across all reporter files in this run.
export type WdioAttempts = Map<string, FunctionalCase | null>;
export function applyWdioAttempt(properties: XmlProperty[], row: FunctionalCase, seen: WdioAttempts): void {
  const starts = properties.filter(p => p?.['@_name'] === startProperty);
  const id = starts[0]?.['@_value'];
  if (starts.length !== 1 || !id) return;
  if (seen.has(id)) {
    const previous = seen.get(id);
    if (previous) previous.failureKind = 'unknown';
    seen.set(id,null);
    return;
  }
  const ends = properties.filter(p => p?.['@_name'] === assertionProperty);
  if (row.failureKind === 'unknown' && row.status === 'failed' && ends.length === 1 && ends[0]['@_value'] === id) {
    row.failureKind = 'assertion';
    seen.set(id,row);
  } else seen.set(id,null);
}
