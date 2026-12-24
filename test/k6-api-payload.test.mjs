// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { k6ApiExport } from '../dist/executors/load/k6-api-export.js';
import { compileNativeApi } from '../dist/journey/api-native-export.js';
import { compilePortableK6 } from '../dist/journey/api-portable-k6.js';
import { startApiRuntimeBridge } from '../dist/journey/api-runtime-bridge.js';

const binary = process.env.MINIPERF_NATIVE_K6_BINARY ?? process.env.MINIPERF_K6_PATH;
const native = { timeout: 30000, skip: !binary && 'Requires native k6' };
const payload = JSON.stringify({ title: 'Rêve 🦉', note: 'body-marker ` " & + \\ end' });
const update = 'body-marker 雪 🦉\nsecond line';
const ticket = 'rotating +&= value';
const emitters = {
  standalone: source => compileNativeApi(source, 'k6'),
  portable: compilePortableK6,
};

function project(origin, correlate, live = false) {
  const request = (id, method, details = {}) => ({id, request:{
    method, url:origin + '/' + id, status:200, ...details,
  }});
  const steps = [
    request('browse', 'GET'),
    request('issue', 'POST', {
      headers: { 'X-Catalog':'header-marker', 'Content-Type':'application/json' },
      body:payload,
      ...(correlate && {extract:{ticket:'$.order.id'}}),
    }),
    ...(live ? [{id:'check',ai:{mode:'runtime',instruction:'Was the order accepted?'}}] : []),
    request('update', 'PUT', {
      headers:{'Content-Type':'text/plain; charset=utf-8'}, body:update,
      ...(correlate && {query:{order:'${ticket}'}}),
    }),
    request('remove', 'DELETE', {headers:{'x-catalog':null}, body:payload}),
    request('empty', 'POST', {body:''}),
    request('json', 'PUT', {json:{title:'雪', quantity:2}}),
  ];
  return JSON.stringify({
    version:1, headers:{'X-Catalog':'project-default',Accept:'application/json'}, execution:[{executor:'http',scenario:'books'}],
    scenarios:{books:{headers:{'X-Catalog':'default-marker'}, steps}},
  });
}

test('payloads stay optional and the request schema excludes credentials before either k6 export', () => {
  const input = JSON.parse(project('https://example.invalid', false));
  for (const compile of Object.values(emitters)) {
    const plain = structuredClone(input);
    delete plain.headers;
    delete plain.scenarios.books.headers;
    plain.scenarios.books.steps.length = 1;
    const script = compile(JSON.stringify(plain)).files['main.js'];
    assert.doesNotMatch(script, /step\.(?:headers|body)\b/);
    const invalid = structuredClone(input);
    invalid.scenarios.books.steps[1].request.headers.Authorization = 'Bearer hidden-value';
    assert.throws(() => compile(JSON.stringify(invalid)), error => !error.message.includes('hidden-value'));
  }
  const plan = {scenario:'books',users:1,iterations:1,steps:[
    {id:'upload',method:'POST',url:'https://example.invalid/',status:200,assertions:[]},
  ]};
  for (const invalid of [
    {headers:{Cookie:'hidden-value'}},
    {headers:{'X-Catalog':'a\r\nX-Private: hidden-value'}},
    {body:'{"password":"hidden-value"}'},
    {body:'雪'.repeat(10923)},
  ]) {
    const step = {...plan.steps[0], ...invalid};
    assert.throws(() => k6ApiExport({...plan,steps:[step]}, 1000), error => !error.message.includes('hidden-value'));
  }
});

async function exercise(t, compile, correlate, live, debug = false) {
  const cwd = await mkdtemp(join(tmpdir(), 'k6-payload-'));
  t.after(() => rm(cwd, {force:true, recursive:true}));
  const calls = [], evidence = [];
  const server = createServer(async (req,res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push({method:req.method, url:req.url, headers:req.headers, body:Buffer.concat(chunks)});
    res.writeHead(200, {'Content-Type':'application/json'});
    res.end(req.url === '/issue' && correlate ? JSON.stringify({order:{id:ticket}}) : '{"accepted":true}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const {files,steps} = compile(project(origin, correlate, live));
  const bridge = live ? await startApiRuntimeBridge({
    steps, maxCalls:1, maxCallsPerUser:1, parallelism:1, allowRuntime:true, signal:t.signal,
    provider:{async decideApi(_, observation) {
      evidence.push(observation);
      return {schemaVersion:2,kind:'assertion',observationId:observation.observationId,outcome:'pass'};
    }},
  }) : undefined;
  if (bridge) t.after(() => bridge.close());
  for (const [file, text] of Object.entries(files)) await writeFile(join(cwd,file), text);
  assert.deepEqual(calls, []);
  const run = await promisify(execFile)(binary, [
    'run','--quiet','--no-summary','--address','','--no-usage-report','--out','json=points.json',
    ...(debug ? ['--http-debug=full'] : []),'main.js',
  ], {cwd, signal:t.signal, env:{HOME:cwd,PATH:process.env.PATH,...bridge?.environment}})
    .then(output => ({...output,code:0}), error => error);
  const logs = run.stdout + run.stderr + await readFile(join(cwd,'points.json'),'utf8');
  assert.doesNotMatch(logs + JSON.stringify(evidence), /header-marker|body-marker|default-marker/);
  assert.equal(run.code, debug ? 108 : 0, run.stderr);
  if (debug) return assert.deepEqual(calls, []);
  assert.deepEqual(calls.map(c => c.method), ['GET','POST','PUT','DELETE','POST','PUT']);
  assert.deepEqual(calls.slice(0,5).map(c => c.body), ['',payload,update,payload,''].map(value => Buffer.from(value,'utf8')));
  assert.deepEqual(calls[5].body, Buffer.from('{"title":"雪","quantity":2}'));
  for (const call of calls) if (call.body.length) assert.equal(Number(call.headers['content-length']), call.body.length);
  assert.deepEqual(calls.map(c => c.headers['x-catalog']), [
    'default-marker','header-marker','default-marker',undefined,'default-marker','default-marker',
  ]);
  assert.ok(calls.every(c => c.headers.accept === 'application/json' && c.headers.authorization === undefined));
  assert.equal(calls[0].headers['content-type'], undefined);
  assert.equal(calls[1].headers['content-type'], 'application/json');
  assert.equal(calls[2].headers['content-type'], 'text/plain; charset=utf-8');
  assert.match(calls[4].headers['content-type'], /^text\/plain/i);
  assert.match(calls[5].headers['content-type'], /^application\/json/i);
  assert.equal(new URL(calls[2].url,origin).searchParams.get('order'), correlate ? ticket : null);
  assert.equal(evidence.length, live ? 1 : 0);
  if (live) assert.equal(evidence[0].response.status, 200);
}

for (const [name, compile] of Object.entries(emitters)) {
  for (const correlate of [false,true]) test(name + ' k6 delivers UTF-8 bytes and scoped headers' +
    (correlate ? ' with correlation' : ''), native, t => exercise(t, compile, correlate, false));
}
test('k6 runtime receives response evidence without the authored request payload', native,
  t => exercise(t, emitters.standalone, true, true));
test('standalone k6 blocks payload debugging before traffic', native,
  t => exercise(t, emitters.standalone, false, false, true));
