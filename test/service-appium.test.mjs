// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { spawnSync } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAppiumService } from '../dist/services/appium.js';
import { createBuiltinService } from '../dist/services.js';
const ctx = () => ({ signal: new AbortController().signal, emit: async () => {}, reportFailure: () => {} });
async function freePort() {
  const server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  await new Promise((r) => server.close(r));
  return port;
}
// feature: modules/appium
test(
  'real pinned Appium serves status and stops',
  { skip: !process.env.MINIPERF_APPIUM_BINARY, timeout: 45000 },
  async () => {
    const version = spawnSync(process.env.MINIPERF_APPIUM_BINARY, ['--version'], { encoding: 'utf8' });
    assert.equal(version.stdout.trim(), '1.22.0');
    const port = await freePort();
    const service = createBuiltinService(
      'appium',
      { module: 'appium' },
      { moduleSettings: { path: process.env.MINIPERF_APPIUM_BINARY, port, timeout: 20 } },
    );
    try {
      await service.startup(ctx());
      const response = await fetch(`http://127.0.0.1:${port}/wd/hub/status`);
      assert.equal(response.ok, true);
      const status = await response.json();
      assert.equal(status.value.build.version, '1.22.0');
      assert.equal(await service.check(ctx()), false);
      await service.shutdown(ctx());
      await assert.rejects(fetch(`http://127.0.0.1:${port}/wd/hub/status`));
    } finally {
      await service.shutdown(ctx());
    }
  },
);
test(
  'missing Appium and an unready child fail and are reaped',
  { skip: process.platform === 'win32' },
  async () => {
    const port = await freePort(),
      missing = createAppiumService({}, { path: '/missing/appium', port, timeout: 1 });
    await assert.rejects(missing.startup(ctx()), /Appium/);
    await missing.shutdown(ctx());
    const dir = await mkdtemp(join(tmpdir(), 'unready-appium-'));
    try {
      const file = join(dir, 'server');
      await writeFile(file, '#!/bin/sh\nexec sleep 30\n', { mode: 0o700 });
      const slow = createAppiumService({}, { path: file, port, timeout: 0.2 });
      await assert.rejects(slow.startup(ctx()), /timed out/);
      await slow.shutdown(ctx());
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test(
  'does not mistake an unrelated status server for its own child',
  { skip: process.platform === 'win32' },
  async () => {
    const { createServer: createHttp } = await import('node:http');
    const listener = createHttp((req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ value: { ready: true } }));
    });
    await new Promise((r) => listener.listen(0, '127.0.0.1', r));
    const port = listener.address().port;
    const dir = await mkdtemp(join(tmpdir(), 'foreign-appium-'));
    let service;
    try {
      const file = join(dir, 'server');
      await writeFile(file, '#!/bin/sh\nexec sleep 30\n', { mode: 0o700 });
      service = createAppiumService({}, { path: file, port, timeout: 0.2 });
      await assert.rejects(service.startup(ctx()), /timed out|in use/);
    } finally {
      await service?.shutdown(ctx());
      listener.closeAllConnections();
      await new Promise((r) => listener.close(r));
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test(
  'real Appium unexpected exit is surfaced',
  { skip: !process.env.MINIPERF_APPIUM_BINARY || process.platform !== 'linux', timeout: 45000 },
  async () => {
    const port = await freePort(),
      service = createAppiumService({}, { path: process.env.MINIPERF_APPIUM_BINARY, port, timeout: 20 });
    try {
      const { promise, resolve } = Promise.withResolvers();
      await service.startup({ ...ctx(), reportFailure: resolve });
      const lines = spawnSync('ps', ['-o', 'pid=,args=', '--ppid', String(process.pid)], {
        encoding: 'utf8',
      }).stdout;
      const match = lines
        .split('\n')
        .map((line) => /^\s*(\d+)\s+.*appium.*--address/.exec(line))
        .find(Boolean);
      assert.ok(match, 'owned Appium process');
      process.kill(Number(match[1]), 'SIGTERM');
      assert.match((await promise).message, /Appium exited/);
      assert.throws(() => service.check(ctx()), /Appium exited/);
    } finally {
      await service.shutdown(ctx());
    }
  },
);

test(
  'native listener announcement does not make an explicitly unready status healthy',
  { skip: process.platform === 'win32' },
  async () => {
    const port = await freePort(),
      dir = await mkdtemp(join(tmpdir(), 'unready-status-'));
    let service;
    try {
      const file = join(dir, 'server');
      await writeFile(
        file,
        `#!/usr/bin/env node\nconst http=require('node:http');const port=Number(process.argv[process.argv.indexOf('--port')+1]);http.createServer((req,res)=>{res.setHeader('content-type','application/json');res.end(JSON.stringify({value:{ready:false}}));}).listen(port,'127.0.0.1',()=>console.log('Appium REST http interface listener started on 127.0.0.1:'+port));\n`,
        { mode: 0o700 },
      );
      service = createAppiumService({}, { path: file, port, timeout: 0.4 });
      await assert.rejects(service.startup(ctx()), /timed out/);
    } finally {
      await service?.shutdown(ctx());
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test(
  'a long startup log does not hide the native listener announcement',
  {
    skip: !process.env.MINIPERF_APPIUM_BINARY || process.platform === 'win32',
    timeout: 15000,
  },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'verbose-appium-'));
    const wrapper = join(dir, 'server');
    await writeFile(
      wrapper,
      '#!/bin/sh\nhead -c 8192 /dev/zero\necho\nexec "$MINIPERF_APPIUM_BINARY" "$@"\n',
      { mode: 0o700 },
    );
    const service = createAppiumService({}, { path: wrapper, port: await freePort(), timeout: 4 });
    try {
      await service.startup(ctx());
      assert.equal(service.check(ctx()), false);
    } finally {
      await service.shutdown(ctx());
      await rm(dir, { recursive: true, force: true });
    }
  },
);
