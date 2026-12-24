// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import { runSchedule } from '../dist/scheduler.js';

const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const moduleWith = (name, events, overrides = {}) => ({
  prepare: async () => { events.push(`${name}:prepare`); },
  startup: async () => { events.push(`${name}:startup`); },
  check: async () => { events.push(`${name}:check`); return true; },
  shutdown: async () => { events.push(`${name}:shutdown`); },
  postProcess: async () => { events.push(`${name}:post`); },
  ...overrides,
});

test('prepares all before starting, overlaps members, delays the following group and flushes once', async () => {
  const events = [], firstStarted = deferred(), secondStarted = deferred();
  const a = moduleWith('a', events, { startup: async () => { events.push('a:startup'); firstStarted.resolve(); await secondStarted.promise; } });
  const b = moduleWith('b', events, { startup: async () => { await firstStarted.promise; events.push('b:startup'); secondStarted.resolve(); } });
  const c = moduleWith('c', events);
  const sleeps = [];
  await runSchedule([{ modules: [a, b] }, { modules: [c], delayMs: 42 }], { clock: { sleep: async ms => { sleeps.push(ms); } } });
  assert.deepEqual(events.slice(0, 3).sort(), ['a:prepare', 'b:prepare', 'c:prepare']);
  assert.ok(events.indexOf('c:startup') > events.indexOf('a:check'));
  assert.ok(events.indexOf('c:startup') > events.indexOf('b:check'));
  assert.deepEqual(sleeps, [42]);
  for (const name of ['a','b','c']) assert.equal(events.filter(x => x === `${name}:post`).length, 1);
});

test('startup failure cancels siblings, cleans up and retains first error even when cleanup fails', async () => {
  const events = [], failure = new Error('startup failed');
  const a = moduleWith('a', events, { startup: async () => { throw failure; }, shutdown: async () => { events.push('a:shutdown'); throw new Error('cleanup failed'); } });
  const b = moduleWith('b', events);
  await assert.rejects(runSchedule([{ modules: [a,b] }]), error => error === failure);
  for (const name of ['a','b']) {
    assert.equal(events.filter(x => x === `${name}:shutdown`).length, 1);
    assert.equal(events.filter(x => x === `${name}:post`).length, 1);
  }
  assert.ok(events.indexOf('a:post') > events.indexOf('b:shutdown'));
});

test('abort stops an in-flight child before waiting for its check and flushes once', async () => {
  const events = [], entered = deferred(), child = deferred(), controller = new AbortController();
  const instance = moduleWith('child', events, {
    check: async () => { entered.resolve(); await child.promise; events.push('child:check-end'); return true; },
    shutdown: async () => { events.push('child:shutdown'); child.resolve(); },
  });
  const run = runSchedule([{ modules: [instance] }], { signal: controller.signal });
  await entered.promise;
  controller.abort(new Error('interrupted'));
  await assert.rejects(run, /interrupted/);
  assert.ok(events.indexOf('child:shutdown') < events.indexOf('child:check-end'));
  assert.ok(events.indexOf('child:check-end') < events.indexOf('child:post'));
  assert.equal(events.filter(x => x === 'child:post').length, 1);
});

test('interrupt terminates a real in-flight child before final processing', async () => {
  const { spawn } = await import('node:child_process');
  const { once } = await import('node:events');
  const controller = new AbortController(), entered = deferred(), events = [];
  let child, exited;
  const instance = moduleWith('process', events, {
    startup: async () => {
      child = spawn(process.execPath, ['-e', 'process.stdout.write("ready\\n"); setInterval(() => {}, 1000)'], { stdio: ['ignore', 'pipe', 'pipe'] });
      exited = once(child, 'exit');
      await once(child.stdout, 'data');
    },
    check: async () => { entered.resolve(); await exited; events.push('process:check-end'); return true; },
    shutdown: async () => { child.kill('SIGTERM'); await exited; events.push('process:terminated'); },
  });
  const run = runSchedule([{ modules: [instance] }], { signal: controller.signal });
  await entered.promise;
  controller.abort(new Error('signal'));
  await assert.rejects(run, /signal/);
  assert.equal(child.signalCode, 'SIGTERM');
  assert.ok(events.indexOf('process:post') > events.indexOf('process:terminated'));
  assert.equal(events.filter(x => x === 'process:post').length, 1);
});

