// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import {
  inspectFrozenJourneyBundle, inspectJourneyBundle, packJourney, previewJourneyBundle,
  previewLoadWorkers, unpackJourney,
} from '@maxoperf/miniperf';
import { checked } from '../dist/journey/exchange.js';
import { rteScenario as vt420 } from './fixtures/jmeter-rte.mjs';
import { rteScenario as tn3270 } from './fixtures/tn3270.mjs';
import { rteScenario as tn5250 } from './fixtures/tn5250.mjs';

function project() {
  return {
    modules: { jmeter: { 'protocol-handlers': { rte: 'rte' } } },
    execution: [{ scenario: 'terminal', executor: 'jmeter', concurrency: 3, iterations: 2 }],
    scenarios: { terminal: vt420(12345) },
  };
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'rte-pack-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cli = async (...args) => {
    const { stdout } = await promisify(execFile)(process.execPath,
      [resolve('dist/cli.js'), 'project', ...args, '--json'], { cwd: root, timeout: 20000, signal: t.signal });
    return JSON.parse(stdout);
  };
  return { file: join(root, 'session.yaml'), archive: join(root, 'project.json'), copy: join(root, 'copy'), cli };
}

test('CLI packs all three RTE models and reports the same frozen JMeter partitions as the SDK', async t => {
  const { file, archive, copy, cli } = await fixture(t);
  const config = project();
  config.scenarios.green = tn3270(12346);
  config.scenarios.orders = tn5250(12347);
  config.execution.push({ scenario: 'green', concurrency: 4, iterations: 3 },
    { scenario: 'orders', executor: 'jmeter', concurrency: 5, iterations: 1 });
  const source = '# Reviewed terminal sessions\n' + stringify(config);
  await writeFile(file, source);
  const manifest = previewJourneyBundle(file);
  assert.deepEqual(manifest.assets.map(a => a.path), ['session.yaml']);
  assert.deepEqual(manifest.bindings, { secret: [], env: [] });
  assert.deepEqual(await cli('pack', file, '--output', archive, '--revision', manifest.revision), manifest);
  await rm(file);
  const sdk = await inspectFrozenJourneyBundle(archive, manifest.revision);
  const inspected = await cli('inspect', archive, '--revision', manifest.revision, '--frozen', '--workers', '2');
  assert.deepEqual(inspected, { ...sdk, workers: previewLoadWorkers(sdk.plan, 2) });
  assert.equal(sdk.plan.version, 2);
  assert.equal(sdk.plan.jmeterRte, true);
  assert.equal(sdk.plan.maxWorkers, 3);
  assert.deepEqual(sdk.plan.executions.map(e => e.executor), ['jmeter', 'jmeter', 'jmeter']);
  assert.deepEqual(inspected.workers.map(w => w.executions.map(e => e.totalIterations)), [[4, 6, 3], [2, 6, 2]]);
  assert.doesNotMatch(JSON.stringify(inspected), /127\.0\.0\.1|READY|ACCEPTED|ABSENT/);
  assert.deepEqual(await unpackJourney(archive, copy, manifest.revision), manifest);
  assert.equal(await readFile(join(copy, 'session.yaml'), 'utf8'), source);
});

test('SDK accepts camelCase TLS sessions with ENTER alone and rechecks the approved revision', async t => {
  const { file, archive } = await fixture(t);
  const config = project();
  config.modules.jmeter = { protocolHandlers: { rte: 'rte' } };
  config.scenarios.terminal = {
    protocol: 'rte', rteServer: 'terminal.example.org:992', rteProtocol: 'VT420',
    rteConfig: { ssl: 'TLS', terminalType: 'VT420-7', connectionTimeout: '4s' },
    requests: [
      { label: 'Open', rteAction: 'CONNECT', waitFor: { text: { regex: 'READY', timeout: '2s' } } },
      { label: 'Enter', rteAction: 'SEND_INPUT', attentionKey: 'ENTER' },
      { label: 'Close', rteAction: 'DISCONNECT' },
    ],
  };
  const source = stringify(config);
  await writeFile(file, source);
  const manifest = previewJourneyBundle(file);
  await writeFile(file, source.replace('TLS', 'NONE'));
  await assert.rejects(packJourney(file, archive, manifest.revision), /revision mismatch/i);
  assert.equal(existsSync(archive), false);
  await writeFile(file, source);
  assert.deepEqual(await packJourney(file, archive, manifest.revision), manifest);
  assert.equal((await inspectFrozenJourneyBundle(archive, manifest.revision)).plan.jmeterRte, true);
});

