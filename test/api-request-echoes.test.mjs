// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import { requestEchoes } from '../dist/journey/api-request-echoes.js';

test('echo protection covers later requests and decoded nested values without masking short literals', () => {
  const text = '{ordinary text body';
  const escaped = '{"items":[{"name":"item\\u0041bcde12345"}]}';
  const values = requestEchoes(
    [
      {
        headers: {
          Accept: 'application/json, text/plain, */*',
          'Content-Type': 'application/json; charset=utf-8',
          'X-Locale': 'en',
          'X-Request': '0123456789ab',
        },
        body: '{"name":"books","quantity":1}',
      },
      { headers: { 'X-Request': '0123456789ab' }, body: escaped },
      { body: text },
    ],
    512,
  );
  assert.ok(values.has('0123456789ab'));
  assert.ok(values.has('itemAbcde12345'));
  assert.ok(values.has(text));
  assert.ok(values.has(escaped));
  assert.throws(() => requestEchoes([{ body: '{"id":"one","id":"two"}' }], 512));
  assert.deepEqual(
    [
      ...requestEchoes(
        [
          {
            body: '{"name":"books","quantity":1}',
            headers: {
              Accept: 'application/json, text/plain, */*',
              'Content-Type': 'application/json; charset=utf-8',
              'X-Short': 'short',
            },
          },
        ],
        512,
      ),
    ],
    [],
  );
});

test('budget accounts for distinct protected strings and keeps explicit secrets even when short', () => {
  const source = Array.from({ length: 127 }, (_, i) => ({ body: 'literal-marker-' + i }));
  assert.equal(requestEchoes([...source, ...source], 127).size, 127);
  assert.throws(
    () => requestEchoes(source, 127, ['short']),
    (e) => !e.message.includes('literal-marker') && /limit/.test(e.message),
  );
  assert.deepEqual([...requestEchoes([], 127, ['short', 'short'])], ['short']);
  assert.throws(() => requestEchoes([{ body: 's'.repeat(32769) }], 127));
});

// feature: stepActions/request
test('runtime reserves the bridge credential before starting a native worker', async (t) => {
  if (process.platform === 'win32') return;
  const { runNativeApi } = await import('../dist/journey/api-native-run.js');
  const headers = Object.fromEntries(Array.from({ length: 127 }, (_, i) => ['X-Id-' + i, 'literal-marker-' + i]));
  const steps = [
    { request: { url: 'http://127.0.0.1:1/', status: 200, headers } },
    { ai: { instruction: 'Does the item exist?', mode: 'runtime', action: 'assert' } },
  ];
  const yaml = JSON.stringify({
    version: 1,
    execution: [{ executor: 'http', scenario: 'shop' }],
    scenarios: { shop: { steps } },
  });
  const options = {
    allowGenerated: true,
    signal: t.signal,
    runtime: {
      provider: { decideApi: assert.fail },
      allowRuntime: true,
      maxCalls: 1,
      secrets: ['explicit-key'],
    },
  };
  await assert.rejects(runNativeApi(yaml, 'k6', options), /echo protection limit/);
});
