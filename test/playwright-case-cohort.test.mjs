// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { functionalExecutors } from '../dist/executors/functional.js';

const native = { skip: !process.env.MINIPERF_TEST_PLAYWRIGHT, timeout: 65000 };
async function until(check) {
  const end = Date.now() + 15000;
  while (!check()) {
    if (Date.now() > end) throw Error('Timed out waiting for the browser or cohort');
    await sleep(20);
  }
}
async function fixture(t, body, config, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'playwright-isolated-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const held = new Map(),
    seen = [];
  const server = createServer((req, res) => {
    if (!req.url.startsWith('/case/')) {
      res.writeHead(204).end();
      return;
    }
    seen.push(req.url);
    held.set(req.url, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  );
  const source =
    `const {test, expect} = require('@playwright/test');\n` +
    (process.env.MINIPERF_TEST_CHROME
      ? `test.use({launchOptions:{executablePath:${JSON.stringify(process.env.MINIPERF_TEST_CHROME)}}});\n`
      : '') +
    body.replaceAll('ORIGIN', 'http://127.0.0.1:' + server.address().port);
  const script = join(dir, 'native[isolated].spec.cjs');
  await writeFile(script, source);
  if (config) await writeFile(join(dir, 'playwright.config.cjs'), config);
  let control,
    revision = 0;
  const events = [];
  const scope = { runId: 'r', sessionId: 's', runnerId: 'n', scenarioId: 'x' };
  const abort = new AbortController();
  const ctx = {
    signal: abort.signal,
    emit: async (e) => events.push(e),
    reportFailure: () => {},
    registerControl: (r) => {
      control = r;
    },
  };
  const module = await functionalExecutors.playwright.create(
    {
      ...scope,
      projectDir: dir,
      scenario: { script, ...options },
      captureErrorBodies: false,
      moduleSettings: { command: process.env.MINIPERF_TEST_PLAYWRIGHT, caseIsolation: true },
    },
    ctx,
  );
  t.after(async () => {
    for (const r of held.values()) r.end();
    await module.shutdown(ctx);
    await module.postProcess?.(ctx);
  });
  return {
    module,
    ctx,
    abort,
    dir,
    held,
    seen,
    events,
    script,
    source,
    start: async () => {
      await module.prepare(ctx);
      await module.startup(ctx);
      assert.ok(control, 'registered live case controls');
    },
    command: (kind, extra) =>
      control.apply(
        {
          ...scope,
          revision: ++revision,
          previousRevision: revision - 1,
          correlationId: String(revision),
          deadlineMs: 15000,
          kind,
          ...extra,
        },
        ctx.signal,
      ),
    release: (key) =>
      held
        .get('/case/' + key)
        .writeHead(200, { 'content-type': 'text/html' })
        .end('<title>held</title>'),
  };
}
const heldCase = (name) =>
  `test('${name}',async({page})=>{await page.goto('ORIGIN/case/${name}');expect(await page.title()).toBe('held')});`;
test(
  'isolated Playwright browsers grow and drain while retained workers finish each case exactly once',
  native,
  async (t) => {
    const f = await fixture(t, ['one', 'two', 'three'].map(heldCase).join('\n'));
    await f.start();
    await until(() => f.held.has('/case/one'));
    assert.equal((await f.command('concurrency', { target: 2 })).status, 'applied');
    await until(() => f.held.has('/case/two'));
    let drained = false;
    const drain = f.command('concurrency', { target: 1 }).then((r) => {
      drained = true;
      return r;
    });
    await sleep(100);
    assert.equal(drained, false);
    f.release('two');
    assert.equal((await drain).status, 'applied');
    assert.deepEqual(f.seen, ['/case/one', '/case/two']);
    f.release('one');
    await until(() => f.held.has('/case/three'));
    f.release('three');
    const end = Date.now() + 15000;
    while (!(await f.module.check(f.ctx))) {
      assert.ok(Date.now() < end);
      await sleep(25);
    }
    assert.deepEqual(f.seen, ['/case/one', '/case/two', '/case/three']);
    const rows = f.events.filter((e) => e.kind === 'observation');
    assert.equal(rows.length, 3);
    assert.ok(rows.every((e) => e.outcome === 'passed' && e.workerId && e.caseId));
    assert.equal(new Set(rows.map((e) => e.caseId)).size, 3);
    assert.equal(f.events.filter((e) => e.kind === 'functional-case').length, 3);
    const ids = Object.fromEntries(rows.map((e) => [e.label, e.workerId]));
    assert.equal(ids.one, ids.three);
    assert.notEqual(ids.one, ids.two);
  },
);
test(
  'force stop closes the held Playwright browser and prevents pending case admission',
  native,
  async (t) => {
    const f = await fixture(t, [heldCase('held'), heldCase('queued')].join('\n'));
    await f.start();
    await until(() => f.held.has('/case/held'));
    const close = once(f.held.get('/case/held'), 'close');
    assert.equal((await f.command('stop', { mode: 'force' })).status, 'applied');
    await close;
    assert.deepEqual(f.seen, ['/case/held']);
    assert.equal(f.events.filter((e) => e.kind === 'observation' && e.outcome === 'passed').length, 0);
  },
);
test(
  'isolated Playwright refuses shared configuration, shared hooks and ambiguous case locations',
  native,
  async (t) => {
    for (const [source, config, message] of [
      [heldCase('one'), 'module.exports = {retries:1}', /config|retr/i],
      ['test.beforeAll(async()=>{});\n' + heldCase('one'), null, /beforeAll|shared/i],
      ['test.describe.serial("serial",()=>{' + heldCase('one') + '});', null, /serial/i],
      [
        'const custom=test.extend({shared:[async({},use)=>use({}),{scope:"worker"}]}); custom("shared",async()=>{});',
        null,
        /fixture/i,
      ],
      [`for (const n of ['a','b']) test(n, async()=>{});`, null, /location|ambiguous/i],
    ]) {
      const f = await fixture(t, source, config);
      await assert.rejects(f.module.prepare(f.ctx), message);
      assert.deepEqual(f.seen, []);
    }
  },
);

test(
  'a changed case at the discovered location is refused before its browser work starts',
  native,
  async (t) => {
    const f = await fixture(t, heldCase('original'));
    await f.module.prepare(f.ctx);
    await writeFile(f.script, f.source.replaceAll('original', 'replacement'));
    await f.module.startup(f.ctx);
    await assert.rejects(async () => {
      const deadline = Date.now() + 15000;
      while (!(await f.module.check(f.ctx))) {
        assert.ok(Date.now() < deadline);
        await sleep(25);
      }
    }, /selected case differs/);
    assert.deepEqual(f.seen, []);
    assert.deepEqual(
      f.events.filter((e) => e.kind === 'observation'),
      [],
    );
  },
);
test('cancelling native discovery terminates the loader before any cases start', native, async (t) => {
  const f = await fixture(
    t,
    "require('fs').writeFileSync('discovery-pid',String(process.pid)); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,60000);",
  );
  const pending = f.module.prepare(f.ctx);
  const marker = join(f.dir, 'discovery-pid');
  let pid;
  const deadline = Date.now() + 10000;
  while (!pid) {
    try {
      pid = Number(await readFile(marker, 'utf8'));
    } catch {
      assert.ok(Date.now() < deadline);
      await sleep(20);
    }
  }
  f.abort.abort(new Error('cancel discovery'));
  await assert.rejects(pending, /cancel discovery|abort/i);
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  assert.deepEqual(f.seen, []);
});

test('isolated Playwright children retain reporting options and repeated leaf labels', native, async t => {
  const f = await fixture(t, `test('parent', async () => {
    await test.step('setup', async () => {});
    await test.step('outer', async () => {
      await test.step('leaf', async () => {});
      await test.step('leaf', async () => {});
    });
  });`, undefined, {reportGranularity:'step-leaf', reportExcludePrefix:'setup'});
  await f.start();
  const end = Date.now() + 15000;
  while (!(await f.module.check(f.ctx))) {
    assert.ok(Date.now() < end);
    await sleep(25);
  }
  assert.deepEqual(f.events.filter(e=>e.kind==='observation').map(e=>e.label),['leaf','leaf']);
});

test('isolated Playwright reports why a test file failed to load', native, async (t) => {
  const f = await fixture(t, 'require("miniperf-missing-helper"); test("never", async()=>{});');
  await assert.rejects(f.start(), /miniperf-missing-helper/);
});
