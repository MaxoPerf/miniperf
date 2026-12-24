// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createVirtualDisplay } from '../dist/services/virtual-display.js';
const requiresDisplay = {
  skip: process.platform !== 'linux' || !existsSync('/usr/bin/Xvfb') || !existsSync('/usr/bin/xdpyinfo'),
  timeout: 30000,
};
const ctx = () => ({ signal: new AbortController().signal, emit: async () => {}, reportFailure: () => {} });

test('real Xvfb is ready for two clients and teardown restores DISPLAY', requiresDisplay, async () => {
  const old = process.env.DISPLAY,
    service = createVirtualDisplay({ width: 640, height: 480 }, { path: '/usr/bin/Xvfb' });
  try {
    await service.startup(ctx());
    const current = process.env.DISPLAY;
    assert.match(current, /^:\d+$/);
    for (let n = 0; n < 2; n++) {
      const client = spawnSync('/usr/bin/xdpyinfo', ['-display', current], { encoding: 'utf8' });
      assert.equal(client.status, 0, client.stderr);
      assert.match(client.stdout, /640x480/);
    }
    assert.equal(await service.check(ctx()), false);
    await service.shutdown(ctx());
    assert.equal(process.env.DISPLAY, old);
    assert.notEqual(spawnSync('/usr/bin/xdpyinfo', ['-display', current], { encoding: 'utf8' }).status, 0);
  } finally {
    await service.shutdown(ctx());
    if (old === undefined) delete process.env.DISPLAY;
    else process.env.DISPLAY = old;
  }
});
test(
  'failed startup and unexpected display exit fail rather than reporting ready',
  requiresDisplay,
  async () => {
    const bad = createVirtualDisplay({}, { path: '/no/such/Xvfb' });
    await assert.rejects(bad.startup(ctx()), /Xvfb/);
    await bad.shutdown(ctx());
    const service = createVirtualDisplay({}, { path: '/usr/bin/Xvfb' });
    try {
      const { promise, resolve } = Promise.withResolvers();
      await service.startup({ ...ctx(), reportFailure: resolve });
      const listing = spawnSync('ps', ['-o', 'pid=,args=', '--ppid', String(process.pid)], {
        encoding: 'utf8',
      }).stdout;
      const match = listing
        .split('\n')
        .map((line) => /^\s*(\d+)\s+\/usr\/bin\/Xvfb\b/.exec(line))
        .find(Boolean);
      assert.ok(match, 'owned Xvfb process');
      const pid = Number(match[1]);
      process.kill(pid, 'SIGTERM');
      assert.match((await promise).message, /display.*exited/i);
      assert.throws(() => service.check(ctx()), /display.*(exited|failed)/i);
    } finally {
      await service.shutdown(ctx());
    }
  },
);
test('rejects invalid dimensions before starting any process', () => {
  assert.throws(() => createVirtualDisplay({ width: -1 }, {}), /width/i);
});

// feature: pluginContributions/services modules/virtual-display modules/screenshoter modules/capturehar
test(
  'registered local service aliases start real display and cloud-only services warn',
  requiresDisplay,
  async () => {
    const { createBuiltinService } = await import('../dist/services.js');
    const { ResultAggregator } = await import('../dist/results.js');
    const { resolveBuiltinPlan } = await import('../dist/session.js');
    const messages = [],
      options = {
        projectDir: process.cwd(),
        artifactsDir: process.cwd(),
        output: (s) => messages.push(s),
        results: new ResultAggregator(),
        moduleSettings: { path: '/usr/bin/Xvfb' },
        provisioning: 'local',
      };
    const plan = resolveBuiltinPlan(
      {
        version: '1.0.0',
        provisioning: 'local',
        executions: [],
        services: ['display-alias', 'capture-alias', 'appium-alias', 'screenshot-alias'].map((module) => ({
          module,
        })),
        reporting: [],
      },
      {
        modules: {
          'display-alias': { class: 'vendor.modules.services.VirtualDisplay' },
          'capture-alias': { class: 'vendor.modules.hosted.ServiceStubCaptureHAR' },
          'screenshot-alias': { class: 'vendor.modules.hosted.ServiceStubScreenshoter' },
          'appium-alias': { class: 'vendor.modules.services.AppiumLoader' },
        },
      },
    );
    assert.deepEqual(
      plan.services.map((x) => x.module),
      ['virtual-display', 'capturehar', 'appium', 'screenshoter'],
    );
    const { __sourceModule, ...displaySpec } = plan.services[0];
    const display = createBuiltinService(displaySpec.module, displaySpec, options);
    try {
      await display.startup(ctx());
      assert.equal(
        spawnSync('/usr/bin/xdpyinfo', ['-display', process.env.DISPLAY], { encoding: 'utf8' }).status,
        0,
      );
    } finally {
      await display.shutdown(ctx());
    }
    for (const name of ['screenshoter', 'capturehar']) {
      const stub = createBuiltinService(name, { module: name }, options);
      await stub.startup(ctx());
      assert.match(messages.at(-1), new RegExp(name));
      assert.match(messages.at(-1), /no capture was produced/);
      assert.throws(
        () => createBuiltinService(name, { module: name }, { ...options, provisioning: 'cloud' }),
        /hosted capture/i,
      );
    }
  },
);

test(
  'session shares the display with a real pytest child and restores it',
  { skip: requiresDisplay.skip || !process.env.MINIPERF_TEST_PYTEST, timeout: 30000 },
  async () => {
    const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { compilePlan } = await import('../dist/plan.js');
    const { runSession } = await import('../dist/session.js');
    const dir = await mkdtemp(join(tmpdir(), 'display-session-'));
    const old = process.env.DISPLAY;
    try {
      await writeFile(
        join(dir, 'test_display.py'),
        "import os, subprocess\ndef test_display():\n    assert os.environ.get('DISPLAY')\n    assert '800x600 pixels' in subprocess.check_output(['/usr/bin/xdpyinfo','-display',os.environ['DISPLAY']], text=True)\n",
      );
      const config = {
        execution: [{ executor: 'pytest', scenario: 'display' }],
        scenarios: { display: { script: 'test_display.py' } },
        services: [{ module: 'virtual-display', width: 800 }, { module: 'virtual-display', height: 600 }],
        modules: {
          'virtual-display': { path: '/usr/bin/Xvfb' },
          pytest: { command: process.env.MINIPERF_TEST_PYTEST },
        },
      };
      const events = [];
      await runSession(compilePlan(config), config, {
        projectDir: dir,
        artifactsDir: dir,
        onSample: async (event) => events.push(event),
      });
      assert.ok(events.some((e) => e.kind === 'functional-case' && e.status === 'passed'));
      assert.equal(process.env.DISPLAY, old);
    } finally {
      if (old === undefined) delete process.env.DISPLAY;
      else process.env.DISPLAY = old;
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test(
  'a synchronous launch error releases display ownership for the next run',
  { skip: process.platform === 'win32' },
  async () => {
    const invalid = createVirtualDisplay({}, { path: 'Xvfb\0' });
    await assert.rejects(invalid.startup(ctx()), /null byte/i);
    const next = createVirtualDisplay({}, { path: '/missing/Xvfb' });
    try {
      await assert.rejects(next.startup(ctx()), /ENOENT/);
    } finally {
      await invalid.shutdown(ctx());
      await next.shutdown(ctx());
    }
  },
);
