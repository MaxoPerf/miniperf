// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { compilePortableK6 } from '../dist/journey/api-portable-k6.js';
import { bundleJourney, loadProject } from '../dist/journey/bundle.js';
import { K6Results } from '../dist/executors/load/k6-results.js';
import { k6NativeShortcuts } from '../dist/executors/load/k6-shortcuts.js';

const project = (base, scenario = 'Books') => `version: 1
execution:
  - { executor: http, scenario: ${JSON.stringify(scenario)}, concurrency: 3, iterations: 2 }
scenarios:
  ${JSON.stringify(scenario)}:
    steps:
      - id: issue
        request:
          method: POST
          url: '${base}/issue'
          status: 201
          extract: { ticket: $.order.id }
      - id: lookup
        request:
          url: '${base}/lookup?fixed=1'
          query: { order: '${'${ticket}'}' }
          status: 404
`;

async function save(t, files) {
  const cwd = await mkdtemp(join(tmpdir(), 'portable-k6-'));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  for (const [file, text] of Object.entries(files)) await writeFile(join(cwd, file), text);
  return cwd;
}

// feature: executors/k6
test('portable k6 exports only the wrapper and its standalone script, with a matching offline bundle', async t => {
  const scenario = 'Catalog: "🦉" #1';
  const input = project('https://example.invalid', scenario);
  const output = compilePortableK6(input);
  const { files, summary, steps } = output;
  assert.deepEqual(compilePortableK6(input), output);
  assert.deepEqual(summary, { executor: 'k6', scenario, users: 3, iterations: 2, requests: 12,
    runtimeCalls: 0, files: ['load.yaml', 'main.js'] });
  assert.deepEqual(steps, []);
  assert.deepEqual(Object.keys(files), summary.files);
  assert.doesNotMatch(files['main.js'], /from ['"]\.|MINIPERF_RUNTIME|runtimeThresholds/);
  assert.match(files['load.yaml'], /iterations per user on each worker/i);
  const wrapper = parse(files['load.yaml']);
  assert.deepEqual(wrapper, {
    execution: [{ executor: 'k6', scenario, concurrency: 3, iterations: 2, loadSource: 'yaml' }],
    scenarios: { [scenario]: { script: 'main.js' } },
  });
  const inspected = loadProject(Buffer.from(files['load.yaml']), 'load.yaml');
  assert.equal(inspected.plan.maxWorkers, 3);
  assert.equal(inspected.plan.executions[0].name, scenario);
  assert.equal(inspected.plan.executions[0].runtime, false);
  const cwd = await save(t, files);
  await writeFile(join(cwd, 'unrelated.txt'), 'not part of this test');
  const bundle = bundleJourney(join(cwd, 'load.yaml'));
  assert.deepEqual(Object.keys(bundle.files), summary.files);
  for (const name of summary.files) assert.equal(Buffer.from(bundle.files[name], 'base64').toString(), files[name]);
});

test('portable k6 refuses live checks, unsupported schedules and ambiguous names before export', () => {
  const source = project('https://example.invalid');
  assert.throws(() => compilePortableK6(source + '      - ai: { mode: runtime, instruction: Is this a book? }\n'),
    error => /runtime/i.test(error.message) && !error.message.includes('book?'));
  assert.throws(() => compilePortableK6(source.replace('iterations: 2', 'duration: 1m')));
  assert.throws(() => compilePortableK6(project('https://example.invalid', ' Books ')));
});

test('portable k6 rejects credential-shaped names and IDs without repeating private input', () => {
  const marker = 'ghp_' + 'q'.repeat(36);
  const base = 'https://example.invalid';
  for (const input of [
    project(base, 'Authorization: private-marker'), project(base, 'private-marker@example.invalid'),
    project(base, marker), project(base).replace('id: issue', 'id: ' + marker),
  ]) {
    assert.throws(() => compilePortableK6(input), e => !e.message.includes(marker) && !e.message.includes('private-marker'));
  }
});

const binary = process.env.MINIPERF_NATIVE_K6_BINARY;
test('portable k6 executes only on request, supports uneven shards and fails closed', {
  timeout: 30000, skip: !binary && 'Requires native k6',
}, async t => {
  let mode = 'ok';
  const seen = [], pending = new Set();
  const server = createServer((req, res) => {
    seen.push([req.method, req.url]);
    if (req.url === '/issue') {
      if (mode === 'redirect') return res.writeHead(302, { Location: '/never' }).end();
      const id = 'a&b=?+ 🦉 ' + seen.length;
      if (mode === 'indexed') {
        pending.add(id);
        return res.writeHead(201).end(JSON.stringify({ orders: [{ id }, { id: 'wrong index' }] }));
      }
      if (mode === 'indexed-object') return res.writeHead(201).end(JSON.stringify({ orders: { 0: { id } } }));
      if (mode === 'ok') pending.add(id);
      // Force one slow VU. A shared budget lets another VU consume its second iteration.
      if (seen.length === 1 && mode === 'ok')
        return setTimeout(() => res.writeHead(201).end(JSON.stringify({order:{id}})), 150);
      return res.writeHead(201).end(JSON.stringify({ order: { id: mode === 'ok' ? id : null } }));
    }
    const url = new URL(req.url, 'http://localhost');
    const valid = url.pathname === '/lookup' && url.searchParams.get('fixed') === '1' &&
      pending.delete(url.searchParams.get('order'));
    res.writeHead(valid ? 404 : 400).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const source = project('http://127.0.0.1:' + server.address().port);
  const { files } = compilePortableK6(source);
  const cwd = await save(t, files);
  const run = async (args, code, env = {}) => {
    const result = await promisify(execFile)(binary, ['run', '--quiet', '--no-summary', '--address', '',
      '--no-usage-report', '--system-tags', 'scenario,method,name,status,expected_response,vu', '--out', 'json=metrics.json', '--out', 'csv=metrics.csv', ...args, 'main.js'], { cwd, env: { HOME: cwd, PATH: process.env.PATH, ...env }, signal: t.signal })
      .then(out => ({ ...out, code: 0 }), err => err);
    assert.equal(result.code, code, result.stderr);
    if (code === 108) return;
    const points = (await readFile(join(cwd, 'metrics.json'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    const [header, ...csv] = (await readFile(join(cwd, 'metrics.csv'), 'utf8')).trim().split('\n').map(line => line.split(','));
    const expected = Number(env.MINIPERF_K6_SHARD_USERS ?? 3)*2;
    const counts=new Map();
    for(const {metric,type,data} of points){
      if(type==='Point'&&metric==='http_req_duration'&&data.tags.name==='issue'){
        const vu=data.tags.vu??data.metadata?.vu;
        assert.ok(vu, JSON.stringify(data));
        counts.set(vu,(counts.get(vu)??0)+1);
      }
    }
    assert.deepEqual([...counts.values()],Array(expected/2).fill(2));
    assert.equal(points.filter(p => p.type === 'Point' && p.metric === 'iterations').length, expected);
    assert.ok(!points.some(p => p.metric === 'miniperf_budget_accounted'));
    for (const format of ['json', 'csv']) {
      const reader = new K6Results(), rows = [];
      if (format === 'json') for (const p of points) reader.json(p, JSON.stringify(p).length);
      else for (const fields of csv) reader.csv(fields, header, fields.join(',').length);
      await reader.flush(async row => { rows.push(row); }, true);
      assert.equal(rows.filter(row => row.label === 'issue').length, expected);
      if (code === 99) {
        assert.equal(rows.length, expected);
        const badExtraction = mode === 'invalid' || mode === 'indexed-object';
        for (const row of rows) {
          assert.equal(row.outcome, badExtraction ? 'failed_assertion' : 'failed_error_code');
          assert.equal(row.responseCode, badExtraction ? '201' : '302');
          if (badExtraction) assert.match(row.error.message, /extraction/i);
        }
      } else assert.ok(rows.every(row => row.outcome === 'passed'));
    }
  };
  const flags = concurrency => k6NativeShortcuts(files['main.js'], {
    'load-source': 'yaml', concurrency, iterations: 2,
  });
  await run(['--vus', '1', '--iterations', '1'], 108);
  await run(flags(4), 108);
  await run(k6NativeShortcuts(files['main.js'],{'load-source':'yaml',concurrency:3,iterations:3}),108);
  await run(flags(1), 108);
  await run(flags(1), 108, { MINIPERF_K6_SHARD_USERS: '1' });
  await run(flags(1), 108, { K6_NO_THRESHOLDS: 'true' });
  assert.deepEqual(seen, []);
  const worker = (n, code) => run(flags(n), code, {
    MINIPERF_K6_SHARD_USERS: String(n), MAXOPERF_RUN_ID: 'run-1', MAXOPERF_RUNNER_ID: 'runner-1',
    MAXOPERF_SCENARIO_MANIFEST: join(cwd,'manifest.json'),
  });
  await worker(2, 0);
  assert.equal(seen.length, 8);
  await worker(1, 0);
  assert.equal(seen.length, 12);
  assert.equal(pending.size, 0);
  await run([], 0);
  assert.equal(seen.length, 24);
  for (mode of ['invalid', 'redirect']) {
    seen.length = 0;
    await worker(1, 99);
    assert.deepEqual(seen, [['POST', '/issue'], ['POST', '/issue']]);
  }

  const indexed = compilePortableK6(source.replace('$.order.id', "'$.orders[0].id'"));
  await writeFile(join(cwd, 'main.js'), indexed.files['main.js']);
  seen.length = 0;
  mode = 'indexed';
  await worker(1, 0);
  assert.deepEqual(seen.map(([method]) => method), ['POST', 'GET', 'POST', 'GET']);
  assert.equal(pending.size, 0);

  // JavaScript permits object[0], but an indexed JSON path requires an array.
  seen.length = 0;
  mode = 'indexed-object';
  await worker(1, 99);
  assert.deepEqual(seen, [['POST', '/issue'], ['POST', '/issue']]);

  // The plain path omits the plugin and checks status without reading a body.
  const plain = compilePortableK6(source.split('          extract:')[0]);
  assert.doesNotMatch(plain.files['main.js'], /createCorrelation/);
  await writeFile(join(cwd, 'main.js'), plain.files['main.js']);
  seen.length = 0;
  mode = 'ok';
  await worker(1, 0);
  assert.deepEqual(seen, [['POST', '/issue'], ['POST', '/issue']]);
  mode = 'redirect';
  await worker(1, 99);
});

test('extractions pair by iteration and step across windows, with bounded incomplete streams', async t => {
  const request = (key, time) => ({ type:'Point',metric:'http_req_duration',data:{
    value:4, time, metadata:{miniperf_portable_v1:key},
    tags:{name:'item',status:'200',expected_response:'true'},
  }});
  const result = (key,value) => ({type:'Point',metric:'miniperf_extract',data:{
    time:'2026-03-04T00:00:01.001Z',value,metadata:{miniperf_portable_v1:key},tags:{name:'item'},
  }});
  const a = request('extract:1:item','2026-03-04T00:00:00.997Z');
  const b = request('extract:2:item','2026-03-04T00:00:00.999Z');
  const reader = new K6Results(), rows = [];
  const emit = async row => { rows.push(row); };
  reader.json(a,100);
  reader.json(b,100);
  reader.json(result('extract:2:item',1),100);
  await reader.flush(emit,false,true);
  assert.deepEqual(rows,[]);
  reader.json(result('extract:1:item',0),100);
  await reader.flush(emit,true);
  assert.deepEqual(rows.map(row=>[row.timestampMs,row.outcome,row.elapsedMs]),[
    [Date.parse(a.data.time),'failed_assertion',4], [Date.parse(b.data.time),'passed',4],
  ]);
  assert.equal(reader.pendingRequests,false);
  assert.throws(()=>reader.json(result('extract:1:item',0),100), /extraction/i);
  const missing = new K6Results();
  missing.json(a,100);
  await assert.rejects(missing.flush(emit,true), /extraction/i);
  const now = performance.now();
  t.mock.method(performance, 'now', () => now + 5001);
  await assert.rejects(missing.flush(emit,false,true), /extraction/i);
  assert.equal(rows.length,2);
});

test('unmarked request and checks with the same names keep native k6 semantics', async () => {
  const reader = new K6Results(), rows = [];
  const time = '2026-03-04T00:00:00.997Z';
  for (const [metric,value] of [['http_req_duration',4],['checks',0],['miniperf_extract',0]]) {
    reader.json({type:'Point',metric,data:{time,value,tags:{
      name:'item',check:'MiniPerf correlation',status:'201',expected_response:'true',
    }}},100);
  }
  await reader.flush(async row => { rows.push(row); },true);
  assert.deepEqual(rows.map(row=>row.outcome),['passed']);
  assert.equal(reader.portableFailure,false);
});
