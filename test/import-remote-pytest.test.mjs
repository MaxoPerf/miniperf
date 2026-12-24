// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { replayExecutors } from '../dist/executors/replay.js';

const cli = join(import.meta.dirname, '../dist/cli.js');
const loader = 'external-results-loader';
const formats = ['remote-pytest', 'remote-selenium'];
const epoch = Date.parse('2026-01-01T10:00:00Z');
const iso = offset => new Date(epoch + offset).toISOString();
const browse = '<testcase classname="shop" name="browse" time="0.025"/>';
const legacy = '<testcase classname="shop" name="checkout" time="0.042"/>';
const failed = '<testcase classname="shop" name="confirm" time="0.001">' +
  '<failure message="AssertionError: token=PRIVATE">assert password=PRIVATE</failure></testcase>';
const skipped = '<testcase name="later" time="0"><skipped/></testcase>';
const suite = (offset, cases) => '<testsuite timestamp="' + iso(offset) + '">' + cases + '</testsuite>';
function line(offset, item, concurrency) {
  const xml = suite(offset, item);
  return JSON.stringify(concurrency === undefined ? xml : { xml, concurrency }) + '\n';
}
// Two invocations match the same final XML case signature. The journal clock
// and worker peaks survive reconciliation, even when the suite clock differs.
const journal = line(100, browse, 3) + line(200, browse, 2) + line(300, legacy);
const report = '<testsuites>' + suite(400, browse + browse + legacy + failed + skipped) + '</testsuites>';

async function fixture(t) {
  const cwd = await mkdtemp(join(await realpath(tmpdir()), 'mp-remote-cases-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const dir = join(cwd, 'native');
  await mkdir(dir);
  const save = async (rows, xml) => {
    await writeFile(join(dir, 'cases.ndjson'), rows);
    if (xml === undefined) await rm(join(dir, 'report.xml'), { force: true });
    else await writeFile(join(dir, 'report.xml'), xml);
  };
  const events = [];
  const ctx = { signal: t.signal, async emit(event) { events.push(event); } };
  async function replay(format) {
    const reader = await replayExecutors[loader].create({
      projectDir: cwd, scenarioId: 'shop-1', scenarioName: 'shop',
      scenario: { 'data-format': format, 'data-file': 'native/cases.ndjson' },
    }, ctx);
    try {
      await reader.prepare?.(ctx);
      await reader.startup?.(ctx);
      while (!await reader.check(ctx)) t.signal.throwIfAborted();
    } finally {
      await reader.shutdown?.(ctx);
      await reader.postProcess?.(ctx);
    }
    return events;
  }
  return { cwd, save, replay, events };
}

for (const format of formats) {
  test(format + ' reconciles repeated cases once and retains final-only verdicts', async t => {
    const { save, replay } = await fixture(t);
    await save(journal, report);
    const events = await replay(format);
    assert.ok(events.every(e => e.executor === loader && e.scenarioId === 'shop-1' &&
      e.scenarioRef === 'shop' && e.evidenceAvailability === 'unavailable' && e.timestamp === e.timestampMs));
    assert.doesNotMatch(JSON.stringify(events), /PRIVATE/);
    const cases = events.filter(e => e.kind === 'functional-case');
    assert.deepEqual(cases.map(e => [e.label, e.timestampMs - epoch, e.elapsedMs, e.status]), [
      ['shop::browse', 100, 25, 'passed'], ['shop::browse', 200, 25, 'passed'],
      ['shop::checkout', 300, 42, 'passed'], ['shop::confirm', 400, 1, 'failed'],
      ['later', 400, 0, 'skipped'],
    ]);
    const samples = events.filter(e => e.kind !== 'functional-case');
    assert.deepEqual(samples.map(e => [e.timestampMs - epoch, e.outcome]), [
      [100, 'passed'], [200, 'passed'], [300, 'passed'], [400, 'failed_assertion'],
    ]);
    assert.ok(samples.every(e => e.sampleKind === 'transaction'));
    assert.deepEqual(samples.map(e => e.concurrency),
      format === 'remote-pytest' ? [3, 2, undefined, undefined] : Array(4).fill(undefined));
    if (format === 'remote-pytest') {
      assert.ok(samples[0].partitionId);
      assert.equal(samples[0].partitionId, samples[1].partitionId);
    }
  });

  test(format + ' preflights both files without leaking malformed content or emitting a prefix', async t => {
    const { cwd, save, replay, events } = await fixture(t);
    // A project-level report cannot substitute for the missing sibling.
    await writeFile(join(cwd, 'report.xml'), report);
    for (const [rows, xml] of [
      [journal, undefined],
      [journal, report.replace(browse, '')],
      [journal, report.replace('0.042', '0.043')],
      [journal, report.slice(0, -1)],
      [journal.slice(0, -1), report],
      [journal + '{"PRIVATE":\n', report],
      [journal.replace('"concurrency":3', '"concurrency":-1'), report],
      [journal, report.replace(iso(400), 'PRIVATE')],
      [journal.replace(iso(100), 'PRIVATE'), report],
      [journal.repeat(150) + 'PRIVATE\n', suite(400, (browse + browse + legacy).repeat(150))],
    ]) {
      await save(rows, xml);
      await assert.rejects(replay(format), error => {
        assert.doesNotMatch(error.message, /PRIVATE|Unsupported data-format/);
        assert.ok(!error.message.includes(cwd));
        return true;
      });
      assert.deepEqual(events, []);
    }
  });
}

test('camel-case YAML replays remote pytest and Selenium artifacts offline', { timeout: 60000 }, async t => {
  const { cwd, save } = await fixture(t);
  await save(journal, report);
  const run = (...args) => promisify(execFile)(process.execPath, [cli, ...args],
    { cwd, signal: t.signal, timeout: 15000 });
  for (const format of formats) {
    await writeFile(join(cwd, 'run.yaml'), `execution:
  - executor: external-results-loader
    scenario: shop
scenarios:
  shop:
    dataFormat: ${format}
    dataFile: native/cases.ndjson
`);
    const result = await run('-n', '-q', '-o', 'settings.artifactsDir=' + format, 'run.yaml');
    const { stdout } = await run('inspect', format, '--tier=transaction');
    const { summary } = JSON.parse(stdout);
    assert.equal(summary.count, 4);
    assert.equal(summary.outcomes.passed, 3);
    assert.equal(summary.outcomes.failed_assertion, 1);
    const errors = await readFile(join(cwd, format, 'maxoperf-errors.ldjson'), 'utf8');
    assert.doesNotMatch([result.stderr, result.stdout, stdout, errors].join('\n'), /PRIVATE/);
  }
});

test('SDK snapshots both buffers before yielding and honors cancellation', async () => {
  const { readRemoteCases } = await import('../dist/index.js');
  const bytes = Buffer.from(journal);
  const xml = Buffer.from(report);
  const options = { scenarioId: 'shop' };
  const pending = readRemoteCases('remote-pytest', bytes, xml, options);
  bytes.fill(0);
  xml.fill(0);
  assert.equal((await pending).length, 9);
  const controller = new AbortController();
  const stopped = readRemoteCases('remote-pytest', Buffer.from(journal), Buffer.from(report),
    { ...options, signal: controller.signal });
  controller.abort();
  await assert.rejects(stopped, { name: 'AbortError' });
});
