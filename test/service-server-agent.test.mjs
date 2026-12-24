// tier: e2e
import { test } from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir, networkInterfaces } from 'node:os';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { createMonitoringService } from '../dist/services/monitoring.js';
import { createServerAgentClient } from '../dist/services/server-agent.js';

const cli = resolve('dist/cli.js'),
  execute = promisify(execFile);
const context = (signal = new AbortController().signal) => ({ signal });
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'miniperf-server-agent-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
async function peer(t, handler) {
  const commands = [],
    clients = new Set();
  const server = createServer((socket) => {
    clients.add(socket);
    socket.on('error', () => {});
    socket.once('close', () => clients.delete(socket));
    let pending = '';
    socket.on('data', (chunk) => {
      pending += chunk.toString();
      const lines = pending.split('\n');
      pending = lines.pop();
      for (const line of lines) {
        commands.push(line);
        handler(socket, line);
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    for (const socket of clients) socket.destroy();
    return new Promise((done) => server.close(done));
  });
  return { port: server.address().port, commands, clients };
}
async function until(fn, timeout = 4000) {
  const end = Date.now() + timeout;
  do {
    if (await fn()) return;
    await delay(10);
  } while (Date.now() < end);
  assert.fail('Timed out waiting for monitoring evidence');
}
test('ServerAgent probes and subscribes in configured order, reassembles frames and delivers each reading once', async (t) => {
  const dir = await fixture(t),
    samples = [];
  let remote;
  const p = await peer(t, (socket, line) => {
    remote = socket;
    if (line === 'test') {
      socket.write('Y');
      setImmediate(() => socket.write('ep\n'));
    }
  });
  const svc = createServerAgentClient(
    {
      address: '127.0.0.1:' + p.port,
      label: 'warehouse',
      interval: '2.9s',
      metrics: ['memory:total', 'cpu'],
      logging: true,
    },
    { artifactsDir: dir, onMonitoring: (s) => samples.push(s) },
  );
  const ctx = context();
  t.after(() => svc.shutdown(ctx));
  await svc.prepare(ctx);
  await svc.startup(ctx);
  await until(() => p.commands.length === 3);
  assert.deepEqual(p.commands, ['test', 'interval:2', 'metrics:memory:total\tcpu']);
  remote.write('17.25\t');
  await delay(20);
  await svc.check(ctx);
  assert.deepEqual(samples, []);
  remote.write('0\t\n-1\t2.5e1\tignored-native-extension\t\n');
  await until(async () => {
    await svc.check(ctx);
    return samples.length === 4;
  });
  await svc.check(ctx);
  assert.deepEqual(
    samples.map((s) => [s.source, s.metric, s.value, s.unit]),
    [
      ['warehouse', 'memory:total', 17.25, 'unspecified'],
      ['warehouse', 'cpu', 0, 'unspecified'],
      ['warehouse', 'memory:total', -1, 'unspecified'],
      ['warehouse', 'cpu', 25, 'unspecified'],
    ],
  );
  assert.ok(samples.every((s) => Number.isFinite(s.ts) && Math.abs(Date.now() / 1000 - s.ts) < 5));
  const csv = (await readFile(join(dir, 'SAlogs_127.0.0.1_' + p.port + '.csv'), 'utf8')).trimEnd().split('\n');
  assert.equal(csv[0], 'ts,cpu,memory:total');
  assert.deepEqual(
    csv.slice(1).map((l) => l.split(',').slice(1)),
    [
      ['0', '17.25'],
      ['25', '-1'],
    ],
  );
  await svc.shutdown(ctx);
  await until(() => p.commands.includes('exit') && p.clients.size === 0);
});
test('refused, malformed, stalled and aborted probes release the client without issuing a subscription', async (t) => {
  for (const mode of ['wrong', 'timeout', 'aborted', 'eof', 'refused'])
    await t.test(mode, async (t) => {
      const dir = await fixture(t),
        samples = [],
        controller = new AbortController();
      const p = await peer(t, (s, line) => {
        if (line === 'test') {
          if (mode === 'wrong') s.write('No!\n');
          if (mode === 'eof') s.end('Ye');
          if (mode === 'aborted') controller.abort();
        }
      });
      let port = p.port;
      if (mode === 'refused') {
        const unused = createServer();
        unused.listen(0, '127.0.0.1');
        await once(unused, 'listening');
        port = unused.address().port;
        await new Promise((r) => unused.close(r));
      }
      const svc = createServerAgentClient(
        { address: '127.0.0.1:' + port, metrics: ['cpu'], timeout: '200ms' },
        { artifactsDir: dir, onMonitoring: (s) => samples.push(s) },
      );
      await assert.rejects(svc.prepare(context(controller.signal)), /ServerAgent/);
      await svc.shutdown(context());
      await until(() => p.clients.size === 0);
      assert.ok(!p.commands.some((line) => line.startsWith('metrics:')));
      assert.deepEqual(samples, []);
    });
});
test('a disconnected or malformed metric stream fails without making up a replacement reading', async (t) => {
  for (const [label, frame, reason] of [
    ['clean EOF', '', /disconnected/],
    ['partial EOF', '8.', /partial metric frame/],
    ['missing column', '5\t\n', /number of values/],
    ['nonfinite', '5\tNaN\t\n', /invalid metric/],
    ['oversized', '0'.repeat(65537), /exceeds/],
  ])
    await t.test(label, async (t) => {
      const dir = await fixture(t),
        samples = [];
      const p = await peer(t, (s, line) => {
        if (line === 'test') s.write('Yep\n');
        if (line.startsWith('metrics:')) s.end('4\t2\t\n' + frame);
      });
      const svc = createServerAgentClient(
        { address: '127.0.0.1:' + p.port, metrics: ['cpu', 'memory'] },
        { artifactsDir: dir, onMonitoring: (s) => samples.push(s) },
      );
      const ctx = context();
      await svc.prepare(ctx);
      await svc.startup(ctx);
      try {
        await assert.rejects(
          until(async () => {
            await svc.check(ctx);
            return false;
          }),
          reason,
        );
      } finally {
        await svc.shutdown(ctx);
      }
      assert.deepEqual(
        samples.map((s) => [s.source, s.value]),
        [
          ['127.0.0.1:' + p.port, 4],
          ['127.0.0.1:' + p.port, 2],
        ],
      );
    });
});
test('a later failed probe closes previously prepared ServerAgent peers', async (t) => {
  const dir = await fixture(t);
  const first = await peer(t, (socket, line) => {
    if (line === 'test') socket.write('Yep\n');
  });
  const second = await peer(t, (socket, line) => {
    if (line === 'test') socket.write('No!\n');
  });
  const svc = createMonitoringService(
    { 'server-agent': [first, second].map((p) => ({ address: '127.0.0.1:' + p.port, metrics: ['cpu'] })) },
    { artifactsDir: dir },
  );
  const ctx = context();
  await assert.rejects(svc.prepare(ctx), /probe/);
  await svc.shutdown(ctx);
  await until(() => first.commands.includes('exit') && first.clients.size === 0 && second.clients.size === 0);
  assert.deepEqual(first.commands, ['test', 'exit']);
});
test('address defaults and wire field delimiters are validated before connection', () => {
  const options = { artifactsDir: tmpdir() };
  for (const cfg of [
    {},
    { address: 'bad/host', metrics: ['cpu'] },
    { address: 'localhost:65536', metrics: ['cpu'] },
    { address: 'localhost', metrics: ['cpu\nextra'] },
    { address: 'localhost', metrics: ['a\tb'] },
    { address: 'localhost', metrics: [] },
  ]) {
    assert.throws(() => createServerAgentClient(cfg, options), /ServerAgent/);
  }
  assert.ok(createServerAgentClient({ address: 'localhost', metrics: ['cpu'] }, options));
});
async function cliRun(dir, port, metrics, timeout = '2.5s') {
  const spec = {
    settings: { 'artifacts-dir': join(dir, 'out'), 'check-interval': '25ms' },
    execution: [{ executor: 'external-results-loader', scenario: 'retained', tail: true, 'results-timeout': timeout }],
    scenarios: { retained: { 'data-file': 'one.jtl' } },
    services: [
      {
        module: 'monitoring',
        'server-agent': [{ address: '127.0.0.1:' + port, label: 'observed', interval: '1s', metrics, logging: true }],
      },
    ],
  };
  await writeFile(
    join(dir, 'one.jtl'),
    'timeStamp,elapsed,label,responseCode,responseMessage,success\n1700000000000,1,retained,200,ok,true\n',
  );
  await writeFile(join(dir, 'run.json'), JSON.stringify(spec));
  return execute(process.execPath, [cli, '-n', join(dir, 'run.json')], {
    cwd: dir,
    env: { ...process.env, HOME: dir },
    timeout: 30_000,
  });
}
test('normal CLI delivers optional ServerAgent CSV and returns a failing exit on a broken connection', async (t) => {
  for (const dropping of [false, true])
    await t.test(dropping ? 'peer disconnect' : 'completed measurement', async (t) => {
      const dir = await fixture(t);
      const p = await peer(t, (s, line) => {
        if (line === 'test') s.write('Yep\n');
        if (line.startsWith('metrics:')) {
          s.write('32\t\n');
          if (dropping) s.end();
        }
      });
      if (dropping)
        await assert.rejects(
          cliRun(dir, p.port, ['cpu'], '400ms'),
          (e) => e.code === 1 && /disconnected/.test(e.stdout + e.stderr),
        );
      else {
        await cliRun(dir, p.port, ['cpu'], '400ms');
        await until(() => p.commands.includes('exit'));
      }
      const csv = (await readFile(join(dir, 'out', 'SAlogs_127.0.0.1_' + p.port + '.csv'), 'utf8')).trim().split('\n');
      assert.equal(csv.length, 2);
      assert.equal(csv[0], 'ts,cpu');
      assert.match(csv[1], /^\d+,32$/);
    });
});

const agentDir = process.env.MINIPERF_TEST_SERVERAGENT_DIR,
  image = process.env.MINIPERF_TEST_SERVERAGENT_IMAGE;
const java = process.env.MINIPERF_TEST_JAVA ?? 'java';
async function runIsolatedPeer(testName, interrupt) {
  assert.ok(agentDir, 'Set MINIPERF_TEST_SERVERAGENT_DIR to the extracted peer directory');
  assert.match(image, /^[a-zA-Z0-9][a-zA-Z0-9._:/@+-]*$/, 'Expected a local container image name or digest');
  const name = 'miniperf-server-agent-' + randomUUID();
  const args = [
    'run',
    '--pull=never',
    '--rm',
    '--name',
    name,
    '--network',
    'none',
    // A caller can keep its checked-out sources and engine files in a private directory.
    ...(process.getuid && process.getgid ? ['--user',process.getuid()+':'+process.getgid()] : []),
    '--read-only',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--tmpfs',
    '/tmp:rw,mode=1777',
    '--mount',
    `type=bind,src=${resolve('.')},dst=/candidate,readonly`,
    '--mount',
    `type=bind,src=${resolve(agentDir)},dst=/agent,readonly`,
    '--env',
    'HOME=/tmp',
    '--env',
    'MINIPERF_TEST_SERVERAGENT_DIR=/agent',
    '--env',
    'MINIPERF_TEST_SERVERAGENT_IMAGE=',
    '--env',
    'MINIPERF_TEST_JAVA=' + (process.env.MINIPERF_TEST_SERVERAGENT_IMAGE_JAVA ?? 'java'),
    '-w',
    '/candidate',
    '--entrypoint',
    'node',
    image,
    '--test',
    '--test-name-pattern=^' + testName + '$',
    '--test-reporter=./scripts/ci/require-all-tests.mjs',
    'test/service-server-agent.test.mjs',
  ];
  let stdout;
  try {
    ({ stdout } = await execute('docker', args, { timeout: 70_000 }));
  } catch (e) {
    if (e.killed) await execute('docker', ['rm', '--force', name], { timeout: 10_000 });
    throw new Error('Isolated ServerAgent test failed: ' + (e.stdout ?? '') + (e.stderr ?? e.message));
  }
  assert.match(stdout, /^# pass 1$/m);
  assert.match(stdout, /^# skipped 0$/m);
  const receipts = stdout.split('\n').filter((line) => line.startsWith('# server-agent-receipt '));
  assert.equal(receipts.length, 1, 'Missing isolated native measurement');
  const receipt = JSON.parse(receipts[0].slice('# server-agent-receipt '.length));
  assert.equal(receipt.interrupted, interrupt);
  return receipt;
}
for (const interrupt of [false, true]) {
  const name = interrupt
    ? 'native agent process loss fails the live CLI after one real metric'
    : 'unmodified Java ServerAgent sends actual OS memory metrics through the public CLI';
  test(name, { skip: !agentDir && !image, timeout: 90_000 }, async (t) => {
    if (image) {
      t.diagnostic('server-agent-receipt ' + JSON.stringify(await runIsolatedPeer(name, interrupt)));
      return;
    }
    // The upstream binary has no bind-address option. Only launch it in a loopback-only namespace.
    assert.ok(
      Object.values(networkInterfaces())
        .flat()
        .every((address) => address.internal),
      'ServerAgent native fixture requires a loopback-only network namespace',
    );
    for (const [file, digest] of [
      ['CMDRunner.jar', 'a1a8c258f2b43d79c7bd1f0b5637801e9acd4ddcd7abaace2299fd8379232b8a'],
      ['ServerAgent.jar', 'dbfac424aaecf266a915344bebbcc60b4618eb00880b4542353c0acb1cc84c5d'],
      ['lib/libsigar-amd64-linux.so', '0007a9d9cf4f6e4ce8ccc5a762a1de563d31522cd492075e567e7e11b76a8207'],
    ])
      assert.equal(
        createHash('sha256')
          .update(await readFile(join(agentDir, file)))
          .digest('hex'),
        digest,
        file,
      );
    const dir = await fixture(t);
    const endpoint = createServer();
    endpoint.listen(0, '127.0.0.1');
    await once(endpoint, 'listening');
    const port = endpoint.address().port;
    await new Promise((done) => endpoint.close(done));
    const child = spawn(
      java,
      [
        '-jar',
        'CMDRunner.jar',
        '--tool',
        'PerfMonAgent',
        '--tcp-port',
        String(port),
        '--udp-port',
        '0',
        '--no-exec',
        '--auto-shutdown',
      ],
      { cwd: agentDir, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    const finished = once(child, 'exit');
    let log = '';
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (b) => {
        log = (log + b).slice(-20000);
      });
    try {
      await until(() => {
        assert.equal(child.exitCode, null, log);
        return log.includes('Binding TCP to ' + port);
      }, 15000);
      const path = join(dir, 'out', 'SAlogs_127.0.0.1_' + port + '.csv');
      const completion = cliRun(dir, port, ['memory:total'], interrupt ? '15s' : '2.5s').then(
        (result) => ({ ...result, code: 0 }),
        (error) => error,
      );
      if (interrupt) {
        await until(async () => {
          try {
            return (await readFile(path, 'utf8')).trim().split('\n').length >= 2;
          } catch (e) {
            if (e.code === 'ENOENT') return false;
            throw e;
          }
        }, 15000);
        child.kill('SIGKILL');
      }
      const result = await completion;
      assert.equal(result.code, interrupt ? 1 : 0, result.stdout + result.stderr);
      await finished;
      if (interrupt) {
        assert.match(result.stdout + result.stderr, /ServerAgent disconnected/);
        assert.equal(child.signalCode, 'SIGKILL');
      } else {
        assert.equal(child.exitCode, 255, log); // The upstream worker returns -1 after an orderly auto-shutdown.
        assert.match(log, /Auto-shutdown triggered/i);
      }
      const csv = (await readFile(join(dir, 'out', 'SAlogs_127.0.0.1_' + port + '.csv'), 'utf8')).trim().split('\n');
      assert.equal(csv[0], 'ts,memory:total');
      const rows = csv.slice(1).map((l) => l.split(',').map(Number));
      const meminfo = await readFile('/proc/meminfo', 'utf8'),
        bytes = Number(/^MemTotal:\s+(\d+) kB$/m.exec(meminfo)[1]) * 1024;
      assert.ok(rows.length >= 1);
      assert.ok(
        rows.every(([ts, value]) => Number.isInteger(ts) && value === bytes),
        JSON.stringify({ rows, bytes, log }),
      );
      assert.match(log, /received the 'test' command/);
      assert.match(log, /Starting measures: memory:total/);
      t.diagnostic(
        'server-agent-receipt ' +
          JSON.stringify({
            peer: '2.2.3',
            configured_source: 'observed',
            metric: 'memory:total',
            rows: rows.length,
            agent_value: rows[0][1],
            proc_meminfo_bytes: bytes,
            cli_exit: result.code,
            interrupted: interrupt,
            agent_signal: child.signalCode,
            agent_exit: child.exitCode,
          }),
      );
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await finished;
    }
  });
}

async function session(t, port, criterion) {
  const { runSession } = await import('../dist/session.js');
  const { compilePlan } = await import('../dist/plan.js');
  const dir = await fixture(t);
  await writeFile(
    join(dir, 'input.jtl'),
    'timeStamp,elapsed,label,responseCode,responseMessage,success\n1000,25,checkout,200,OK,true\n',
  );
  const config = {
    execution: [{ executor: 'external-results-loader', 'data-file': join(dir, 'input.jtl') }],
    services: [
      {
        module: 'monitoring',
        'server-agent': [{ address: '127.0.0.1:' + port, label: 'db', interval: '1s', metrics: ['lag'] }],
        criteria: [{ source: 'db', metric: 'lag', above: 10, ...criterion }],
      },
    ],
  };
  return runSession(compilePlan(config), config, { projectDir: dir });
}

test('end checks wait for a ServerAgent reading taken after the work', async (t) => {
  // The first frame follows the subscription; the lag it reports afterwards is high.
  const p = await peer(t, (socket, line) => {
    if (line === 'test') socket.write('Yep\n');
    else if (line.startsWith('metrics:')) {
      socket.write('0\n');
      const timer = setTimeout(() => socket.write('5000\n'), 700);
      socket.once('close', () => clearTimeout(timer));
    }
  });
  for (const criterion of [{}, { when: 'end' }, { 'max-gap': '2s' }]) {
    await assert.rejects(session(t, p.port, criterion), /observed 5000/);
  }
});

test('a ServerAgent that sends no reading after the work leaves required checks unavailable', async (t) => {
  const p = await peer(t, (socket, line) => {
    if (line === 'test') socket.write('Yep\n');
    else if (line.startsWith('metrics:')) socket.write('0\n');
  });
  for (const criterion of [{}, { when: 'end' }]) {
    await assert.rejects(session(t, p.port, criterion), /evidence unavailable \(collection gap: timeout\)/);
  }
  await session(t, p.port, { required: false });
});
