// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const sample = label => JSON.stringify({
  kind: 'transaction', label, timestampMs: 1700000000000, elapsedMs: 125, outcome: 'passed',
});

for (const [mode, tail, expected] of [
  ['complete at EOF', sample('final'), {baseline: 1, final: 1}],
  ['truncated at EOF', '{"kind":', {baseline: 1}],
  ['malformed terminated line', '{"kind":\n', {baseline: 1}],
]) {
  test('native JSON report with ' + mode, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'json-tail-'));
    t.after(() => rm(dir, {recursive: true, force: true}));
    const writer = join(dir, 'report-writer');
    // Atomic publication makes the terminated case one read. For a pending tail,
    // the writer waits until the CLI reporter sees the baseline before exiting.
    await writeFile(writer, `#!${process.execPath}
const fs = require('node:fs');
if (process.argv.includes('--version')) { console.log('2.6.1'); process.exit(0); }
const report = process.env.MINIPERF_MOLOTOV_REPORT;
fs.writeFileSync(report + '.part', ${JSON.stringify(sample('baseline') + '\n' + tail)});
fs.renameSync(report + '.part', report);
if (${!tail.endsWith('\n')}) {
  setTimeout(() => process.exit(9), 10000).unref();
  const wait = setInterval(() => { if (fs.existsSync(process.env.READ_MARKER)) clearInterval(wait); }, 10);
}
`, {mode: 0o700});
    const plugin = join(dir, 'node_modules', 'read-witness');
    await mkdir(plugin, {recursive: true});
    await writeFile(join(plugin, 'package.json'), JSON.stringify({
      name: 'read-witness', version: '1.0.0', type: 'module', main: 'index.js',
    }));
    await writeFile(join(plugin, 'index.js'), `import {writeFileSync} from 'node:fs';
export default {
  manifest: {id: 'witness', packageVersion: '1.0.0', sdkVersion: '^0.1.0', configSchema: {type: 'object'},
    hooks: [], sampleKinds: [], controls: [], capabilities: []},
  contributions: {reporters: {read: {onSample(s) {
    if (s.kind === 'observation' && s.label === 'baseline') writeFileSync(process.env.READ_MARKER, 'read');
  }}}},
};`);
    await writeFile(join(dir, 'scenario.py'), '# Controlled report input.\n');
    await writeFile(join(dir, 'plan.json'), JSON.stringify({
      settings: {plugins: ['read-witness'], pluginTrust: {allowUnsigned: true}, 'artifacts-dir': 'out'},
      modules: {molotov: {path: writer}},
      execution: [{executor: 'molotov', scenario: 'local', iterations: 1}],
      scenarios: {local: {script: 'scenario.py'}}, reporting: ['witness:read'],
    }));
    const marker = join(dir, 'read-marker');
    const run = spawnSync(process.execPath, [cli, '-n', 'plan.json'], {
      cwd: dir, encoding: 'utf8', timeout: 20000, env: {...process.env, HOME: dir, READ_MARKER: marker},
    });
    const diagnostics = run.stdout + run.stderr;
    assert.ifError(run.error);
    assert.equal(run.status, expected.final ? 0 : 1, diagnostics);
    if (!expected.final) assert.match(diagnostics, /Invalid molotov JSON result/);
    const kpis = await readFile(join(dir, 'out', 'maxoperf-kpis.ldjson'), 'utf8');
    const counts = {};
    for (const row of kpis.trim().split('\n').filter(Boolean).map(JSON.parse)) {
      if (row.outcome === 'all' && row.label !== 'COMBINED') counts[row.label] = (counts[row.label] ?? 0) + row.count;
    }
    assert.deepEqual(counts, expected);
    assert.equal(await readFile(marker, 'utf8'), 'read');
  });
}
