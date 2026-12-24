// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { caseEvents } from '../dist/executors/functional/readers.js';
import { readSeleniumTransactions } from '../dist/executors/functional/selenium-results.js';
import { importSelenium } from '../dist/executors/import-selenium.js';

const row = {
  index: 0,
  label: 'Browse',
  start: 1736257100000.125,
  end: 1736257100055.625,
  elapsed: 55.25,
  assertion: false,
  error: null,
};
const encode = (...rows) => Buffer.from(rows.map((value) => JSON.stringify(value) + '\n').join(''));
const read = (data) => [...importSelenium(data, 's', 'shop')];

// feature: executors/selenium
test('recorded Selenium transaction times, repeated names and failure classes survive import', () => {
  const results = read(
    encode(
      row,
      { ...row, index: 1, start: row.start + 100, end: row.end + 100, error: 'AssertionError', assertion: true },
      { ...row, index: 2, start: row.start + 200, end: row.end + 200, elapsed: 0, error: 'NoSuchElementException' },
    ),
  );
  const common = {
    executor: 'selenium',
    scenarioId: 's',
    scenarioRef: 'shop',
    label: 'Browse',
    timestampSource: 'case',
    evidenceAvailability: 'unavailable',
    elapsedMs: 55.25,
    timestamp: 1736257100000,
    timestampMs: 1736257100000,
  };
  assert.deepEqual(results[0], { ...common, kind: 'functional-case', status: 'passed' });
  assert.deepEqual(results[1], { ...common, kind: 'observation', sampleKind: 'transaction', outcome: 'passed' });
  assert.equal(results.length, 6);
  assert.equal(results[2].status, 'failed');
  assert.equal(results[3].outcome, 'failed_assertion');
  assert.equal(results[3].error.message, 'AssertionError');
  assert.equal(results[4].message, 'NoSuchElementException');
  assert.equal(results[5].kind, 'replay-unclassified');
  assert.equal(results[5].failureObserved, true);
  assert.equal(results[5].elapsedMs, 0);
  for (const sample of results) assert.ok(!('responseCode' in sample));
});

test('Selenium metadata is sanitized before emitting cases, transactions or errors', () => {
  const data = encode({
    ...row,
    label: 'https://example.org/hidden?token=hidden',
    error: '\x1b[31mBearer hidden\nCookie: id=hidden',
    assertion: true,
  });
  const events = [...importSelenium(data, 's')];
  assert.equal(events[0].scenarioRef, undefined);
  assert.equal(events[1].error.message, events[0].message);
  assert.doesNotMatch(JSON.stringify(events), /hidden|u001b/);
});

test('offline Selenium reports require complete newline-terminated rows and valid metrics', () => {
  const invalid = (e) => e.message.includes('Selenium') && !e.message.includes('hidden');
  for (const item of [
    { index: 1 },
    { start: undefined },
    { start: -1 },
    { start: 1e20, end: 1e20 },
    { end: 0 },
    { elapsed: null },
    { elapsed: -1 },
    { elapsed: '55.25' },
    { elapsed: 1e308 },
    { assertion: true },
    { assertion: 'true' },
    { error: {} },
    { error: '' },
    { label: 'COMBINED' },
    { label: ' ' },
    { label: 3 },
    { label: 'a'.repeat(8193) },
    { timestamp: 'hidden' },
  ])
    assert.throws(() => read(encode({ ...row, ...item })), invalid);
  for (const data of [
    Buffer.alloc(0),
    Buffer.from('{"hidden":\n'),
    Buffer.from([255, 10]),
    encode(row).subarray(0, -1),
    encode(row, row),
    Buffer.concat([encode(row), Buffer.from('{"index":1')]),
    Buffer.alloc(16 * 1024 * 1024 + 1),
  ])
    assert.throws(() => read(data), invalid);
});

const {
  MINIPERF_TEST_SELENIUM_PYTEST: pytest,
  MINIPERF_TEST_CHROME: chrome,
  MINIPERF_TEST_CHROMEDRIVER: driver,
} = process.env;
if (pytest && chrome && driver)
  test('generated Selenium report imports after Chrome and the target stop', { timeout: 60000 }, async (t) => {
    const { seleniumScript } = await import('../dist/executors/functional/selenium-runtime.js');
    const { seleniumScenario } = await import('../dist/executors/functional/selenium-actions.js');
    const dir = await mkdtemp(join(tmpdir(), 'selenium-replay-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const server = createServer((req, res) => res.end('<title>Books</title>'));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const transactionPath = join(dir, 'transactions.ldjson');
    const url = 'http://127.0.0.1:' + server.address().port + '/';
    try {
      const scenario = seleniumScenario({
        requests: [
          { label: 'Open', url, actions: ['assertTitle(Books)'] },
          { label: 'Check', url, actions: ['assertTitle(Missing)'] },
        ],
      });
      const config = {
        ...scenario,
        chromeBinary: chrome,
        driverPath: driver,
        headless: true,
        noSandbox: true,
        hostModule: null,
        capture: false,
        transactionPath,
      };
      const script = seleniumScript(JSON.stringify(JSON.stringify(config)));
      await writeFile(join(dir, 'test_generated.py'), script);
      await assert.rejects(
        promisify(execFile)(pytest, ['-q', 'test_generated.py'], {
          cwd: dir,
          env: { ...process.env, HOME: dir },
          timeout: 50000,
          signal: t.signal,
        }),
        { code: 1 },
      );
    } finally {
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
    }
    const live = await readSeleniumTransactions(transactionPath, ['Open', 'Check'], false);
    assert.deepEqual(
      live.map((r) => r.status),
      ['passed', 'failed'],
    );
    const expected = caseEvents(live, { executor: 'selenium', scenarioId: 's', scenarioRef: 'shop' });
    assert.deepEqual(
      read(await readFile(transactionPath)),
      expected.map((e) => ({ ...e, timestampSource: 'case', evidenceAvailability: 'unavailable' })),
    );
  });
