// tier: unit
// Also covers the executor's own streaming pass, driven without the tool.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile, appendFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GatlingTextLog, gatlingBinaryReader } from '../dist/executors/classic/gatling-log.js';
import { classicExecutors } from '../dist/executors/classic.js';

function binary(...records) {
  const parts = [];
  const b = (n) => parts.push(Buffer.from([n]));
  const i = (n) => { const x = Buffer.alloc(4); x.writeInt32BE(n); parts.push(x); };
  const q = (n) => { const x = Buffer.alloc(8); x.writeBigInt64BE(BigInt(n)); parts.push(x); };
  const str = (s) => { const x = Buffer.from(s, 'latin1'); i(x.length); if (x.length) { parts.push(x); b(0); } };
  b(0); str('3.13.5'); str('Fixture'); q(100000); str(''); i(0); i(0);
  const sizes = [];
  let defined = false;
  for (const r of records) {
    const before = Buffer.concat(parts).length;
    if (r === 'start') { b(2); i(0); b(1); i(0); }
    if (r === 'end') { b(2); i(0); b(0); i(5); }
    if (r === 'req') { b(1); i(0); if (!defined) { i(1); str('same'); } else i(-1); i(5); i(15); b(1); if (!defined) { i(2); str(''); } else i(-2); defined = true; }
    sizes.push([before, Buffer.concat(parts).length]);
  }
  return { data: Buffer.concat(parts), sizes };
}

// feature: executors/gatling
test('a truncated binary user record is counted once, when it is complete', () => {
  const { data, sizes } = binary('start', 'start', 'req', 'end', 'req');
  const reader = gatlingBinaryReader('requests');
  assert.deepEqual(reader(data.subarray(0, sizes[1][1] - 2), true), []);
  const rows = reader(data.subarray(0, sizes[3][1]), true);
  assert.deepEqual(rows.map((r) => r.users), [2]);
  assert.deepEqual(reader(data, true).map((r) => r.users), [1]);
});

// feature: executors/gatling
test('text USER lines count users on the following request rows, including pre-3.4 logs', () => {
  for (const [version, user] of [['3.9.5', (e, t) => `USER\tS\t${e}\t${t}`], ['2.3.1', (e, t) => `USER\tS\tid\t${e}\t${t}`]]) {
    const log = new GatlingTextLog();
    const req = version === '3.9.5' ? 'REQUEST\t\ta\t1000\t1010\tOK' : 'REQUEST\t1\t\ta\t1000\t1010\tOK';
    const lines = [`RUN\tx\ty\t900\t\t${version}`, user('START', 1000), user('START', 1010), req, user('END', 1020), req];
    const rows = lines.map((l) => log.read(l)).filter(Boolean);
    assert.deepEqual(rows.map((r) => r.users), [2, 1]);
  }
});

// feature: executors/gatling
test('text request rows keep their message trimmed', () => {
  const log = new GatlingTextLog();
  log.read('RUN\tx\ty\t900\t\t3.9.5');
  assert.equal(log.read('REQUEST\t\ta\t1000\t1010\tKO\tboom \t').message, 'boom');
});

