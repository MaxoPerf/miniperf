// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, writeFile, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { jmeterHandlerNames, jmeterRequestTree } from '../dist/executors/jmeter-dsl.js';
import { MqttCheckResults } from '../dist/executors/load/jmeter-mqtt.js';
import { createReplayReader } from '../dist/executors/replay.js';
import { JmeterXmlReader } from '../dist/executors/load/jmeter-xml.js';

const run = promisify(execFile),
  cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
test('MQTT generates the four native sampler types with fixed wire settings and whole-second receive windows', () => {
  const make = (requests) => jmeterRequestTree({ protocol: 'mqtt', requests });
  const xml = make([
    { cmd: 'connect' },
    { cmd: 'publish', topic: 'a&b', message: '<m>' },
    { cmd: 'subscribe', topic: 'a&b', time: '1500ms', 'min-count': 4 },
    { cmd: 'disconnect' },
  ]);
  for (const name of ['ConnectSampler', 'PubSampler', 'SubSampler', 'DisConnectSampler'])
    assert.ok(xml.includes('<net.xmeter.samplers.' + name + ' '));
  for (const [name, value] of [
    ['mqtt.port', '1883'],
    ['mqtt.version', '3.1'],
    ['mqtt.qos_level', '0'],
    ['mqtt.topic_name', 'a&amp;b'],
    ['mqtt.message_to_sent', '&lt;m&gt;'],
    ['mqtt.sample_condition_value', '1000'],
    ['mqtt.server', '127.0.0.1'],
  ])
    assert.ok(xml.includes('name="' + name + '">' + value + '<'));
  assert.ok(xml.includes('JSR223PostProcessor'));
  assert.match(
    make([{ cmd: 'subscribe', topic: 't', time: '999ms', 'min-count': 0 }]),
    /mqtt.sample_condition_value">0</,
  );
  assert.doesNotMatch(make([{ cmd: 'subscribe', topic: 't' }]), /JSR223PostProcessor/);
  const scoped = { protocol: 'mqtt', requests: [{ cmd: 'connect' }] };
  assert.throws(
    () => jmeterRequestTree(scoped, {}, { protocolHandlers: [] }),
    /requires protocol-handlers.mqtt/,
  );
  assert.throws(() => jmeterHandlerNames({ mqtt: 'unknown' }), /supported native handler/);
  const checks = new MqttCheckResults();
  const msg = 'Number of received messages is too low: 0';
  assert.equal(checks.failed('subscribe', '200', msg), false);
  jmeterRequestTree(
    { protocol: 'mqtt', requests: [{ cmd: 'subscribe', topic: 't', 'min-count': 2 }] },
    {},
    { mqttMinimumChecks: checks },
  );
  assert.equal(checks.failed('subscribe', '200', msg), true);
  assert.equal(checks.failed('subscribe', '200', 'Number of received messages is too low: 2'), false);
  assert.equal(checks.failed('subscribe', '500', msg), false);
  assert.equal(checks.failed('publish', '200', msg), false);
  assert.throws(() => make([{ cmd: 'other' }]), /Unsupported MQTT/);
  assert.throws(() => make([{ cmd: 'publish' }]), /topic is required/);
  assert.throws(() => make([{ cmd: 'subscribe', topic: 't', 'min-count': '1 + 1' }]), /min-count/);
});

