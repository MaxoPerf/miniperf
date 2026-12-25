import { jmeterBaselinePlugins } from '../executors/load/jmeter-baseline.js';
import { protocolPlugins } from '../executors/load/jmeter-protocol-plugins.js';
import { jmeterCommonPlugin, type JmeterPluginFile } from '../executors/load/jmeter-plugins.js';
import { nativeToolManifests } from '../native-tools.js';
import mochaLock from '../prerequisites/mocha-lock.json' with { type: 'json' };
import { classicPin } from './classic.js';
import playwrightLock from './playwright-lock.json' with { type: 'json' };
import pythonLock from './python-lock.json' with { type: 'json' };
import { browserPin } from './browsers.js';
import { runtimePin } from './pins-runtimes.js';
import { jvmPin } from './pins-jvm.js';

/** One downloaded file and the digest it must have. */
export interface PinnedFile { url: string; sha256: string; file: string }
/** An archive that unpacks into `<tools-dir>/<engine>/<version>`. A single top folder is removed. */
export interface ArchivePin { kind: 'archive'; version: string; format: 'tar.gz' | 'zip'; archive: PinnedFile; check: string; extra?: readonly JmeterPluginFile[]; links?: boolean;
  /** For an archive that no tar or zip reader opens (Firefox): puts its files into the empty stage folder instead. */
  unpack?: (archive: string, stage: string, signal?: AbortSignal) => Promise<void> }
/** Packages that npm installs from a lock file into `<tools-dir>/<engine>/<version>`. */
export interface NpmPin { kind: 'npm'; version: string; lock: { packages: Record<string, unknown> }; check: string }
/** Locked Python packages that all share `<tools-dir>/python`. `packages` are the names this engine adds. */
export interface PythonPin { kind: 'python'; version: string; packages: readonly string[]; rows?: typeof pythonLock; python?: string }
export type EnginePin = ArchivePin | NpmPin | PythonPin;

const name = (url: string) => decodeURIComponent(url.split('/').at(-1)!);
const archive = (url: string, sha256: string): PinnedFile => ({ url, sha256, file: name(url) });
const native = (tool: string): ArchivePin => {
  const key = `${tool}:${process.platform}:${process.arch}`, m = nativeToolManifests[key];
  if (!m) throw new Error(`${tool} has no build for ${process.platform === 'win32' ? 'windows' : process.platform}-${process.arch}. Use the container image.`);
  const parts = m.executable.split('/');
  return { kind: 'archive', version: m.version, format: m.format, archive: archive(m.url, m.sha256), check: parts.slice(parts.length > 1 ? 1 : 0).join('/') };
};
// The baseline brings common library 0.7. A second copy of an older one would clash with it.
const uniqueJars = (jars: readonly JmeterPluginFile[]) => [...new Map(jars.filter(j => j.file !== jmeterCommonPlugin.file).map(j => [j.file, j])).values()];
const jmeter = (version: string, sha256: string): ArchivePin => ({
  kind: 'archive', version, format: 'tar.gz', check: 'bin/ApacheJMeter.jar',
  archive: archive(`https://archive.apache.org/dist/jmeter/binaries/apache-jmeter-${version}.tgz`, sha256),
  // The plugins of the default set with their libraries, plus the protocol plugins.
  extra: uniqueJars([...jmeterBaselinePlugins.flatMap(p => [p.jar, ...p.dependencies]), ...protocolPlugins.flatMap(p => [p, ...(p.dependencies ?? [])])]),
});

/** Engines that `--install-tools` can put into a folder. The first version of an engine is its default. */
export const enginePins: Readonly<Record<string, readonly (() => EnginePin)[]>> = {
  k6: [() => native('k6')],
  vegeta: [() => native('vegeta')],
  jmeter: [() => jmeter('5.6.3', 'f68efc17fe060f698c48a6abe2599a933927486bda2924dbe14c74895318ddde'),
    () => jmeter('5.5', '60e89c7c4523731467fdb717f33d614086c10f0316369cbaa45650ae1c402e1f')],
  gatling: [() => ({ kind: 'archive', version: '3.9.5', format: 'zip', check: 'lib/gatling-app-3.9.5.jar',
    archive: archive('https://repo1.maven.org/maven2/io/gatling/highcharts/gatling-charts-highcharts-bundle/3.9.5/gatling-charts-highcharts-bundle-3.9.5-bundle.zip',
      'a2be52b221ab31b60a8d46a8ed42451f9f43af90ad37af8adebcd7eac880cc53') })],
  grinder: [() => ({ kind: 'archive', version: '3.11', format: 'zip', check: 'lib/grinder.jar',
    archive: archive('https://downloads.sourceforge.net/project/grinder/The%20Grinder%203/3.11/grinder-3.11-binary.zip',
      'fa71e8e47d6ab7f3401b91f0087c20d6964e08712e303faeb1f12ea6e5d25ccd') })],
  cpython: [() => runtimePin('cpython')],
  java: [() => runtimePin('java')],
  java8: [() => runtimePin('java8')],
  maven: [() => runtimePin('maven')],
  dotnet: [() => runtimePin('dotnet')],
  junit: [() => jvmPin('junit')],
  testng: [() => jvmPin('testng')],
  chrome: [() => browserPin('chrome')],
  chromedriver: [() => browserPin('chromedriver')],
  geckodriver: [() => browserPin('geckodriver')],
  firefox: [() => browserPin('firefox')],
  msedgedriver: [() => browserPin('msedgedriver')],
  edge: [() => browserPin('edge')],
  ab: [() => classicPin('ab')],
  siege: [() => classicPin('siege')],
  tsung: [() => classicPin('tsung')],
  mocha: [() => ({ kind: 'npm', version: '11.1.0', lock: mochaLock, check: 'node_modules/mocha/package.json' })],
  playwright: [() => ({ kind: 'npm', version: '1.63.0', lock: playwrightLock, check: 'node_modules/playwright/package.json' })],
  apiritif: [() => ({ kind: 'python', version: '1.1.3', packages: ['apiritif'] })],
  selenium: [() => ({ kind: 'python', version: '4.55.0', packages: ['selenium'] })],
  pytest: [() => ({ kind: 'python', version: '8.3.4', packages: ['pytest'] })],
  robot: [() => ({ kind: 'python', version: '7.2.2', packages: ['robotframework', 'pyyaml'] })],
  locust: [() => ({ kind: 'python', version: '2.47.0', packages: ['locust'] })],
  molotov: [() => ({ kind: 'python', version: '2.6', packages: ['molotov'] })],
};
export { pythonLock };

/** The locked packages for this system. A row with an `os` is only for that system and replaces the same package of a general row. */
export function pythonRows(platform: string = process.platform, arch: string = process.arch) {
  const system = (r: (typeof pythonLock)[number]) => (r as {os?: string}).os ?? (r.arch === 'any' ? platform : 'linux');
  const fits = (r: (typeof pythonLock)[number]) => system(r) === platform && (r.arch === 'any' || r.arch === arch);
  const rows = pythonLock.filter(fits);
  const own = new Set(rows.filter(r => (r as {os?: string}).os).map(r => r.name));
  return rows.filter(r => (r as {os?: string}).os || !own.has(r.name));
}