test('ordinary HTTP JMeter projects cannot request the terminal capability', async t => {
  const { file, archive } = await fixture(t);
  const config = project();
  config.scenarios.terminal = { requests: [{ url: 'https://example.org/', label: 'Home' }] };
  await writeFile(file, stringify(config));
  assert.throws(() => previewJourneyBundle(file));
  delete config.modules;
  await writeFile(file, stringify(config));
  const { revision } = previewJourneyBundle(file);
  await packJourney(file, archive, revision);
  assert.equal(Object.hasOwn((await inspectFrozenJourneyBundle(archive, revision)).plan, 'jmeterRte'), false);
});

test('RTE packing restricts handler registration, executor, dependencies and static connection details', async t => {
  const { file } = await fixture(t);
  const check = async config => {
    await writeFile(file, stringify(config));
    assert.throws(() => previewJourneyBundle(file), Error, JSON.stringify(config));
  };
  // A sibling scenario must not change the reviewed terminal via merge modifiers.
  for (const name of ['^terminal', '~terminal', '$terminal', '${name}']) {
    const config = project();
    config.execution.push({ scenario: name, executor: 'jmeter', concurrency: 1, iterations: 1 });
    config.scenarios[name] = { requests: [{ url: 'https://example.org/', label: 'Home' }] };
    await check(config);
  }
  const { modules, execution, scenarios } = project();
  for (const invalid of [
    undefined, {}, { ...modules, other: {} }, { jmeter: { ...modules.jmeter, path: 'jmeter' } },
    { jmeter: { protocolHandlers: { rte: 'vendor.jmx.rte.RTEProtocolHandler' } } },
    { jmeter: { protocolHandlers: { rte: 'rte', http: 'http' } } },
    { jmeter: { ...modules.jmeter, protocolHandlers: { rte: 'rte' } } },
  ]) await check({ ...project(), modules: invalid });
  for (const row of [
    { executor: 'locust' }, { executor: 'k6', loadSource: 'yaml' }, { executor: 'gatling' },
    { files: [] }, { env: { TEST_NAME: 'example' } },
  ]) await check({ ...project(), execution: [{ ...execution[0], ...row }] });
  for (const patch of [
    ...['host', 'host:0', 'host:65536', 'host:23:24', '127.1:23', 'bad..host:23', 'https://host:23', '${host}:23'].map(server => ({ 'rte-server': server })),
    { 'rte-protocol': '${protocol}' }, { 'rte-protocol': 'TN5250' }, { variables: { HOST: 'example.org' } },
    ...[{ ssl: undefined }, { ssl: 'SSLV3' }, { ssl: '${ssl}' }, { 'terminal-type': '${model}' },
      { 'connection-timeout': '${timeout}' }, { connectionTimeout: '4s' }, { other: true }].map(change =>
      ({ 'rte-config': { ...scenarios.terminal['rte-config'], ...change } })),
  ]) await check({ ...project(), scenarios: { terminal: { ...scenarios.terminal, ...patch } } });
});

test('RTE packing requires a linear session and literal waits without user input', async t => {
  const { file } = await fixture(t);
  const [open, enter, , close] = project().scenarios.terminal.requests;
  for (const requests of [
    [enter, close], [open, close], [open, enter], [open, open, enter, close], [open, close, enter], [open, enter, close, close],
    ...[{ 'attention-key': 'F1' }, { attentionKey: 'ENTER' }, { 'attention-key': '${key}' }, { label: '${label}' },
      { fields: [{ tabs: 0, text: 'data' }] }, { 'wait-for': { sync: '1s' } },
      ...['${pattern}', 'A.*B'].map(regex => ({ 'wait-for': { text: { regex, timeout: '2s' } } })),
      ...[undefined, '0ms', '301s', '${timeout}'].map(timeout => ({ 'wait-for': { text: { regex: 'READY', timeout } } })),
    ].map(patch => [open, { ...enter, ...patch }, close]),
  ]) {
    const config = project();
    config.scenarios.terminal.requests = requests;
    await writeFile(file, stringify(config));
    assert.throws(() => previewJourneyBundle(file), Error, JSON.stringify(requests));
  }
});

test('recomputing a manifest cannot authorize custom RTE handlers or injected input', async t => {
  const { archive, copy } = await fixture(t);
  for (const tamper of [
    config => { config.modules.jmeter['protocol-handlers'].rte = 'custom'; },
    config => { config.scenarios.terminal.requests[1].fields = [{ tabs: 0, text: 'injected' }]; },
  ]) {
    const config = project();
    tamper(config);
    const files = { 'session.yaml': Buffer.from(stringify(config)).toString('base64') };
    const { payload, summary } = checked({ version: 1, entry: 'session.yaml', files, bindings: { secret: [], env: [] } });
    await writeFile(archive, JSON.stringify({ ...payload, revision: summary.revision }));
    assert.deepEqual(await inspectJourneyBundle(archive), summary);
    await assert.rejects(inspectFrozenJourneyBundle(archive, summary.revision));
    await assert.rejects(unpackJourney(archive, copy, summary.revision));
    assert.equal(existsSync(copy), false);
  }
});