const broker = process.env.MINIPERF_TEST_MOSQUITTO;
test(
  'native JMeter MQTT round trip and count gate on a loopback Mosquitto broker',
  {
    skip: !broker || !process.env.MINIPERF_JMETER_PATH,
    timeout: 150000,
  },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'jmeter-mqtt-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    // The generator pins port 1883. A distinct loopback address isolates concurrent qualification processes.
    const addr = '127.74.' + ((process.pid >> 8) & 255) + '.' + (1 + (process.pid % 254));
    const conf = join(dir, 'mosquitto.conf');
    await writeFile(conf, 'listener 1883 ' + addr + '\nallow_anonymous true\n');
    const server = spawn(broker, ['-c', conf, '-v'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    for (const s of [server.stdout, server.stderr])
      s.on('data', (d) => {
        log += d;
      });
    let launchError;
    server.once('error', (e) => {
      launchError = e;
    });
    t.after(async () => {
      if (server.pid && server.exitCode === null && !server.signalCode) {
        const close = once(server, 'close');
        server.kill();
        await close;
      }
    });
    async function until(text) {
      for (let i = 0; i < 200; i++) {
        if (log.includes(text)) return;
        if (launchError) throw launchError;
        if (server.exitCode !== null) break;
        await sleep(50);
      }
      throw Error('Broker did not reach ' + text + '\n' + log);
    }
    await until(' running');
    const topic = 'qualification/input';
    await run(process.env.MINIPERF_TEST_MOSQUITTO_PUB ?? 'mosquitto_pub', [
      '-h',
      addr,
      '-t',
      topic,
      '-r',
      '-m',
      'inbound',
    ]);
    const receipts = [];
    for (const capture of [true, false]) {
      const observer = 'independent-' + capture;
      const published = run(process.env.MINIPERF_TEST_MOSQUITTO_SUB ?? 'mosquitto_sub', [
        '-h',
        addr,
        '-i',
        observer,
        '-t',
        'qualification/output',
        '-C',
        '1',
        '-W',
        '50',
      ]);
      published.catch(() => {});
      await until('Sending SUBACK to ' + observer);
      const out = join(dir, 'run-' + capture),
        config = join(dir, 'run.json');
      await writeFile(
        config,
        JSON.stringify({
          modules: {
            [capture ? 'jmeter' : 'messenger']: {
              ...(!capture && {
                class: 'vendor.modules.jmeter.JMeterExecutor',
                'protocol-handlers': { mqtt: 'vendor.jmx.mqtt.MQTTProtocolHandler' },
              }),
              path: process.env.MINIPERF_JMETER_PATH,
              ...(process.env.MINIPERF_TEST_JMETER_PROTOCOL_CACHE && {
                'cache-dir': process.env.MINIPERF_TEST_JMETER_PROTOCOL_CACHE,
                'downloads-disabled': true,
              }),
            },
          },
          settings: { 'artifacts-dir': out, captureErrorBodies: capture, 'check-interval': '50ms' },
          execution: [{ executor: capture ? 'jmeter' : 'messenger', scenario: 'messaging' }],
          scenarios: {
            messaging: {
              protocol: 'mqtt',
              requests: [
                { cmd: 'connect', addr },
                { cmd: 'publish', topic: 'qualification/output', message: 'from-publisher' },
                { cmd: 'subscribe', label: 'receive', topic, time: '1.9s', 'min-count': 1 },
                { cmd: 'subscribe', label: 'empty', topic: 'qualification/empty', time: 1, 'min-count': 1 },
                { cmd: 'disconnect' },
              ],
            },
          },
          reporting: [{ module: 'passfail', criteria: ['fail>0, continue as failed'] }],
        }),
      );
      await assert.rejects(
        run(process.execPath, [cli, '--no-system-configs', '-n', config], { cwd: dir }),
        (e) => e.code === 3,
      );
      const payload = (await published).stdout.trimEnd();
      assert.match(payload, /^\d+ts_sep_flagfrom-publisher$/);
      const paths = await readdir(out, { recursive: true });
      const read = (path) => readFile(join(out, path), 'utf8');
      const kpis = (await read(paths.find((f) => f.startsWith('maxoperf-kpis.'))))
        .trim()
        .split('\n')
        .map(JSON.parse);
      const nativePath = paths.find((f) => f.endsWith('samples.jtl'));
      const native = await read(nativePath);
      const replayed = [];
      const replay = createReplayReader({
        'data-file': join(out, nativePath),
        scenarioId: 'raw',
        captureErrorBodies: true,
      });
      await replay.poll({ signal: new AbortController().signal, emit: async (e) => replayed.push(e) }, true);
      const rawFailure = replayed.find((e) => e.label === 'empty' && e.kind === 'observation' && e.outcome !== 'passed');
      assert.equal(rawFailure?.failureObserved, true);
      assert.equal(replayed.filter((e) => e.kind === 'failed-exchange').length, 0);
      const samples = capture ? new JmeterXmlReader().write(native, true) : undefined;
      if (samples) {
        assert.deepEqual(
          samples.map((s) => s.label),
          ['connect', 'publish', 'receive', 'empty', 'disconnect'],
        );
        assert.deepEqual(
          samples.map((s) => s.success),
          [true, true, true, false, true],
        );
        assert.equal(samples[2].message, 'Received 1 of message.');
        assert.equal(samples[3].message, 'Number of received messages is too low: 0');
        assert.ok(samples.every((s) => !s.httpSample));
        for (const s of samples) {
          const row = kpis.find((r) => r.label === s.label && r.outcome === 'all');
          assert.equal(row.count, 1);
          assert.equal(row.sum_rt_ms, s.elapsedMs);
          assert.equal(row.timestamp, Math.floor(s.timestampMs / 1000));
        }
      } else assert.match(native, /Number of received messages is too low: 0/);
      const inspect = JSON.parse(
        (await run(process.execPath, [cli, 'inspect', out, '--show-evidence'])).stdout,
      );
      assert.equal(inspect.summary.count, 5);
      assert.equal(inspect.summary.outcomes.passed, 4);
      assert.equal(inspect.summary.knownFailures, 1);
      assert.equal(inspect.summary.outcomes.failed_assertion, 1);
      assert.equal(inspect.summary.outcomes.failed_error_code, 0);
      assert.deepEqual(inspect.evidence, []);
      assert.match(log, /Sending PUBLISH to conn_.*qualification\/input/);
      receipts.push({
        capture,
        exit: 3,
        outbound: payload,
        transactions: inspect.summary.count,
        outcomes: inspect.summary.outcomes,
        knownFailures: inspect.summary.knownFailures,
        evidence: inspect.evidence,
        native: samples?.map((s) => ({
          label: s.label,
          elapsedMs: s.elapsedMs,
          code: s.code,
          success: s.success,
          ...(s.label === 'receive' || s.label === 'empty' ? { message: s.message } : {}),
        })),
      });
    }
    if (process.env.MINIPERF_MQTT_RECEIPT)
      await writeFile(process.env.MINIPERF_MQTT_RECEIPT, JSON.stringify(receipts, null, 2) + '\n');
  },
);