// A Gatling executor that is past prepare(): the tool is running (or done) and has a results folder.
async function running(t, legacy) {
  const dir = await mkdtemp(join(process.env.MINIPERF_QUAL_TMP ?? tmpdir(), 'gatling-live-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const run = join(dir, 'results', 'sim');
  await mkdir(run, { recursive: true });
  const events = [];
  const ctx = { signal: t.signal, emit: async (e) => events.push(e), reportFailure: () => {} };
  const task = classicExecutors.gatling.create({ scenarioId: 's' }, ctx);
  Object.assign(task, { dir, legacy: legacy ? ['x'] : undefined, done: false, code: 0 });
  const rows = () => events.filter((e) => e.kind === 'observation');
  return { task, ctx, events, rows, log: join(run, 'simulation.log'), dir };
}
const text = [
  'RUN\tx\ty\t900\t\t3.9.5',
  'USER\tS\tSTART\t1000',
  'USER\tS\tSTART\t1010',
  'REQUEST\t\ta\t1000\t1010\tOK',
  'REQUEST\t\tb\t1010\t1020\tKO\tboom',
];

// feature: executors/gatling
test('a text log streams while the tool runs and each row is emitted once', async (t) => {
  const { task, ctx, rows, log } = await running(t, true);
  await writeFile(log, text.slice(0, 4).join('\n') + '\n' + text[4].slice(0, 12));
  assert.equal(await task.check(ctx), false);
  assert.deepEqual(rows().map((e) => [e.label, e.concurrency, e.partitionId]), [['a', 2, 'users']]);
  await appendFile(log, text[4].slice(12) + '\n');
  task.done = true;
  assert.equal(await task.check(ctx), true);
  assert.deepEqual(rows().map((e) => [e.label, e.outcome]), [['a', 'passed'], ['b', 'failed_error_code']]);
});

// feature: executors/gatling
test('a log that shrinks or moves during the run is an error', async (t) => {
  const { task, ctx, log } = await running(t, true);
  await writeFile(log, text.join('\n') + '\n');
  await task.check(ctx);
  await writeFile(log, text.slice(0, 4).join('\n') + '\n');
  task.done = true;
  await assert.rejects(task.check(ctx), /Gatling simulation log changed during execution/);
  const moved = await running(t, true);
  await writeFile(moved.log, text.join('\n') + '\n');
  await moved.task.check(moved.ctx);
  moved.task.livePath = join(moved.dir, 'elsewhere.log');
  moved.task.done = true;
  await assert.rejects(moved.task.check(moved.ctx), /Gatling simulation log changed during execution/);
});

// feature: executors/gatling
test('a log that is a symbolic link is never followed', async (t) => {
  const { task, ctx, log, dir } = await running(t, true);
  await writeFile(join(dir, 'real.log'), text.join('\n') + '\n');
  await symlink(join(dir, 'real.log'), log);
  await assert.rejects(task.check(ctx));
});

// feature: executors/gatling
test('a binary log streams complete records while the tool runs and users are reported', async (t) => {
  const { task, ctx, rows, log } = await running(t, false);
  const { data, sizes } = binary('start', 'start', 'req', 'end', 'req');
  await writeFile(log, data.subarray(0, sizes[2][1]));
  assert.equal(await task.check(ctx), false);
  assert.deepEqual(rows().map((e) => e.concurrency), [2]);
  task.nextRead = 0;
  await writeFile(log, data);
  task.done = true;
  assert.equal(await task.check(ctx), true);
  assert.deepEqual(rows().map((e) => e.concurrency), [2, 1]);
});

async function withProfile(value, fn) {
  const before = process.env.MINIPERF_RESULT_PROFILE;
  if (value === undefined) delete process.env.MINIPERF_RESULT_PROFILE; else process.env.MINIPERF_RESULT_PROFILE = value;
  try { return await fn(); } finally {
    if (before === undefined) delete process.env.MINIPERF_RESULT_PROFILE; else process.env.MINIPERF_RESULT_PROFILE = before;
  }
}

// feature: executors/gatling
test('only the platform profile names the expected body text in the generated check', async () => {
  const { generateGatlingSimulation } = await import('../dist/executors/classic/gatling-generated.js');
  const make = () => generateGatlingSimulation({ requests: [{ url: 'http://127.0.0.1/a', assert: [{ contains: 'needle' }] }] }, { iterations: 1 }, [], {});
  const local = await withProfile(undefined, make);
  assert.match(local, /\.name\("miniperf authored assertion 1 \(body\)"\)/);
  const platform = await withProfile('platform', make);
  assert.doesNotMatch(platform, /\.name\("miniperf authored assertion/);
  const name = /\.name\(text\(((?:"[A-Za-z0-9+/=]+",? ?)+)\)\)/.exec(platform);
  assert.ok(name, 'the name is encoded text');
  assert.equal(Buffer.from(name[1].replace(/["\s,]/g, ''), 'base64').toString(),
    'miniperf authored assertion 1 (body): substring(needle).find.exists');
});

// feature: executors/gatling
test('a failed generated body check reports the expected text without the marker', async () => {
  const { koFailure } = await import('../dist/executors/classic/gatling-generated.js');
  const failure = koFailure('miniperf authored assertion 1 (body): substring(needle).find.exists, but nothing');
  assert.equal(failure.outcome, 'failed_assertion');
  assert.equal(failure.error.message, 'substring(needle).find.exists, but nothing');
  assert.equal(koFailure('miniperf authored assertion 2 (http-code), found 503').error.message,
    'miniperf authored assertion 2 (http-code), found 503');
});

// feature: executors/gatling
test('an authored simulation reports transactions only on the platform profile', async (t) => {
  for (const [profile, expected] of [[undefined, undefined], ['platform', 'transactions']]) {
    const task = classicExecutors.gatling.create({ scenarioId: 's', scenario: { script: 'Sim.scala' } }, {});
    await withProfile(profile, () => task.prepare({ signal: t.signal, emit: async () => {} }).catch(() => {}));
    assert.equal(task.groups, expected);
  }
});
