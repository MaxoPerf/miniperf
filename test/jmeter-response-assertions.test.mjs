// tier: integration
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { jmeterRequestTree } from '../dist/executors/jmeter-dsl.js';
import { loadExecutors } from '../dist/executors/load.js';
import { runSchedule } from '../dist/scheduler.js';

const generate = checks => jmeterRequestTree({ requests: [
  { url: 'https://books.invalid/', assert: checks }, 'https://books.invalid/other',
] });

test('generated JMeter assertions remain local to the sampler and preserve literal vs regex semantics', () => {
  const tree = generate([
    '^ready',
    { subject: 'headers', contains: ['X-Book: <A&B>', 'private'], regexp: false, not: true },
    { subject: 'http-code', contains: 404, assumeSuccess: true },
  ]);
  assert.equal(tree.match(/<ResponseAssertion /g).length, 3);
  assert.doesNotMatch(tree.split('<HTTPSamplerProxy ')[2], /ResponseAssertion/);
  assert.match(tree, /Assertion.response_data/);
  assert.match(tree, /Assertion.response_code/);
  assert.match(tree, /Assertion.response_headers/);
  assert.match(tree, /X-Book: &lt;A&amp;B&gt;/);
  assert.match(tree, /Assertion.test_type">2</);
  assert.match(tree, /Assertion.test_type">20</);
  assert.match(tree, /<stringProp name="0">404<\/stringProp>/);
  // A later assume-success must not turn an earlier failed check into a pass.
  assert.equal(tree.match(/Assertion.assume_success">true</g).length, 1);
  assert.match(tree.split('</ResponseAssertion>')[0], /Assertion.assume_success">true</);
  assert.equal(generate([{ contains: 'a', assumeSuccess: true }]),
    generate([{ contains: 'a', 'assume-success': true }]));
  assert.doesNotMatch(generate(undefined), /ResponseAssertion/);
});

// feature: executors/jmeter
test('generated JMeter assertion messages follow the result profile', () => {
  const before = process.env.MINIPERF_RESULT_PROFILE;
  try {
    delete process.env.MINIPERF_RESULT_PROFILE;
    assert.match(generate(['ready']), /Assertion\.custom_message/);
    process.env.MINIPERF_RESULT_PROFILE = 'platform';
    assert.doesNotMatch(generate(['ready']), /Assertion\.custom_message/);
  } finally {
    if (before === undefined) delete process.env.MINIPERF_RESULT_PROFILE;
    else process.env.MINIPERF_RESULT_PROFILE = before;
  }
});

test('generated JMeter rejects malformed assertions before launching the engine', () => {
  for (const checks of [
    null, 'ready', [[]], [null], [true], [{}], [{ contains: [] }], [{ contains: '' }],
    [{ contains: ['ok', null] }], [{ contains: { extra: 'oops' } }], [{ contains: NaN }],
    [{ contains: 'ok', subject: 'unsupported' }], [{ contains: 'ok', not: 'false' }],
    [{ contains: 'ok', regexp: 1 }], [{ contains: 'ok', assumeSuccess: 'false' }],
    [{ contains: 'ok', assumeSuccess: true, 'assume-success': true }],
    [{ contains: 'ok', unexpected: true }],
  ]) assert.throws(() => generate(checks), /assert|not both/i);
});

for (const captureErrorBodies of [true, false]) test('generated JMeter checks actual body, headers and status in ' +
  (captureErrorBodies ? 'XML' : 'CSV') + ' results', {
  timeout: 45000, skip: !process.env.MINIPERF_JMETER_PATH && 'Requires native JMeter',
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'jmeter-check-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const server = createServer((req, res) => {
    res.writeHead(req.url === '/missing' ? 404 : 200, { 'X-Book': 'atlas' }).end('accepted + private-body');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const scenario = {
    'default-address': 'http://127.0.0.1:' + server.address().port,
    requests: [
      { label: 'correct', url: '/', assert: [
        '^accepted', { subject: 'http-code', contains: [200] },
        { subject: 'headers', contains: 'X-Book: atlas', regexp: false },
        { contains: ['rejected', 'declined'], not: true },
      ] },
      { label: 'body', url: '/', assert: [{ contains: ['accepted', 'private-expectation'], regexp: false }] },
      { label: 'status', url: '/', assert: [{ subject: 'http-code', contains: 201 }] },
      { label: 'excluded', url: '/', assert: [{ contains: 'private-body', not: true, regexp: false }] },
      { label: 'expected404', url: '/missing', assert: [{ subject: 'http-code', contains: 404, assumeSuccess: true }] },
      { label: 'ordinary404', url: '/missing', assert: [{ subject: 'http-code', contains: 404 }] },
      { label: 'earlier', url: '/', assert: ['absent', { subject: 'http-code', contains: 200, 'assume-success': true }] },
    ],
  };
  const rows = [];
  const context = { signal: t.signal, emit: async e => { if (e.kind === 'observation') rows.push(e); }, reportFailure() {} };
  const instance = await loadExecutors.jmeter.create({
    scenarioId: 'books', artifactsDir: dir, scenario, iterations: 1, concurrency: 1, captureErrorBodies,
  }, context);
  await runSchedule([{ modules: [instance] }], { context, checkIntervalMs: 25 });
  assert.deepEqual(rows.map(row => [row.label, row.outcome, row.error?.code]), [
    ['correct', 'passed', undefined], ['body', 'failed_assertion', '200'], ['status', 'failed_assertion', '200'],
    ['excluded', 'failed_assertion', '200'], ['expected404', 'passed', undefined],
    ['ordinary404', 'failed_error_code', '404'], ['earlier', 'failed_assertion', '200'],
  ]);
  assert.doesNotMatch(JSON.stringify(rows), /private-body|private-expectation/);
});