test('prepare failure prevents all startup and preserves error through post-processing failure', async () => {
  const events = [], failure = new Error('prepare failed');
  const a = moduleWith('a', events, { prepare: async () => { throw failure; }, postProcess: async () => { throw new Error('flush failed'); } });
  const b = moduleWith('b', events);
  await assert.rejects(runSchedule([{ modules: [a,b] }]), error => error === failure);
  assert.equal(events.some(x => x.endsWith(':startup')), false);
  assert.ok(events.includes('a:shutdown'));
  assert.ok(events.includes('b:shutdown'));
  assert.ok(events.includes('b:post'));
});

test('polls until finished and propagates cleanup failure on an otherwise successful run', async () => {
  const events = [], sleeps = [];
  let calls = 0;
  const m = moduleWith('a', events, { check: async () => ++calls === 3, shutdown: async () => { throw new Error('cleanup'); } });
  await assert.rejects(runSchedule([{ modules: [m] }], { checkIntervalMs: 17, clock: { sleep: async ms => { sleeps.push(ms); } } }), /cleanup/);
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [17, 17]);
  assert.ok(events.includes('a:post'));
});

test('admits a delayed module while its peer runs and enforces shared capacity', async () => {
  const events = [], firstEntered = deferred(), releaseFirst = deferred(), delayedStarted = deferred();
  let now = 0;
  const first = moduleWith('first', events, { check: async () => { firstEntered.resolve(); await releaseFirst.promise; return true; } });
  const delayed = moduleWith('delayed', events, { startup: async () => { events.push('delayed:startup'); delayedStarted.resolve(); } });
  const queued = moduleWith('queued', events);
  const clock = { now: () => now, sleep: async ms => { now += ms; await firstEntered.promise; } };
  const run = runSchedule([{ modules: [first, { module: delayed, startAtMs: 50 }, { module: queued, delayMs: 100 }] }], { clock, maxConcurrency: 2 });
  await delayedStarted.promise;
  assert.ok(events.includes('first:startup'));
  assert.equal(events.includes('queued:startup'), false);
  releaseFirst.resolve();
  await run;
  assert.ok(events.includes('queued:startup'));
  assert.equal(now, 100);
});

test('rejects samples when no consumer is configured', async () => {
  const events = [];
  const m = moduleWith('a', events, { check: async context => { await context.emit({ kind: 'sample', timestamp: 0 }); return true; } });
  await assert.rejects(runSchedule([{ modules: [m] }]), /No sample consumer configured/);
  assert.ok(events.includes('a:post'));
});

test('emit waits for the consumer, and a reported failure aborts the signal and fails the run', async () => {
  const events = [], release = deferred(), failure = new Error('adapter reported');
  let seen;
  const module = moduleWith('a', events, {
    check: async context => {
      seen = context.signal;
      const sent = context.emit({ kind: 'sample', timestamp: 0 }).then(() => events.push('a:emitted'));
      setImmediate(() => { events.push('release'); release.resolve(); });
      await sent;
      context.reportFailure(failure);
      return true;
    },
  });
  await assert.rejects(runSchedule([{ modules: [module] }], { context: { emit: () => release.promise, reportFailure() {} } }), error => error === failure);
  assert.ok(events.indexOf('release') < events.indexOf('a:emitted'));
  assert.equal(seen.aborted, true);
  assert.deepEqual(events.filter(x => x === 'a:shutdown' || x === 'a:post'), ['a:shutdown', 'a:post']);
});

test('an abort stops admission: the following group never starts but is still cleaned up', async () => {
  const events = [], entered = deferred(), controller = new AbortController();
  const first = moduleWith('a', events, { check: async context => { entered.resolve(); await new Promise(r => context.signal.addEventListener('abort', r, { once: true })); return true; } });
  const next = moduleWith('b', events);
  const run = runSchedule([{ modules: [first] }, { modules: [next] }], { signal: controller.signal });
  await entered.promise;
  controller.abort(new Error('stop admission'));
  await assert.rejects(run, /stop admission/);
  assert.equal(events.includes('b:startup'), false);
  for (const step of ['b:shutdown', 'b:post']) assert.equal(events.filter(x => x === step).length, 1);
});
