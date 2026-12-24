// tier: unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { createRunArtifacts, createEarlyLogger, shareableText } from '../dist/artifacts.js';
import { defaults } from '../dist/defaults.js';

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
  assert.equal(readFileSync(old, 'utf8'), 'before sensitive-value\n');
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


test('collision-safe files and concurrent writers preserve each run', () => fixture(dir => {
  mkdirSync(join(dir, 'run'));
  writeFileSync(join(dir, 'run', 'effective.yml'), 'original');
  writeFileSync(join(dir, 'run', 'miniperf.log'), 'original log');
  const a = createRunArtifacts({cwd: dir, directory: 'run', effective: {run: 'a'}, console: () => {}});
  const b = createRunArtifacts({cwd: dir, directory: 'run', effective: {run: 'b'}, console: () => {}});
  a.write('info', 'a'); b.write('info', 'b');
  assert.notEqual(a.logPath, b.logPath);
  assert.equal(readFileSync(join(dir, 'run', 'effective.yml'), 'utf8'), 'original');
  assert.equal(readFileSync(join(dir, 'run', 'miniperf.log'), 'utf8'), 'original log');
  assert.equal(JSON.parse(readFileSync(join(dir, 'run', 'effective.json'), 'utf8')).run, 'a');
  assert.equal(JSON.parse(readFileSync(join(dir, 'run', 'effective-1.json'), 'utf8')).run, 'b');
  a.close(); b.close();
}));

test('early logging transfers safely and scrubs resolved headers and URLs', () => fixture(dir => {
  const original = join(dir, 'explicit.log');
  writeFileSync(original, 'unrelated preexisting data\n');
  const logger = createEarlyLogger({cwd: dir, logPath: original, console: () => {}});
  logger.write('info', 'early authorization: Bearer abc');
  const config = {headers: {Authorization: 'Bearer abc', 'X-Api-Key': 'keyvalue'}, url: 'https://user:pass@example.com/private-token?custom=secret#frag', secret: 'resolved-secret'};
  const artifacts = createRunArtifacts({cwd: dir, directory: 'run', effective: config, logger});
  artifacts.write('info', 'resolved-secret');
  const log = readFileSync(artifacts.logPath, 'utf8');
  const dump = readFileSync(join(dir, 'run', 'effective.json'), 'utf8');
  for (const secret of ['Bearer abc', 'keyvalue', 'user:pass', 'private-token', 'custom=secret', 'resolved-secret']) assert.equal(dump.includes(secret), false);
  assert.equal(log.includes('Bearer abc'), false);
  assert.equal(log.includes('resolved-secret'), false);
  assert.ok(readFileSync(original, 'utf8').startsWith('unrelated preexisting data'));
  artifacts.close();
}));

test('failed attach leaves explicit log intact', () => fixture(dir => {
  const original = join(dir, 'explicit.log');
  writeFileSync(original, 'keep');
  const logger = createEarlyLogger({logPath: original, console: () => {}});
  assert.throws(() => logger.attach(join(dir, 'missing'), []));
  assert.equal(readFileSync(original, 'utf8'), 'keep');
  logger.close();
}));

test('overlapping log handoffs read their open source and leave a replacement path alone', () => fixture(dir => {
  const path=join(dir,'shared.log');
  const first=createEarlyLogger({logPath:path,console:()=>{}});
  const second=createEarlyLogger({logPath:path,console:()=>{}});
  try {
    mkdirSync(join(dir,'run'));
    first.write('info','shared start');
    const one=first.attach(join(dir,'run'),[]);
    assert.equal(existsSync(path),false);
    writeFileSync(path,'unrelated replacement');
    second.write('info','second run');
    const two=second.attach(join(dir,'run'),[]);
    assert.notEqual(one,two);
    assert.match(readFileSync(one,'utf8'),/shared start/);
    assert.match(readFileSync(two,'utf8'),/second run/);
    assert.equal(readFileSync(path,'utf8'),'unrelated replacement');
  } finally {first.close();second.close();}
}));

test('snapshot redaction keeps a URL that has nothing to redact exactly as written', () => {
  for (const url of ['http://blazedemo.com', 'http://Blazedemo.com${PagePath}', 'http://localhost:8080']) assert.equal(shareableText(url), url);
  assert.equal(shareableText('http://u:p@host.test'), 'http://redacted@host.test/');
  assert.equal(shareableText('http://host.test/a?q=1'), 'http://host.test/********?q=********');
});

test('snapshots omit shipped module classes so releases with other class spellings can re-read them', () => fixture(dir => {
  const modules = {'final-stats': {class: defaults.modules['final-stats'].class, summary: true},
    jmeter: {class: 'acme.modules.jmeter.JMeterExecutor'}, custom: {class: 'miniperf.modules.FinalStatus'}};
  const artifacts = createRunArtifacts({cwd: dir, directory: 'run', effective: {modules}, merged: {modules}, console: () => {}});
  for (const phase of ['effective', 'merged']) {
    assert.deepEqual(JSON.parse(readFileSync(join(artifacts.directory, `${phase}.json`), 'utf8')).modules,
      {'final-stats': {summary: true}, jmeter: modules.jmeter, custom: modules.custom});
  }
  assert.equal(modules['final-stats'].class, defaults.modules['final-stats'].class);
  artifacts.close();
}));
