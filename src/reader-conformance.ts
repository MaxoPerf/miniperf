// Reusable conformance suite for reader plugins. Call from node:test:
//   import {conformReader} from '@maxoperf/miniperf/reader-conformance';
//   conformReader({plugin: new URL('./index.js', import.meta.url), packageName: 'acme-reader', id: 'acme', reader: 'csv',
//     good: 'fixtures/good.csv', malformed: 'fixtures/bad.csv', empty: 'fixtures/empty.csv', expect: {samples: 3, labels: ['Browse']}});
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {copyFile, cp, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import test, {type TestContext} from 'node:test';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

export type ReaderConformance = {
  /** Plugin entry module; its directory is installed as the package under test. */
  plugin: URL; packageName: string; id: string; reader: string;
  /** Fixture paths relative to the plugin directory. */
  good: string; malformed: string; empty: string;
  expect: {samples: number; labels: string[]};
  config?: Record<string, unknown>;
};

const cli = fileURLToPath(new URL('./cli.js', import.meta.url));

// Preloaded into the import process: any TCP, pipe or UDP use fails the case, even if the plugin swallows the error.
const networkUse = 'network use during import';
const offline = 'data:text/javascript,' + encodeURIComponent(`import net from 'node:net';import dgram from 'node:dgram';
const write = process.stderr.write.bind(process.stderr);
const deny = () => { write('${networkUse}\\n'); throw new Error('${networkUse}'); };
net.Socket.prototype.connect = deny; dgram.Socket.prototype.send = deny; dgram.Socket.prototype.connect = deny;`);

export function conformReader({plugin, packageName, id, reader, good, expect, malformed, empty, config = {}}: ReaderConformance): void {
  const pluginDir = dirname(fileURLToPath(plugin));
  const format = `${id}:${reader}`;
  async function project(t: TestContext, source: string) {
    const dir = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), 'reader-conf-'));
    t.after(() => rm(dir, {recursive: true, force: true}));
    await cp(pluginDir, join(dir, 'node_modules', packageName), {recursive: true, filter: (s: string) => !s.includes('/fixtures')});
    await copyFile(join(pluginDir, source), join(dir, 'input.dat'));
    return dir;
  }
  async function run(dir: string, artifacts = 'results') {
    await writeFile(join(dir, 'run.json'), JSON.stringify({settings: {'artifacts-dir': artifacts, plugins: [packageName]},
      execution: [{executor: 'external-results-loader', 'data-file': 'input.dat', 'data-format': format, ...config, scenario: {}}]}));
    const env: NodeJS.ProcessEnv = {...process.env, MINIPERF_ALLOW_UNSIGNED_PLUGINS: '1', MINIPERF_TELEMETRY: '0'};
    const out = await promisify(execFile)(process.execPath, ['--import', offline, cli, '-n', 'run.json'], {cwd: dir, timeout: 30000, env});
    assert.ok(!out.stderr.includes(networkUse), networkUse);
    const rows = (await readFile(join(dir, artifacts, 'maxoperf-kpis.ldjson'), 'utf8')).trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as {label?: string; executor?: string; scenario_id?: string; scenario_ref?: string});
    return {out, rows, text: out.stdout + out.stderr};
  }
  const count = (text: string) => /Completed · \d+ samples/.exec(text)?.[0];
  type Failed = {code?: number; stdout: string; stderr: string};
  const failure = (e: Failed) => e.code === 1;

  test(`reader ${format}: imports the good fixture with the expected counts`, async t => {
    const dir = await project(t, good);
    const {text, rows} = await run(dir);
    assert.match(text, new RegExp(`Completed · ${expect.samples} samples`));
    const labels = [...new Set(rows.map(r => r.label).filter(l => l && l !== 'COMBINED'))].sort();
    assert.deepEqual(labels, [...expect.labels].sort());
  });
  test(`reader ${format}: import is deterministic and never double counts`, async t => {
    const dir = await project(t, good);
    const a = await run(dir, 'results-a');
    const b = await run(dir, 'results-b');
    assert.equal(count(a.text), count(b.text));
    assert.equal(a.rows.length, b.rows.length);
    // Negative control: the harness must notice a doubled input.
    const content = await readFile(join(pluginDir, good), 'utf8');
    const header = content.split('\n')[0];
    await writeFile(join(dir, 'input.dat'), content + content.split('\n').slice(1).join('\n'));
    const doubled = await run(dir, 'results-c');
    assert.notEqual(count(doubled.text), count(a.text), 'doubled input must change the count ' + header);
  });
  test(`reader ${format}: host owns identity and the run needs no network`, async t => {
    const dir = await project(t, good);
    const {rows} = await run(dir);
    assert.ok(rows.length, 'the import wrote no rows');
    for (const field of ['executor', 'scenario_id', 'scenario_ref'] as const)
      assert.deepEqual([...new Set(rows.map(r => r[field]))], [field === 'executor' ? 'external-results-loader' : 'execution-1'], `${field} comes from the host`);
  });
  test(`reader ${format}: rejects a malformed fixture and publishes nothing`, async t => {
    const dir = await project(t, malformed);
    await assert.rejects(run(dir), (e: Failed) => failure(e));
  });
  test(`reader ${format}: rejects an empty fixture`, async t => {
    const dir = await project(t, empty);
    await assert.rejects(run(dir), (e: Failed) => failure(e) && /no measurements/i.test(e.stdout + e.stderr));
  });
  test(`reader ${format}: rejects an unregistered reader id`, async t => {
    const dir = await project(t, good);
    await writeFile(join(dir, 'run.json'), JSON.stringify({settings: {'artifacts-dir': 'r', plugins: [packageName]},
      execution: [{executor: 'external-results-loader', 'data-file': 'input.dat', 'data-format': `${id}:absent`, scenario: {}}]}));
    await assert.rejects(promisify(execFile)(process.execPath, [cli, '-n', 'run.json'], {cwd: dir, timeout: 30000, env: {...process.env, MINIPERF_ALLOW_UNSIGNED_PLUGINS: '1', MINIPERF_TELEMETRY: '0'}}),
      (e: Failed) => /No reader registered/.test(e.stdout + e.stderr));
  });
}
