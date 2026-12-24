// tier: unit
// AI providers, browser session providers, report readers and MCP tool areas come from the built-in plugin.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile, mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {loadPlugins} from '../dist/plugins.js';
import {newLoadState, registerPlugin} from '../dist/plugin-register.js';
import {providerPart, sessionProviderNames} from '../dist/journey/builtin-providers.js';
import {hostPart} from '../dist/builtin-hosts.js';
import {agentCommands, createProvider} from '../dist/journey/provider.js';
import {cloudSessionProviders} from '../dist/journey/browser.js';
import {nativeReportFormats, readNativeReport, replayFormats} from '../dist/executors/import-snapshot.js';
import {createMcpServer} from '../dist/mcp.js';
import {mcpSurface} from './fixtures/mcp-surface.mjs';

for (const name of Object.keys(process.env)) if (name.startsWith('MAXOPERF_')) delete process.env[name];
const home = await mkdtemp(join(tmpdir(), 'miniperf-hosts-'));
process.env.HOME = process.env.XDG_CONFIG_HOME = home;
test.after(() => rm(home, {recursive: true, force: true}));

const areas = ['browser', 'cloud', 'compilation', 'debug', 'flows', 'operator', 'project', 'results'];
const apiProviders = ['anthropic', 'byo', 'local', 'openai'];
const sessions = ['appium', 'attach', 'browserbase', 'browserstack', 'download', 'installed', 'lambdatest', 'saucelabs'];
const builtin = async () => (await loadPlugins({projectDir: process.cwd(), packages: []})).registry;

test('providers, readers and MCP areas are entries of the built-in plugin, and nothing else', async () => {
  const registry = await builtin();
  const names = kind => [...registry.host.keys()].filter(key => key.startsWith(kind + '/')).map(key => key.slice(kind.length + '/miniperf:'.length)).sort();
  assert.deepEqual(names('inferenceProviders'), [...apiProviders, ...agentCommands.keys()].sort());
  assert.deepEqual([...agentCommands], [['codex', 'codex'], ['claude', 'claude'], ['agy', 'agy'], ['cursor', 'cursor-agent']]);
  assert.deepEqual(names('sessionProviders'), sessions);
  assert.deepEqual([...sessionProviderNames].sort(), sessions);
  const formats = replayFormats();
  assert.ok(nativeReportFormats.every(name => formats.explicit.includes(name)));
  assert.deepEqual(names('readers'), [...formats.detected, ...formats.explicit].sort());
  assert.deepEqual(names('mcpTools'), areas);
  // What lists external providers, readers and tools never meets a built-in one.
  for (const kind of ['inferenceProviders', 'readers', 'mcpTools']) assert.deepEqual([...registry[kind].keys()], [], kind);
});

test('a provider entry names a protocol or a command and holds no credential', () => {
  for (const name of [...apiProviders, ...agentCommands.keys()])
    assert.deepEqual(Object.keys(providerPart('inferenceProviders', name)).filter(key => !['wire', 'endpoint', 'local', 'command'].includes(key)), [], name);
  assert.equal(providerPart('inferenceProviders', 'openai').endpoint, 'https://api.openai.com/v1');
  assert.equal(providerPart('inferenceProviders', 'anthropic').endpoint, 'https://api.anthropic.com/v1/messages');
  assert.equal(providerPart('inferenceProviders', 'miniperf:openai'), undefined);
  for (const provider of ['nobody', 'miniperf:openai', '__proto__'])
    assert.throws(() => createProvider({provider, model: 'm', apiKey: 'k', signal: new AbortController().signal}), {code: 'unsupported_operation'}, provider);
});

test('session providers come from their entries', async () => {
  assert.deepEqual(cloudSessionProviders.map(provider => provider.id), ['browserstack', 'lambdatest', 'browserbase', 'saucelabs', 'appium']);
  for (const [name, id] of [['installed', 'installed'], ['download', 'downloaded']]) assert.equal((await hostPart('sessionProviders', name))().id, id);
  assert.equal((await hostPart('sessionProviders', 'attach'))('chromium', 'ws://127.0.0.1:1').id, 'attached');
  for (const provider of cloudSessionProviders) assert.equal(providerPart('sessionProviders', provider.id)().id, provider.id);
});

test('a reader entry reads as the direct call does', async () => {
  const data = Buffer.from('<testsuite name="s"><testcase name="a" time="1" timestamp="2026-01-01T00:00:00Z"/></testsuite>');
  const read = await hostPart('readers', 'junit-xml');
  const rows = events => [...events].map(({timestamp, label, outcome}) => ({timestamp, label, outcome}));
  assert.deepEqual(rows(read(data, 'scenario')), rows(readNativeReport('junit-xml', data, 'scenario')));
});

test('no other plugin can provide a host part', () => {
  const manifest = {id: 'acme', packageVersion: '1.0.0', sdkVersion: '^0.1.0', configSchema: {type: 'object'}, hooks: [], sampleKinds: [], controls: [], capabilities: []};
  for (const kind of ['sessionProviders', 'readers', 'mcpTools', 'inferenceProviders']) {
    const state = newLoadState();
    assert.throws(() => registerPlugin(state, {name: 'acme', version: '1.0.0', loaded: {manifest, contributions: {[kind]: {x: {load: () => ({})}}}}}), undefined, kind);
    assert.equal(state.registry.host.size, 0);
  }
});

test('the MCP server registers every tool through an area entry', async () => {
  const source = await readFile('src/mcp.ts', 'utf8');
  const server = source.slice(source.indexOf('export async function createMcpServer'));
  assert.doesNotMatch(server, /registerTool\(/);
  assert.doesNotMatch(source, /(await import\(|^import (?!type)[^;]* from )'\.\/assistant\/(browser-debug|cloud|free-allowance|operator)\.js'/m);
});

test('tools, schemas, annotations, resources and prompts match the base build for every combination of options', async () => {
  const expected = JSON.parse(await readFile(new URL('./fixtures/mcp-surface.json', import.meta.url), 'utf8'));
  const actual = await mcpSurface(createMcpServer);
  assert.equal(Object.keys(actual.servers).length, 600);
  assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected);
});
