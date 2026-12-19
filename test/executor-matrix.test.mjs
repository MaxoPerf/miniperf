import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { reconcile } from '../scripts/ci/executor-matrix.mjs';

const revision = 'a'.repeat(40);
const targets = ['JM', 'KH', 'KB', 'GA', 'LO', 'SE', 'PW'];
const columns = [['versions'], ['install'], ['plugins'], ['yaml'], ['input', 'export'], ['inline'], ['patch']];
const ids = targets.flatMap(target => columns.map((_, i) => target + (i + 1)));
const script = 'scripts/ci/executor-matrix.mjs';

function fixture(selected = targets) {
  const advertised = selected.flatMap(target => ['1.0.0', '2.0.0'].map(version =>
    ({ target, version, os: 'linux', arch: 'x64' })));
  const required = advertised.flatMap(({ target, ...host }) =>
    columns.flatMap((names, i) => (target === 'KB' ? [...names, 'browser-action'] : names)
      .map(name => ({ cell: target + (i + 1), ...host, case: name, fixtureDigest: 'b'.repeat(64) }))));
  const results = required.map((entry, i) => ({
    ...entry, source: 'qualification', status: 'passed', run: 1, attempt: 1, proof: 'artifact-' + i,
  }));
  return { manifest: { schema: 1, advertised, required }, evidence: { schema: 1, revision, results } };
}

function check({ manifest, evidence }) {
  return reconcile(manifest, evidence, revision);
}

function cli(args, exit, path = script) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [path, ...args], { encoding: 'utf8', timeout: 5000 });
  assert.equal(status, exit, stderr);
  assert.match(stdout, /MiniPerf local qualification/);
  assert.match(stdout, /Managed parity: unassessed/);
  assert.match(stdout, /Mandatory checks: none enforced/);
  assert.match(stdout, /0 verified, 49 open/);
  assert.deepEqual(stdout.match(/\b[A-Z]{2}[1-7]\b/g), ids);
  assert.equal(stdout.match(/\b[A-Z]{2}[1-7] open\b/g)?.length, 49);
  assert.doesNotMatch(stdout + stderr, /SECRET/);
  if (exit) assert.ok(stderr.trim(), 'expected an actionable diagnostic');
  else assert.equal(stderr, '');
  return { stdout, stderr };
}

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'executor-matrix-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('CLI reports deterministic local gaps and denies sign-off even with a full synthetic file', t => {
  const { stdout } = cli([], 0);
  assert.equal(cli([], 0).stdout, stdout);
  assert.match(cli(['--complete'], 1).stderr, /incomplete/);
  const path = join(scratch(t), 'candidate.json');
  const args = ['--evidence', path, '--revision', revision];
  const { evidence } = fixture();
  writeFileSync(path, JSON.stringify(evidence));
  assert.match(cli(args, 1).stderr, /untrusted/);
  assert.match(cli([...args, '--complete'], 1).stderr, /untrusted/);
  evidence.results.at(-1).status = 'failed';
  writeFileSync(path, JSON.stringify(evidence));
  assert.match(cli(args, 1).stderr, /failed/);
});

test('CLI rejects bad arguments, absent and malformed evidence without echoing input', t => {
  const path = join(scratch(t), 'SECRET.json');
  const args = ['--revision', revision, '--evidence', path];
  for (const bad of [args, ['--SECRET'], ['--revision', revision], ['--evidence', path]]) cli(bad, 1);
  writeFileSync(path, 'SECRET');
  cli(args, 1);
  writeFileSync(path, JSON.stringify({ schema: 1, revision, results: [{ proof: 'SECRET' }] }));
  assert.match(cli(args, 1).stderr, /results\[0\]/);
  const { evidence } = fixture();
  evidence.results[0].case = 'SECRET';
  writeFileSync(path, JSON.stringify(evidence));
  assert.match(cli(args, 1).stderr, /invalid case/);
  writeFileSync(path, JSON.stringify(fixture().evidence));
  assert.match(cli(['--revision', 'f'.repeat(40), '--evidence', path], 1).stderr, /revision/);
});

test('CLI rejects nonempty production inventory and unauthorized manifest keys', t => {
  const dir = scratch(t);
  const copy = join(dir, 'executor-matrix.mjs');
  copyFileSync(script, copy);
  const { advertised, required } = fixture().manifest;
  for (const change of [{ advertised }, { required }, { verified: 'SECRET' }]) {
    writeFileSync(join(dir, 'executor-requirements.json'),
      JSON.stringify({ schema: 1, advertised: [], required: [], ...change }));
    assert.match(cli([], 1, copy).stderr, /executor-requirements.json/);
  }
});

test('offline reconciliation distinguishes a simulated subset, partial, missing and complete', () => {
  const data = fixture(['JM']);
  const subset = check(data);
  assert.equal(subset.complete, false);
  assert.equal(subset.cells.JM1.status, 'verified');
  assert.equal(subset.cells.KB1.status, 'missing');
  data.evidence.results.shift();
  const partial = check(data);
  assert.equal(partial.cells.JM1.status, 'partial');
  assert.deepEqual(partial.cells.JM1.gaps, [{ ...data.manifest.required[0], reason: 'missing' }]);
  data.evidence.results = [];
  assert.equal(check(data).cells.JM1.status, 'missing');
  const full = fixture();
  const result = check(full);
  assert.equal(result.complete, true);
  assert.deepEqual(Object.keys(result.cells), ids);
  assert.ok(Object.values(result.cells).every(cell => cell.status === 'verified'));
  full.evidence.results.reverse();
  full.manifest.required.reverse();
  assert.deepEqual(check(full), result);
});

