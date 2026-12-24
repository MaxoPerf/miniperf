// tier: e2e
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse, stringify } from 'yaml';
import { AssistantService } from '../dist/assistant/service.js';
import { discoverApiCorrelation } from '../dist/journey/api-correlation.js';
import { compileNativeApi } from '../dist/journey/api-native-export.js';

// Public strings that pass ordinary credential detectors. A server may reflect
// these strings as values, as JSON keys, or as parameter names on a later visit.
const markers = [
  'CedarProjectQvB',
  'CobaltScopeXtV',
  'VioletPerRequestQZ',
  'SaffronNestedValueXY',
  'OakPlainBodyXV',
  'OliveRemovalQB',
];
const [project, scenario, header, label, update, remove] = markers;
const base = 'https://example.org';
const instruction = 'Was the order removed?';
function source(origin = base) {
  return {
    version: 1,
    headers: { 'X-Plan': project },
    execution: [{ executor: 'http', scenario: 'shop' }],
    scenarios: {
      shop: {
        headers: { 'X-Shop': scenario },
        steps: [
          {
            id: 'create',
            request: {
              method: 'POST',
              url: origin + '/create',
              status: 201,
              headers: { 'X-Item': header },
              json: { items: [{ label }] },
            },
          },
          { id: 'replace', request: { method: 'PUT', url: origin + '/replace', status: 200, body: update } },
          { id: 'remove', request: { method: 'DELETE', url: origin + '/remove', status: 200, body: remove } },
          { id: 'verify', ai: { mode: 'runtime', action: 'assert', instruction } },
        ],
      },
    },
  };
}
function undisclosed(value) {
  const serialized = JSON.stringify(value);
  for (const marker of markers)
    assert.ok(!serialized.includes(marker), 'unexpected request literal in metadata or model input');
}
async function workspace(t, yaml) {
  const cwd = await mkdtemp(join(tmpdir(), 'native-disclosure-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await writeFile(join(cwd, 'api.yaml'), yaml);
  const cli = async (...args) => {
    try {
      const { stdout, stderr } = await promisify(execFile)(
        process.execPath,
        [resolve('dist/cli.js'), ...args],
        { cwd, timeout: 30000, env: { ...process.env, TMPDIR: cwd } },
      );
      undisclosed([stdout, stderr]);
      return stdout;
    } catch (error) {
      undisclosed([error.stdout, error.stderr, error.message]);
      throw error;
    }
  };
  return { cwd, cli };
}
async function listen(t, handler) {
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const part of req) raw += part;
    res.setHeader('content-type', 'application/json');
    handler(req, res, raw);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return 'http://127.0.0.1:' + server.address().port;
}
const answer = (content) =>
  JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) }, finish_reason: 'stop' }] });

test('native SDK and agent previews disclose only counts and file names while exports retain the reviewed plan', async (t) => {
  const yaml = stringify(source());
  const { cwd } = await workspace(t, yaml);
  const assistant = await AssistantService.create(cwd);
  for (const executor of ['k6', 'jmeter', 'gatling', 'locust']) {
    const { summary, steps, plan } = compileNativeApi(yaml, executor);
    for (const marker of markers) assert.ok(JSON.stringify(plan).includes(marker));
    const preview = await assistant.previewCompilation('api.yaml', false, undefined, executor);
    undisclosed([summary, steps, preview]);
    assert.deepEqual(preview, {
      preview: true,
      executor,
      users: 1,
      iterations: 1,
      requests: 3,
      runtimeCalls: 1,
      files: summary.files,
    });
  }
});

