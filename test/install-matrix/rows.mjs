// The rows of the install matrix come from the list of executors in the code. A new executor without a row, or
// without an entry below that says why it needs none, fails the build (test/install-matrix.test.mjs).
import {executorGroups} from '../../dist/builtin-modules.js';
import {samples} from './samples.mjs';

export const systems = ['linux-x64', 'linux-arm64', 'darwin-arm64', 'darwin-x64', 'win32-x64'];
export const here = `${process.platform}-${process.arch}`;

/** Executors that run something the user already has or reads, so this machine installs nothing for them. */
export const nothingToInstall = {
  external: 'it starts a command that the user names; MiniPerf installs nothing for it',
  'external-results-loader': 'it reads result files that another tool wrote; there is no tool to start',
  'remote-jmeter': 'it hands the plan to a remote host over the bridge; the tools live on that host',
  'remote-junit': 'it hands the plan to a remote host over the bridge; the tools live on that host',
  'remote-pytest': 'it hands the plan to a remote host over the bridge; the tools live on that host',
  'remote-selenium': 'it hands the plan to a remote host over the bridge; the tools live on that host',
  'remote-playwright': 'it hands the plan to a remote host over the bridge; the tools live on that host',
};

/** Pairs that cannot work because the tool has no build. `message` is what the run must say. */
export const unsupported = {
  'selenium/edge:linux-arm64': {reason: 'Microsoft publishes no Edge or msedgedriver for Linux on arm64', message: /edge/i},
  'playwright/edge:linux-arm64': {reason: 'Microsoft publishes no Edge for Linux on arm64', message: /edge|msedge/i},
  'wdio/edge:linux-arm64': {reason: 'Microsoft publishes no Edge or msedgedriver for Linux on arm64', message: /edge/i},
};

// A row runs again when a changed path starts with one of its sources. `shared` belongs to every row.
export const shared = ['src/installers/index.ts', 'src/installers/table.ts', 'src/tools.ts', 'src/native-tools.ts', 'test/install-matrix', 'package.json'];
const runtimes = ['src/installers/runtimes.ts', 'src/installers/pins-runtimes.ts'];
const python = ['src/installers/python.ts', 'src/installers/python-lock.json', 'src/prerequisites/load-python', 'src/installers/pins-runtimes.ts'];
const browsers = ['src/installers/browsers.ts', 'src/executors/functional/browser-names.ts', ...runtimes];
const classic = ['src/installers/classic.ts', 'src/installers/pins-classic.ts'];
const functional = ['src/executors/functional.ts', 'src/prerequisites/functional.ts'];

/**
 * What each executor needs, by executor: the paths whose change selects its rows, the folders of the MiniPerf cache
 * that must hold what it ran with (relative to `<cache>/miniperf/tools`), and the browsers it opens.
 */
export const executors = {
  // k6 has a second row that opens Chrome for a k6/browser script.
  k6: {sources: ['src/executors/load/k6'], browserSources: browsers, cache: ['k6'], browsers: [undefined, 'chrome']},
  jmeter: {sources: ['src/executors/load/jmeter', ...runtimes], cache: ['jmeter', 'java']},
  locust: {sources: ['src/executors/load/locust', ...python], cache: ['python']},
  molotov: {sources: ['src/executors/load/molotov', ...python], cache: ['python']},
  pytest: {sources: [...functional, ...python], cache: ['python']},
  apiritif: {sources: [...functional, ...python], cache: ['python']},
  robot: {sources: [...functional, ...python], cache: ['python']},
  mocha: {sources: functional, cache: ['npm']},
  newman: {sources: functional, cache: ['npm']},
  selenium: {sources: [...functional, ...python, ...browsers], cache: ['python'], browsers: ['chrome', 'firefox', 'edge']},
  playwright: {sources: [...functional, ...browsers, 'src/installers/playwright-lock.json'], cache: ['ms-playwright'], browsers: ['chrome', 'firefox', 'edge']},
  wdio: {sources: ['src/executors/functional/wdio.ts', ...browsers], cache: [], browsers: ['chrome', 'firefox', 'edge']},
  junit: {sources: [...functional, ...runtimes], cache: ['java']},
  testng: {sources: [...functional, ...runtimes], cache: ['java']},
  nunit: {sources: [...functional, ...runtimes], cache: ['dotnet']},
  xunit: {sources: [...functional, ...runtimes], cache: ['dotnet']},
  ab: {sources: ['src/executors/classic/ab', ...classic], cache: ['ab']},
  gatling: {sources: ['src/executors/classic/gatling', ...runtimes], cache: ['java', 'maven-repository']},
  siege: {sources: ['src/executors/classic/siege', ...classic], cache: ['siege']},
  vegeta: {sources: ['src/executors/classic/vegeta'], cache: ['vegeta']},
  tsung: {sources: ['src/executors/classic/tsung', ...classic], cache: ['tsung']},
  grinder: {sources: ['src/executors/classic/grinder', ...runtimes], cache: ['grinder', 'java8']},
};
// The one row per system that every pull request runs: an archive of a few megabytes and no runtime.
export const cheap = 'vegeta';

export const everyExecutor = () => Object.values(executorGroups).flat();

/** What is wrong with a list of executors: one without rows and without a reason, or a reason or row for a name that is no executor. */
export function problems(ids, rows = allRows()) {
  const found = [];
  for (const id of ids) {
    if (id in nothingToInstall) { if (nothingToInstall[id].length < 20) found.push(`${id} needs a reason`); if (id in executors) found.push(`${id} is listed twice`); continue; }
    if (!(id in executors)) found.push(`${id} is an executor without a row of the install matrix: add it to test/install-matrix/rows.mjs and samples.mjs`);
    else for (const system of systems) if (!rows.some(row => row.executor === id && row.system === system)) found.push(`${id} has no row on ${system}`);
  }
  for (const id of [...Object.keys(executors), ...Object.keys(nothingToInstall)]) if (!everyExecutor().includes(id)) found.push(`${id} is not an executor`);
  return found;
}

/** Every row of every system. `variant` is the browser of a browser row. */
export function allRows() {
  const rows = [];
  for (const id of everyExecutor()) {
    const spec = executors[id];
    if (!spec) continue;
    for (const variant of spec.browsers ?? [undefined]) for (const system of systems) {
      const name = `${id}${variant ? '/' + variant : ''}:${system}`;
      rows.push({name, executor: id, variant, system, sources: [...spec.sources, ...(variant ? spec.browserSources ?? [] : [])], cache: spec.cache, sample: samples[id], unsupported: unsupported[name],
        cheap: id === cheap});
    }
  }
  return rows;
}

/** The rows to run for a list of changed paths. `all` is every row (a full run); `undefined` changed means all. */
export function select(rows, system, changed) {
  const own = rows.filter(row => row.system === system);
  if (!changed) return own;
  return own.filter(row => row.cheap || [...row.sources, ...shared].some(prefix => changed.some(path => path.startsWith(prefix))));
}