test('only qualification can cover a required skip, and no retry can erase a failure', () => {
  const data = fixture();
  const results = data.evidence.results;
  results[0].source = 'ordinary';
  results[0].status = 'skipped';
  results.push({ ...results[0], run: 2, status: 'passed' });
  assert.equal(check(data).cells.JM1.gaps[0].reason, 'skipped');
  results.at(-1).source = 'qualification';
  assert.equal(check(data).complete, true);
  results[0].status = 'failed';
  assert.equal(check(data).cells.JM1.status, 'failed');
  results.reverse();
  assert.equal(check(data).complete, false);
  assert.equal(check(data).cells.JM1.gaps[0].reason, 'failed');
});

test('ordinary success cannot qualify a native case', () => {
  const data = fixture();
  data.evidence.results[0].source = 'ordinary';
  const result = check(data);
  assert.equal(result.complete, false);
  assert.equal(result.cells.JM1.gaps[0].reason, 'missing qualification');
});

test('other hosts, pins and k6 HTTP successes cannot cover a skipped browser case', () => {
  const data = fixture(['KH', 'KB']);
  const { advertised, required } = data.manifest;
  const { results } = data.evidence;
  const arm = row => ({ ...row, arch: 'arm64' });
  for (const rows of [advertised, required, results]) rows.push(...rows.map(arm));
  const skipped = results.find(row => row.cell === 'KB4' && row.case === 'yaml');
  Object.assign(skipped, { source: 'ordinary', status: 'skipped' });
  const result = check(data);
  assert.equal(result.cells.KH4.status, 'verified');
  assert.equal(result.cells.KB4.status, 'partial');
  assert.equal(result.cells.KB4.gaps[0].reason, 'skipped');
  results.push({ ...skipped, source: 'qualification', status: 'passed' });
  assert.equal(check(data).cells.KB4.status, 'verified');
});

test('unselected has no proof and cannot stand in for selection', () => {
  const data = fixture();
  const first = data.evidence.results[0];
  first.status = 'unselected';
  assert.throws(() => check(data), /proof/);
  first.proof = null;
  assert.equal(check(data).cells.JM1.gaps[0].reason, 'unselected');
  data.evidence.results.push({ ...first, run: 2, status: 'passed', proof: 'receipt' });
  assert.equal(check(data).complete, true);
});

test('every advertised host and at least two distinct pins per target are required', () => {
  const data = fixture(['JM']);
  const [first, second] = data.manifest.advertised;
  data.manifest.advertised.push({ ...first, arch: 'arm64' });
  assert.throws(() => check(data), /JM1/);
  second.version = first.version;
  second.os = 'darwin';
  assert.throws(() => check(data), /pins/);
});

test('missing native direction, browser action or capability keeps its specific cell open', () => {
  for (const [cell, name] of [['JM5', 'input'], ['JM5', 'export'], ['KB5', 'browser-action'], ['KB3', 'plugins']]) {
    const data = fixture();
    const keep = row => row.cell !== cell || row.case !== name;
    data.evidence.results = data.evidence.results.filter(keep);
    const result = check(data);
    assert.equal(result.complete, false);
    assert.equal(result.cells[cell].status, 'partial');
    assert.equal(result.cells[cell].gaps[0].case, name);
    data.manifest.required = data.manifest.required.filter(keep);
    assert.throws(() => check(data), new RegExp(cell + '.*' + name));
  }
});

test('rejects invalid envelopes, duplicate records, mixed attempts and unrelated receipts', () => {
  for (const field of ['advertised', 'required', 'results']) {
    const data = fixture();
    const rows = data.manifest[field] ?? data.evidence[field];
    rows.push({ ...rows[0] });
    assert.throws(() => check(data), /duplicate/);
  }
  for (const change of [{ revision: 'c'.repeat(40) }, { revision: 'a' }, { schema: 2 }, { results: null }, { trusted: true }]) {
    const data = fixture();
    Object.assign(data.evidence, change);
    assert.throws(() => check(data), /evidence/);
  }
  for (const change of [
    { version: '2.x' }, { version: '3.0.0' }, { os: 'darwin' }, { arch: 'arm64' },
    { fixtureDigest: 'd'.repeat(64) }, { cell: 'KH1' }, { case: 'plugins' }, { source: 'mock' },
    { run: 0 }, { attempt: 1.5 }, { attempt: 2 }, { proof: '' }, { proof: ['id'] },
    { status: 'verified' }, { extra: 'unexpected' },
  ]) {
    const data = fixture(['JM']);
    Object.assign(data.evidence.results[0], change);
    assert.throws(() => check(data), /results\[/, JSON.stringify(change));
  }
});
