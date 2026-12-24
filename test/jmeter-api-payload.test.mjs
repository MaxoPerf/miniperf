// tier: integration
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { jmeterApiExport } from '../dist/executors/load/jmeter-api-export.js';
import { jmeterApiLaunch } from '../dist/executors/load/jmeter-api-launch.js';
import { compileNativeApi } from '../dist/journey/api-native-export.js';
import { startApiRuntimeBridge } from '../dist/journey/api-runtime-bridge.js';

const plain = 'text/plain;charset=UTF-8';
const create = '{\n  "item": "book & <author> 🍵"\n}';
const edit = 'first\r\n\tsecond\rthird\n雪\u2028a\u2029b & = %2F + "quote" <raw>\n';
const remove = '  café 🦉  ';
const emit = change => jmeterApiExport({
  scenario: 'stock', users: 1, iterations: 1,
  steps: [{ id: 'item', method: 'POST', url: 'https://example.test/', status: 201, assertions: [], ...change }],
}, 5000)['main.jmx'];

test('JMeter preserves omitted payloads and XML-escapes literal headers and raw bodies', () => {
  assert.doesNotMatch(emit({}), /HeaderManager|postBodyRaw|contentEncoding|HTTPArgument/);
  const headers = { 'content-type': plain, 'x-title': 'books & <more>' };
  const xml = emit({ headers, body: edit });
  assert.match(xml, /HeaderManager/);
  assert.match(xml, /books &amp; &lt;more&gt;/);
  assert.match(xml, /<boolProp name="HTTPSampler.postBodyRaw">true/);
  assert.match(xml, /<stringProp name="HTTPSampler.contentEncoding">UTF-8/);
  assert.match(xml, /&lt;raw&gt;/);
  assert.match(emit({ body: '' }), /postBodyRaw/);
  assert.ok(emit({ body: 'hello' }).includes(plain));
  assert.doesNotMatch(emit({ headers }), /postBodyRaw/);
});

test('JMeter rejects expressions, invalid XML and private payloads before writing files', () => {
  for (const change of [
    { body: '${__P(private,1)}' }, { body: '\u0000' }, { body: '\ud800' },
    { method: 'GET', body: 'private' },
    { headers: { authorization: 'Bearer private' } },
    { headers: { 'x-value': '${__P(private,1)}' } },
    { headers: { 'x-value': 'private\r\nx-bad: yes' } },
  ]) assert.throws(() => emit(change), error => !error.message.includes('private,1') && !error.message.includes('Bearer private'));
});

test('JMeter sends exact UTF-8 bytes with header overrides, query correlation and response-only runtime evidence',
  { skip: !process.env.MINIPERF_JMETER_PATH, timeout: 75000 }, async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'jmeter-payload-'));
    t.after(() => rm(cwd, { force: true, recursive: true }));
    const calls = [], evidence = [];
    const server = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const url = new URL(req.url, 'http://localhost');
      calls.push({
        method: req.method, path: url.pathname, query: [...url.searchParams],
        marker: req.headersDistinct['x-title'], type: req.headersDistinct['content-type'],
        body: Buffer.concat(chunks),
      });
      res.setHeader('content-type', 'application/json');
      if (req.method === 'POST') res.writeHead(201).end('{"order":"A+B #1"}');
      else res.end('{"ok":true}');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.closeAllConnections(); server.close(); });
    const base = 'http://127.0.0.1:' + server.address().port;
    const project = JSON.stringify({
      version: 1, execution: [{ executor: 'http', scenario: 'stock' }],
      scenarios: { stock: { headers: { 'X-Title': 'books & <more>' }, steps: [
        { id: 'create', request: { url: base + '/new', method: 'POST', status: 201,
          headers: { 'Content-Type': 'application/json' }, body: create, extract: { item: '$.order' } } },
        { id: 'edit', request: { url: base + '/edit?fixed=y', method: 'PUT', status: 200,
          headers: { 'content-type': plain, 'x-title': 'edited' }, body: edit, query: { item: '${item}' } } },
        { id: 'verify', ai: { mode: 'runtime', instruction: 'Is the update accepted?' } },
        { id: 'remove', request: { url: base + '/remove', method: 'DELETE', status: 200,
          body: remove, query: { item: '${item}' } } },
        { id: 'book', request: { url: base + '/book', method: 'PUT', status: 200,
          json: { title: '星 <book>', stock: 3 } } },
        { id: 'read', request: { url: base + '/all', status: 200 } },
      ] } },
    });
    const { files, steps, summary } = compileNativeApi(project, 'jmeter');
    for (const [file, text] of Object.entries(files)) await writeFile(join(cwd, file), text);
    const bridge = await startApiRuntimeBridge({
      steps, maxCalls: 1, maxCallsPerUser: 1, parallelism: 1, signal: t.signal, allowRuntime: true,
      provider: { async decideApi(_, observation) {
        evidence.push(observation);
        return { schemaVersion: 2, kind: 'assertion', observationId: observation.observationId, outcome: 'pass' };
      } },
    });
    t.after(() => bridge.close());
    const counts = await jmeterApiLaunch({
      cwd, summary, signal: t.signal,
      async run(binary, args, options) {
        assert.equal(options.grant, true);
        const { stdout, stderr } = await promisify(execFile)(binary, args, {
          cwd, signal: t.signal, timeout: 60000,
          env: { PATH: process.env.PATH, JAVA_HOME: process.env.JAVA_HOME, HOME: cwd, TMPDIR: cwd,
            HEAP: '-Xms64m -Xmx256m', JAVA_TOOL_OPTIONS: '-XX:ActiveProcessorCount=2', ...bridge.environment },
        });
        const logs = stdout + stderr + await readFile(join(cwd, 'jmeter.log'), 'utf8') +
          await readFile(join(cwd, 'results.jtl'), 'utf8');
        assert.ok(!logs.includes(bridge.environment.MINIPERF_RUNTIME_TOKEN));
        assert.doesNotMatch(logs, /books & <more>|<author>|<raw>/);
        return 0;
      },
    });
    const marker = ['books & <more>'];
    assert.deepEqual(calls, [
      { method: 'POST', path: '/new', query: [], marker, type: ['application/json'], body: Buffer.from(create) },
      { method: 'PUT', path: '/edit', query: [['fixed', 'y'], ['item', 'A+B #1']], marker: ['edited'], type: [plain], body: Buffer.from(edit) },
      { method: 'DELETE', path: '/remove', query: [['item', 'A+B #1']], marker, type: [plain], body: Buffer.from(remove) },
      { method: 'PUT', path: '/book', query: [], marker, type: ['application/json'],
        body: Buffer.from('{"title":"星 <book>","stock":3}') },
      { method: 'GET', path: '/all', query: [], marker, type: undefined, body: Buffer.alloc(0) },
    ]);
    assert.deepEqual(counts, { requests: 5, failed: 0 });
    assert.deepEqual(evidence.map(e => e.response), [{ status: 200, body: '{"ok":true}' }]);
    assert.doesNotMatch(JSON.stringify(evidence), /edited|<raw>|<more>/);
  });
