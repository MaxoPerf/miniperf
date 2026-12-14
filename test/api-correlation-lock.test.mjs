import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { runJourney } from '../dist/journey/api.js';
import { apiNativePlan } from '../dist/journey/api-native-plan.js';
import { discoverApiCorrelation } from '../dist/journey/api-correlation.js';
import { approveApiCorrelation } from '../dist/journey/api-correlation-lock.js';

const origin = 'https://store.example.test';
const source = `# Orders in a single visit
version: 1
execution:
  - {executor: http, scenario: books, concurrency: 1, iterations: 2}
scenarios:
  books:
    steps:
      - request:
          url: ${origin}/order
          status: 201 # Retain this expectation
          method: POST
      - id: read
        request: {url: ${origin}/read, status: 200}
`;

function recordings(base = origin) {
  return ['r-111', 'r-222'].map((id) => [
    {
      id: 'step-1',
      url: base + '/order',
      status: 201,
      body: JSON.stringify({ order: { id }, note: 'recording-only' }),
    },
    { id: 'read', url: base + '/read?orderId=' + id, status: 200, body: '{}' },
  ]);
}
const requests = (yaml) => parse(yaml).scenarios.books.steps.map((step) => step.request);

test('approval binds the reviewed digest and emits executable rules without recorded values', async (t) => {
  const hits = [];
  const server = createServer((req, res) => {
    hits.push([req.method, req.url]);
    if (req.url === '/order')
      return res
        .writeHead(201, { 'content-type': 'application/json' })
        .end(JSON.stringify({ order: { id: 'live-' + hits.length } }));
    res.writeHead(200).end('{}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const yaml = source.replaceAll(origin, base);
  const runs = recordings(base);
  const { digest, candidates } = discoverApiCorrelation(yaml, runs);
  assert.equal(candidates.length, 1);
  const ids = [candidates[0].id];
  const lock = approveApiCorrelation(yaml, runs, digest, ids);
  assert.deepEqual(lock, { version: 1, digest, ids, yaml: lock.yaml });
  assert.deepEqual(lock, approveApiCorrelation(yaml, runs, digest, ids));
  assert.doesNotMatch(JSON.stringify(lock), /r-111|r-222|recording-only/);
  assert.match(lock.yaml, /# Orders in a single visit/);
  assert.match(lock.yaml, /# Retain this expectation/);
  const [producer, consumer] = requests(lock.yaml);
  assert.deepEqual(producer.extract, { order: '$.order.id' });
  assert.deepEqual(consumer.query, { orderId: '${order}' });
  assert.equal(apiNativePlan(lock.yaml).steps[1].query.orderId, 'order');
  assert.deepEqual(hits, []);
  const root = await mkdtemp(join(tmpdir(), 'correlation-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'approved.yaml');
  await writeFile(file, lock.yaml);
  const result = await runJourney(file, { directory: join(root, 'out'), signal: t.signal });
  assert.equal(result.failed, 0);
  assert.deepEqual(hits, [
    ['POST', '/order'],
    ['GET', '/read?orderId=live-1'],
    ['POST', '/order'],
    ['GET', '/read?orderId=live-3'],
  ]);
});

test('missing, unknown, repeated, stale and cross-origin selections are rejected', () => {
  const runs = recordings();
  const {
    digest,
    candidates: [match],
  } = discoverApiCorrelation(source, runs);
  for (const ids of [[], [match.id, match.id], ['unreviewed'], [match.id, 'unreviewed'], [null], null, match.id])
    assert.throws(() => approveApiCorrelation(source, runs, digest, ids));
  assert.throws(() => approveApiCorrelation(source, runs, 'bad', [match.id]), /stale|digest/i);
  assert.throws(
    () => approveApiCorrelation(source.replace('iterations: 2', 'iterations: 3'), runs, digest, [match.id]),
    /stale|digest/i,
  );
  const other = recordings();
  other[0][0].body = '{"order":{"id":"rotated"}}';
  other[0][1].url = origin + '/read?orderId=rotated';
  assert.throws(() => approveApiCorrelation(source, other, digest, [match.id]), /stale|digest/i);
  const foreign = source.replace(origin + '/read', 'https://other.example.test/read');
  for (const run of runs) run[1].url = run[1].url.replace(origin, 'https://other.example.test');
  const review = discoverApiCorrelation(foreign, runs);
  assert.throws(() => approveApiCorrelation(foreign, runs, review.digest, [match.id]));
});

test('ambiguous matches require selecting one producer for each parameter', () => {
  const runs = recordings();
  for (const run of runs) {
    const body = JSON.parse(run[0].body);
    run[0].body = JSON.stringify({ ...body, other: body.order });
  }
  const { digest, candidates } = discoverApiCorrelation(source, runs);
  assert.equal(candidates.length, 2);
  assert.ok(candidates.every((c) => c.ambiguous));
  assert.throws(
    () =>
      approveApiCorrelation(
        source,
        runs,
        digest,
        candidates.map((c) => c.id),
      ),
    /conflict|ambiguous/i,
  );
  const chosen = candidates.find((c) => c.path === '$.other.id');
  const lock = approveApiCorrelation(source, runs, digest, [chosen.id]);
  assert.deepEqual(requests(lock.yaml)[0].extract, { other: '$.other.id' });
});

test('explicit extraction names and existing query parameters survive approval in either selection order', () => {
  const yaml = source
    .replace(
      'method: POST',
      `method: POST
          extract: {chosen: '$.order.id', order: '$.store.id'} # Reviewed names`,
    )
    .replace('/read, status: 200}', "/read, status: 200, query: {store: '${order}'}}");
  const runs = recordings();
  for (const run of runs) {
    const body = JSON.parse(run[0].body);
    run[0].body = JSON.stringify({ ...body, store: { id: 'store-' + body.order.id } });
    run[1].url += '&store=store-' + body.order.id + '&copy=' + body.order.id;
  }
  const { digest, candidates } = discoverApiCorrelation(yaml, runs);
  assert.equal(candidates.length, 2);
  const ids = candidates.map((c) => c.id);
  const lock = approveApiCorrelation(yaml, runs, digest, ids);
  assert.deepEqual(lock, approveApiCorrelation(yaml, runs, digest, [...ids].reverse()));
  assert.match(lock.yaml, /# Reviewed names/);
  const [producer, consumer] = requests(lock.yaml);
  assert.deepEqual(producer.extract, { chosen: '$.order.id', order: '$.store.id' });
  assert.deepEqual(consumer.query, { store: '${order}', orderId: '${chosen}', copy: '${chosen}' });
});

test('implicit consumer IDs count live AI checks and avoid collisions with authored variables', () => {
  const yaml = source
    .replace(
      'method: POST',
      `method: POST
          extract:
            order: $.store.id`,
    )
    .replace(
      'id: read',
      `ai: {mode: runtime, action: assert, instruction: 'Is this available?'}
      -`,
    );
  const runs = recordings();
  for (const run of runs) {
    run[0].body = JSON.stringify({ ...JSON.parse(run[0].body), store: { id: 'fixed' } });
    run[1].id = 'step-3';
    run[1].url += '&again=' + JSON.parse(run[0].body).order.id;
  }
  const { digest, candidates } = discoverApiCorrelation(yaml, runs);
  assert.equal(candidates.length, 2);
  const lock = approveApiCorrelation(
    yaml,
    runs,
    digest,
    candidates.map((c) => c.id),
  );
  const [producer, , consumer] = requests(lock.yaml);
  assert.equal(producer.extract.order, '$.store.id');
  const added = Object.keys(producer.extract).filter((k) => k !== 'order');
  assert.equal(added.length, 1);
  assert.equal(producer.extract[added[0]], '$.order.id');
  assert.equal(consumer.query.orderId, '${' + added[0] + '}');
  assert.equal(consumer.query.again, consumer.query.orderId);
});

test('reserved variable names and YAML boolean-looking keys remain executable string references', () => {
  const runs = recordings();
  for (const run of runs) {
    run[0].body = JSON.stringify({ user: JSON.parse(run[0].body).order });
    run[1].url = run[1].url.replace('?orderId=', '?true=');
  }
  const {
    digest,
    candidates: [match],
  } = discoverApiCorrelation(source, runs);
  const lock = approveApiCorrelation(source, runs, digest, [match.id]);
  const [producer, consumer] = requests(lock.yaml);
  assert.deepEqual(producer.extract, { correlated: '$.user.id' });
  assert.deepEqual(consumer.query, { true: '${correlated}' });
});

test('reject non-data approvals without evaluating accessors or proxies', () => {
  const runs = recordings();
  const {
    digest,
    candidates: [match],
  } = discoverApiCorrelation(source, runs);
  let called = false;
  const getter = Object.defineProperty([], 0, {
    enumerable: true,
    get() {
      called = true;
      return match.id;
    },
  });
  const proxy = new Proxy([match.id], {
    get() {
      called = true;
    },
  });
  for (const ids of [getter, proxy, Array(1)]) assert.throws(() => approveApiCorrelation(source, runs, digest, ids));
  assert.equal(called, false);
});

test('a shared YAML request cannot silently receive an unapproved extraction', () => {
  const yaml = source.replace('- request:', '- request: &first') + '      - request: *first\n';
  const runs = recordings();
  for (const run of runs) run.push({ ...run[0], id: 'step-3' });
  const {
    digest,
    candidates: [match],
  } = discoverApiCorrelation(yaml, runs);
  assert.throws(() => approveApiCorrelation(yaml, runs, digest, [match.id]));
});

test('unrelated scalar YAML aliases survive approval', () => {
  const repeated = source.replace('concurrency: 1, iterations: 2', 'iterations: &n 2, concurrency: *n');
  const runs = recordings();
  const {
    digest,
    candidates: [match],
  } = discoverApiCorrelation(repeated, runs);
  const lock = approveApiCorrelation(repeated, runs, digest, [match.id]);
  assert.match(lock.yaml, /concurrency: \*n/);
  assert.equal(apiNativePlan(lock.yaml).users, 2);
});

test('indexed approval preserves numeric path segments and reuses an existing exact rule',()=>{
  for(const [path,parts,make] of [
    ['$.orders[0].id',['orders',0,'id'],id=>({orders:[{id}]})],
    ['$[1][0].sku',[1,0,'sku'],id=>[[],[{sku:id}]]],
    ['$[0]',[0],id=>[id]],
  ]){
    const visits=recordings();
    for(const visit of visits)visit[0].body=JSON.stringify(make(JSON.parse(visit[0].body).order.id));
    for(const authored of [false,true]){
      const project=authored?source.replace('method: POST',`method: POST\n          extract: {chosen: '${path}'}`):source;
      const {digest,candidates}=discoverApiCorrelation(project,visits);
      assert.equal(candidates.length,1);
      assert.equal(candidates[0].path,path);
      const lock=approveApiCorrelation(project,visits,digest,[candidates[0].id]);
      const [producer,consumer]=apiNativePlan(lock.yaml).steps;
      assert.deepEqual(Object.values(producer.extract),[parts]);
      if(authored)assert.equal(consumer.query.orderId,'chosen');
      assert.deepEqual(producer.extract[consumer.query.orderId],parts);
      assert.doesNotMatch(JSON.stringify(lock),/r-111|r-222/);
    }
  }
});

test('approval binds normalized public headers and reuses an equivalent authored selector', () => {
  const visits=recordings();
  for(const [producer] of visits){
    producer.responseHeaders={'X-Order-Id':JSON.parse(producer.body).order.id};
    producer.body='';
  }
  for(const yaml of [source,source.replace('method: POST','method: POST\n          extract: {existing: {header: X-Order-ID}}')]){
    const {digest,candidates}=discoverApiCorrelation(yaml,visits);
    assert.deepEqual(candidates.map(c=>c.path),['header:x-order-id']);
    const {yaml:locked}=approveApiCorrelation(yaml,visits,digest,[candidates[0].id]);
    assert.doesNotMatch(locked,/r-111|r-222/);
    const [create,read]=requests(locked);
    const names=Object.keys(create.extract);
    assert.equal(names.length,1);
    if(yaml!==source)assert.deepEqual(names,['existing']);
    assert.equal(create.extract[names[0]].header.toLowerCase(),'x-order-id');
    assert.equal(read.query.orderId,'${'+names[0]+'}');
    const edited=structuredClone(visits);
    edited[0][0].responseHeaders['X-Order-Id']='rotated';
    assert.throws(()=>approveApiCorrelation(yaml,edited,digest,[candidates[0].id]),/Stale/);
  }
});

test('native extract rejects malformed headers and private or split credential names',()=>{
  for(const header of ['X-ID','X-Session-Id','X-ses-sion-id','X-a-uth-id','x-book-jwt-id','x-private-key-id',
    'x-pwd-id','x-csrf-id','Set-Cookie','Authorization','X-A-B-C-D-Id','x-order-id\n',null,42]){
    const yaml=source.replace('method: POST','method: POST\n          extract: '+JSON.stringify({order:{header}}));
    assert.throws(()=>apiNativePlan(yaml),/header/);
  }
  const extra=source.replace('method: POST','method: POST\n          extract: {order: {header: X-Order-ID, default: unsafe}}');
  assert.throws(()=>apiNativePlan(extra),/header/);
});

test('redirect approval selects a case-sensitive parameter without recording its value or URL',()=>{
  const yaml=source.replace('status: 201','status: 303');
  const visits=recordings();
  for(const [producer] of visits){
    producer.status=303;
    producer.responseHeaders={Location:'/private-route?orderRef='+JSON.parse(producer.body).order.id};
    producer.body='';
  }
  const {digest,candidates}=discoverApiCorrelation(yaml,visits);
  assert.deepEqual(candidates.map(c=>c.path),['location:orderRef']);
  const ids=candidates.map(c=>c.id);
  const approved=approveApiCorrelation(yaml,visits,digest,ids);
  assert.doesNotMatch(approved.yaml,/private-route|r-111|r-222/);
  const [create,read]=requests(approved.yaml);
  assert.deepEqual(create.extract,{orderId:{location:'orderRef'}});
  assert.equal(read.query.orderId,'${orderId}');
  visits[0][0].responseHeaders.Location+='&extra=1';
  assert.throws(()=>approveApiCorrelation(yaml,visits,digest,ids),/Stale/);
});

for(const [kind,media] of [['form','application/x-www-form-urlencoded'],['text','text/plain']]){
  test(kind+' approval locks the field and verifies recorded content type without copying values',()=>{
    const visits=recordings();
    for(const [producer] of visits){
      producer.responseHeaders={'Content-Type':media};
      producer.body='orderRef='+JSON.parse(producer.body).order.id;
    }
    const {digest,candidates}=discoverApiCorrelation(source,visits);
    assert.deepEqual(candidates.map(c=>c.path),[kind+':orderRef']);
    const ids=candidates.map(c=>c.id);
    const approved=approveApiCorrelation(source,visits,digest,ids);
    assert.doesNotMatch(approved.yaml,/r-111|r-222/);
    const [create,read]=requests(approved.yaml);
    assert.deepEqual(create.extract,{orderId:{[kind]:'orderRef'}});
    assert.equal(read.query.orderId,'${orderId}');
    visits[0][0].responseHeaders['Content-Type']='application/octet-stream';
    assert.throws(()=>approveApiCorrelation(source,visits,digest,ids),/Stale/);
  });
}
