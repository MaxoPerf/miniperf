// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { readNativeReport } from '@maxoperf/miniperf';
import { importTestng } from '../dist/executors/import-testng.js';
import { prepareTestng } from '../dist/executors/functional/testng-source.js';
import { caseEvents } from '../dist/executors/functional/readers.js';

const b64 = (value) => Buffer.from(value).toString('base64');
const fields = ['passed', '1705000000000', '0', b64('réserve'), b64('Shop.réserve'), 'false', '', ''];
const report = (...rows) => Buffer.from([...rows.map((row) => row.join('\t')), 'complete', ''].join('\n'));
const identity = { scenarioId: 'suite', scenarioRef: 'Book', executor: 'external-results-loader' };
const read = (bytes) => [...importTestng(bytes, identity.scenarioId, identity.scenarioRef)];

test('TestNG listener TSV preserves repeated invocations, zero times and observed failures', () => {
  const unknown = ['failed', '1705000000001', '4', b64('setup'), b64('Shop.setup'), 'false', b64('error'), ''];
  const skip = ['skipped', '1705000000002', '1', b64('next'), b64('Shop.next'), 'false', b64('skipped'), ''];
  const bytes = report(fields, fields, unknown, skip);
  const rows = read(bytes);
  assert.deepEqual(rows, [...readNativeReport('testng-tsv', bytes, 'suite', 'Book')]);
  assert.deepEqual(rows, read(Buffer.from(bytes.toString().replaceAll('\n', '\r\n'))));
  assert.deepEqual(rows.map((e) => e.status ?? e.outcome),
    ['passed', 'passed', 'passed', 'passed', 'failed', 'unclassified', 'skipped']);
  assert.deepEqual(rows[0], rows[2]);
  assert.equal(rows[0].caseName, 'Shop.réserve');
  assert.equal(rows[0].elapsedMs, 0);
  assert.equal(rows[0].timestamp, 1705000000000);
  assert.equal(rows[5].failureObserved, true);
  assert.ok(rows.every((row) => row.timestampSource === 'case' && row.evidenceAvailability === 'unavailable'));
  assert.ok([...importTestng(bytes, 'suite')].every((row) => !('scenarioRef' in row)));
});

test('TestNG redacts method, class, trace and error before projecting the case and transaction', () => {
  const method = 'password=PRIVATE';
  const [sample, tx] = read(report([
    'failed', '1705000000000', '2', b64(method), b64('Shop.' + method), 'true',
    b64('\x1b[31mBearer PRIVATE\x1b[0m'), b64('at https://user:PRIVATE@example.test/path/PRIVATE\ntoken=PRIVATE'),
  ]));
  assert.equal(tx.outcome, 'failed_assertion');
  assert.equal(sample.message, tx.error.message);
  assert.ok(sample.stacktrace && sample.caseName);
  assert.doesNotMatch(JSON.stringify([sample, tx]), /PRIVATE|\\u001b/);
});

test('TestNG rejects truncated, malformed or ambiguous reports before the first case', () => {
  const complete = report(fields);
  const bad = [
    Buffer.alloc(0), Buffer.from('complete\n'), Buffer.from('PRIVATE\n'),
    complete.subarray(0, -1), complete.subarray(0, -9), Buffer.concat([complete, complete]),
    Buffer.concat([complete, Buffer.from('\n')]), Buffer.concat([Buffer.of(0xff), complete]),
    report(fields, fields.slice(0, -1)), report(fields, [...fields, 'PRIVATE']),
    Buffer.alloc(16 * 1024 * 1024 + 1),
  ];
  for (const [index, values] of [
    [0, ['unknown', 'PASS', 'PRIVATE']], [1, ['', '1.0', '1e3', '-1', '8640000000000001']],
    [2, ['', '-1', ' 0', '01', '9007199254740992']], [3, ['', b64(' '), b64('other')]],
    [4, ['', b64('wrong.name')]], [5, ['1', '', 'True', 'PRIVATE']],
    [6, ['Zw', 'Zh==', 'Zw===', '!!', '/w==']], [7, ['Zg== ', 'Zg==!', 'Zg--', '/w==']],
  ]) {
    for (const value of values) bad.push(report(fields, fields.with(index, value)));
  }
  for (const bytes of bad) assert.throws(
    () => importTestng(bytes, 'suite').next(),
    (e) => /TestNG/.test(e.message) && !e.message.includes('PRIVATE'),
  );
});

const java = process.env.MINIPERF_TEST_JAVA;
const testngClasspath = process.env.MINIPERF_TEST_TESTNG_CP;
test('real TestNG listener output replays the live cases across two suites', {
  skip: (!java || !testngClasspath) && 'Set MINIPERF_TEST_JAVA and MINIPERF_TEST_TESTNG_CP',
  timeout: 60000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'import-testng-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'Shop.java');
  await writeFile(file, `import org.testng.annotations.Test;
public class Shop {
  @Test public void reserve() {}
  @Test public void check() { throw new AssertionError("incorrect result"); }
  @Test public void skip() { throw new org.testng.SkipException("unavailable"); }
}`);
  const native = await prepareTestng(dir, file, dir, java, { testngClasspath }, {}, { iterations: 2 }, t.signal);
  await promisify(execFile)(java, native.args, { cwd: dir, signal: t.signal });
  const cases = await native.readCases();
  assert.deepEqual(cases.map((row) => row.status).sort(),
    ['failed', 'failed', 'passed', 'passed', 'skipped', 'skipped']);
  const bytes = await readFile(join(dir, 'testng-results.tsv'));
  assert.deepEqual(read(bytes), caseEvents(cases, identity).map((event) => ({
    ...event, timestampSource: 'case', evidenceAvailability: 'unavailable',
  })));

  const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
  const run = (...args) => promisify(execFile)(process.execPath, [cli, ...args], { cwd: dir, signal: t.signal });
  await writeFile(join(dir, 'replay.yaml'), `execution:
  - executor: external-results-loader
    scenario: shop
scenarios:
  shop:
    dataFormat: testng-tsv
    dataFile: testng-results.tsv
`);
  await run('-n', '-q', '-o', 'settings.artifactsDir=out', 'replay.yaml');
  const { stdout } = await run('inspect', 'out', '--tier=transaction');
  const { summary } = JSON.parse(stdout);
  assert.equal(summary.count, 4);
  assert.equal(summary.outcomes.passed, 2);
  assert.equal(summary.outcomes.failed_assertion, 2);
});