test('CLI compile sends the explicit intent alone to the provider and omits payloads from logs even on rejection', async (t) => {
  const config = source();
  const request = { url: base + '/items', method: 'GET', status: 200, followRedirects: false };
  const intent = 'GET ' + request.url + ' and expect 200';
  config.scenarios.shop.steps.push({ id: 'inventory', ai: { action: 'request', instruction: intent } });
  const prompts = [];
  const endpoint = await listen(t, (req, res, raw) => {
    prompts.push(raw);
    res.end(answer({ steps: [{ request }] }));
  });
  const { cwd, cli } = await workspace(t, stringify(config));
  const compile = (output) =>
    cli(
      'compile',
      'api.yaml',
      '--executor',
      'k6',
      '--output',
      output,
      '--compile-provider',
      'local',
      '--compile-model',
      'fixture',
      '--compile-endpoint',
      endpoint + '/v1',
      '--json',
    );
  assert.equal(JSON.parse(await compile('generated')).requests, 4);
  assert.equal(prompts.length, 1);
  assert.ok(prompts[0].includes(intent));
  assert.ok(!prompts[0].includes(instruction));
  undisclosed(prompts);
  const reviewed = parse(await readFile(join(cwd, 'generated/reviewed.yaml'), 'utf8'));
  assert.deepEqual(reviewed.scenarios.shop.steps.at(-1), { id: 'inventory', request });
  for (const marker of markers) assert.ok(JSON.stringify(reviewed).includes(marker));
  await cli('plan', 'generated/reviewed.yaml', '--executor', 'k6');
  config.headers.Authorization = project;
  await writeFile(join(cwd, 'api.yaml'), stringify(config));
  await assert.rejects(compile('invalid'), { code: 1 });
  config.scenarios.shop.steps.pop();
  await writeFile(join(cwd, 'api.yaml'), stringify(config));
  await assert.rejects(cli('plan', 'api.yaml', '--executor', 'k6'), { code: 1 });
  assert.equal(prompts.length, 1);
});

test('correlation and MCP exclude reflected header and payload aliases without dropping an unrelated match', async (t) => {
  const yaml = stringify(source());
  const visits = [1, 2].map((n) => {
    const params = new URLSearchParams({ item: 'order' + n });
    const body = { order: { id: 'order' + n } };
    for (const [i, marker] of markers.entries()) {
      const value = 'rotating' + i + 'visit' + n;
      const alias = 'prefix' + marker + 'Suffix';
      body[i % 2 ? 'field' + i : alias] = value;
      params.set(i % 2 ? alias : 'key' + i, value);
    }
    return [
      { id: 'create', url: base + '/create', status: 201, body: JSON.stringify(body) },
      { id: 'replace', url: base + '/replace?' + params, status: 200, body: '{}' },
      { id: 'remove', url: base + '/remove', status: 200, body: '{}' },
    ];
  });
  const { cwd } = await workspace(t, yaml);
  await writeFile(join(cwd, 'visits.json'), JSON.stringify(visits));
  const assistant = await AssistantService.create(cwd);
  const result = discoverApiCorrelation(yaml, visits);
  const preview = await assistant.previewCompilation('api.yaml', false, undefined, undefined, 'visits.json');
  undisclosed([result, preview]);
  assert.deepEqual(preview, { preview: true, ...result });
  assert.deepEqual(
    result.candidates.map((c) => [c.path, c.parameter]),
    [['$.order.id', 'item']],
  );
});

test(
  'k6 sends reviewed values to the app but excludes reflected values from runtime provider traffic and logs',
  { skip: !process.env.MINIPERF_K6_PATH, timeout: 40000 },
  async (t) => {
    const prompts = [],
      received = [];
    const origin = await listen(t, (req, res, raw) => {
      if (req.url === '/v1/chat/completions') {
        prompts.push(raw);
        const { evidence } = JSON.parse(JSON.parse(raw).messages[1].content);
        return res.end(
          answer({
            decision: {
              kind: 'assertion',
              schemaVersion: 2,
              observationId: evidence.observationId,
              outcome: 'pass',
            },
          }),
        );
      }
      if (req.url === '/create') {
        received.push(
          req.headers['x-plan'],
          req.headers['x-shop'],
          req.headers['x-item'],
          JSON.parse(raw).items[0].label,
        );
        return res.writeHead(201).end('{}');
      }
      received.push(raw);
      if (req.url === '/replace') return res.end('{}');
      const body = JSON.stringify({
        state: 'removed',
        info: received.map((value) => 'echo-' + value + '-here'),
      });
      res.end(body.replaceAll('V', '\\u0056'));
    });
    const { cli } = await workspace(t, stringify(source(origin)));
    const result = JSON.parse(
      await cli(
        'run',
        'api.yaml',
        '--executor',
        'k6',
        '--allow-generated',
        '--runtime-provider',
        'local',
        '--runtime-endpoint',
        origin + '/v1',
        '--runtime-model',
        'fixture',
        '--runtime-budget',
        '1',
        '--json',
      ),
    );
    assert.deepEqual(received, markers);
    assert.deepEqual(result.observed, { requests: 3, failed: 0 });
    assert.equal(prompts.length, 1);
    undisclosed(prompts);
    const { evidence } = JSON.parse(JSON.parse(prompts[0]).messages[1].content);
    assert.equal(JSON.parse(evidence.response.body).state, 'removed');
    assert.equal(evidence.redacted, true);
    undisclosed(JSON.parse(evidence.response.body));
  },
);
