// tier: unit
import assert from 'node:assert/strict';
import test from 'node:test';
import { parseTraceConfig, traceHeaders, traceSession } from '../dist/journey/trace.js';

const config = {
  v: 1,
  samplePercent: 100,
  baggage: 'maxoperf.run_id=run-abcdef1234,maxoperf.test_id=tst-1234567890',
  tracestate: 'maxoperf=run-abcdef1234',
};
const dynatraceTest = 'SI=MaxoPerf;LTN=Checkout (EU): cart_v2.0-a';

test('accepts a bounded trace configuration and takes a snapshot of the input', () => {
  const portable = {
    ...config, baggage: 'maxoperf.run_id=Run.1_a,maxoperf.test_id=test-1', tracestate: 'maxoperf=Run.1_a',
  };
  assert.deepEqual(parseTraceConfig(portable), portable);
  const raw = { ...config };
  const parsed = parseTraceConfig(raw);
  raw.baggage = 'changed';
  assert.deepEqual(parsed, config);
  for (const name of ['', 'a'.repeat(100)]) {
    const input = { ...config, samplePercent: 47, dynatraceTest: 'SI=MaxoPerf;LTN=' + name };
    assert.deepEqual(parseTraceConfig(input), input);
  }
});

test('rejects invalid trace shapes, mismatched identities and unsafe values without echoing input', () => {
  const invalid = [
    null, [], {}, JSON.stringify(config), Object.create(config),
    ...[0, 2, '1'].map(v => ({ ...config, v })),
    ...[-1, 101, 2.5, '50', NaN, Infinity, null, undefined].map(samplePercent => ({ ...config, samplePercent })),
    ...[config.baggage + '\r\nAuthorization: private', config.baggage + ',extra=private',
      config.baggage.replace('tst-', '-'), config.baggage.replace('tst-1234567890', 'x'.repeat(129))].map(baggage => ({ ...config, baggage })),
    ...['maxoperf=run-0000000000', config.tracestate + '\n', config.tracestate + ',other=private']
      .map(tracestate => ({ ...config, tracestate })),
    ...[null, undefined, 'private', dynatraceTest + '\r', dynatraceTest + ';secret=private',
      'SI=MaxoPerf;LTN=' + 'a'.repeat(101)].map(value => ({ ...config, dynatraceTest: value })),
    { ...config, private: 'secret' },
  ];
  for (const input of invalid) {
    assert.throws(() => parseTraceConfig(input), { message: 'Invalid trace configuration.' });
  }
});

test('generates fresh nonzero W3C identifiers and honors sampling boundaries', () => {
  const sampled = traceHeaders(parseTraceConfig(config), {});
  const unsampled = traceHeaders(parseTraceConfig({ ...config, samplePercent: 0 }), {});
  assert.match(sampled.traceparent, /^00-[a-f0-9]{32}-[a-f0-9]{16}-01$/);
  assert.match(unsampled.traceparent, /^00-[a-f0-9]{32}-[a-f0-9]{16}-00$/);
  for (const index of [1, 2]) {
    const id = sampled.traceparent.split('-')[index];
    assert.doesNotMatch(id, /^0+$/);
    assert.notEqual(id, unsampled.traceparent.split('-')[index]);
  }
  assert.deepEqual(sampled, {
    traceparent: sampled.traceparent, tracestate: config.tracestate, baggage: config.baggage,
  });
});

test('returns only missing headers and never pairs managed state with a caller traceparent', () => {
  const trace = parseTraceConfig({ ...config, dynatraceTest });
  const existing = Object.freeze({ TraceParent: 'caller', Authorization: 'private' });
  assert.deepEqual(traceHeaders(trace, existing), {
    baggage: config.baggage, 'x-dynatrace-test': dynatraceTest,
  });
  const own = { BAGGAGE: '', 'X-Dynatrace-Test': 'mine' };
  assert.deepEqual(traceHeaders(trace, { ...own, Traceparent: '' }), {});
  assert.deepEqual(Object.keys(traceHeaders(trace, { ...own, TraceState: 'mine' })), ['traceparent']);
});

test('confirmation requires generated headers and a response for each observed transport',()=>{
  const session=traceSession(config);
  const request=session.prepare('miniperf-http',{});
  session.prepare('miniperf-browser',{traceparent:'mine',baggage:'mine','x-dynatrace-test':'mine'}).received();
  const expected={v:1,expected:['miniperf-http','miniperf-browser']};
  const rows=()=>session.confirmation().trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(rows(),[expected]);
  request.received();
  session.prepare('miniperf-http',{}).received();
  assert.deepEqual(rows(),[expected,{v:1,engine:'miniperf-http'}]);
});
