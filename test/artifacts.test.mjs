import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { createRunArtifacts } from '../dist/artifacts.js';

function fixture(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'miniperf-artifacts-'));
  try { fn(dir); } finally { rmSync(dir, {recursive: true, force: true}); }
}

test('captures independently redacted snapshots and updates effective phase', () => fixture(dir => {
  const effective = {nested: [{apiToken: 'top secret', PASSWORD: 'other', emptySecret: '', count: 2}], value: Infinity};
  const merged = {nested: [{apiToken: 'old secret'}]};
  const artifacts = createRunArtifacts({cwd: dir, directory: 'run', effective, merged, console: () => {}});
  for (const ext of ['json', 'yml']) {
    const parseDump = ext === 'json' ? JSON.parse : parse;
    const dump = parseDump(readFileSync(join(artifacts.directory, `effective.${ext}`), 'utf8'));
    assert.deepEqual(dump.nested, [{apiToken: '********', PASSWORD: '********', emptySecret: '', count: 2}]);
    assert.equal(dump.value, 'Infinity');
    assert.equal(parseDump(readFileSync(join(artifacts.directory, `merged.${ext}`), 'utf8')).nested[0].apiToken, '********');
  }
  assert.equal(effective.nested[0].apiToken, 'top secret');
  const witness = artifacts.capture('effective', {scenario: 'changed'});
  assert.equal(witness.dump_phase, 'effective');
  assert.equal(JSON.parse(readFileSync(witness.files[1], 'utf8')).scenario, 'changed');
  artifacts.close();
  assert.throws(() => artifacts.write('info', 'late'), /closed/);
}));

test('transfers explicit logs, scrubs secrets and filters console', () => fixture(dir => {
  const old = join(dir, 'old.log');
  writeFileSync(old, 'before sensitive-value\n');
  const output = [];
  const artifacts = createRunArtifacts({cwd: dir, directory: 'run', logPath: old, effective: {accessToken: 'sensitive-value'}, consoleLevel: 'warning', console: line => output.push(line)});
  assert.equal(existsSync(old), false);
  artifacts.write('debug', 'secret sensitive-value');
  artifacts.write('warning', 'warning sensitive-value');
  const log = readFileSync(artifacts.logPath, 'utf8');
  assert.ok(log.includes('before ********'));
  assert.ok(log.includes('secret ********'));
  assert.equal(log.includes('sensitive-value'), false);
  assert.equal(output.length, 1);
  assert.ok(output[0].includes('warning ********'));
  artifacts.close();
}));

test('empty log path disables file logging and existing directories are reused', () => fixture(dir => {
  mkdirSync(join(dir, 'run'));
  writeFileSync(join(dir, 'run', 'keep'), 'untouched');
  const artifacts = createRunArtifacts({cwd: dir, directory: 'run', logPath: '', effective: {}, console: () => {}});
  artifacts.write('info', 'hello');
  assert.equal(artifacts.logPath, null);
  assert.equal(existsSync(join(dir, 'run', 'miniperf.log')), false);
  assert.equal(readFileSync(join(dir, 'run', 'keep'), 'utf8'), 'untouched');
}));

test('expands timestamp and environment and fails when directory is a file', () => fixture(dir => {
  const artifacts = createRunArtifacts({cwd: dir, directory: '${ROOT}/%Y-%m-%d_%H-%M-%S.%f', env: {ROOT: 'output'}, now: new Date(2026, 0, 2, 3, 4, 5, 6), effective: {}, logPath: ''});
  assert.equal(artifacts.directory, join(dir, 'output', '2026-01-02_03-04-05.006000'));
  writeFileSync(join(dir, 'file'), 'x');
  assert.throws(() => createRunArtifacts({cwd: dir, directory: 'file', effective: {}}));
}));
