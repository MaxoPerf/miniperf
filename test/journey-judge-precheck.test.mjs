// tier: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runJudgePrecheck } from '../dist/journey/judge-precheck.js';
import { judgeBlock } from '../dist/journey/judge-types.js';
import { parseJsonPath } from '../dist/journey/jsonpath.js';
import { validate, inferVersion } from '../dist/schemas/index.js';

const api = (status, body, headers = {}) => ({ kind: 'api', status, headers, body });
const checks = { status: 200, 'assert-jsonpath': [{ jsonpath: parseJsonPath('$.order.id'), 'expected-value': 7 }] };

// feature: errorCodes/deterministic_precheck_failed
test('failing status returns a tagged result and never throws', () => {
  const result = runJudgePrecheck(api(500, '{"order":{"id":7}}'), checks);
  assert.equal(result.ok, false);
  assert.equal(result.code, 'deterministic_precheck_failed');
  assert.match(result.reason, /status 500/);
});

test('passing status and extracted value pass', () => {
  assert.deepEqual(runJudgePrecheck(api(200, '{"order":{"id":7}}'), checks), { ok: true });
});

test('a regex-free contains check and a JSON schema both gate the judge', () => {
  const schema = { type: 'object', required: ['order'] };
  assert.deepEqual(runJudgePrecheck(api(200, '{"order":1}'), { assert: { contains: 'order' }, schema }), { ok: true });
  assert.equal(runJudgePrecheck(api(200, '{"x":1}'), { schema }).code, 'deterministic_precheck_failed');
  assert.equal(runJudgePrecheck(api(200, 'not json'), { schema }).ok, false);
});

test('load evidence takes the same path as api evidence', () => {
  const load = { kind: 'load', sampledAt: 1, status: 500, body: '{"order":{"id":7}}' };
  assert.equal(runJudgePrecheck(load, checks).code, 'deterministic_precheck_failed');
  assert.deepEqual(runJudgePrecheck({ ...load, status: 200 }, checks), { ok: true });
});

test('browser evidence with no deterministic keys has nothing to precheck', () => {
  const browser = { kind: 'browser', observation: { schemaVersion: 1, observationId: 'o', pngBase64: 'x', viewport: { width: 1, height: 1 }, elements: [] } };
  assert.deepEqual(runJudgePrecheck(browser, {}), { ok: true });
  assert.equal(runJudgePrecheck(browser, { status: 200 }).ok, false);
});

test('a malformed body fails the jsonpath check as a result, not an exception', () => {
  assert.doesNotThrow(() => runJudgePrecheck(api(200, '<html>'), checks));
  assert.equal(runJudgePrecheck(api(200, '<html>'), checks).ok, false);
});

test('judge block bounds the rubric and defaults nothing silently', () => {
  assert.ok(judgeBlock.safeParse({ rubric: 'names the item' }).success);
  assert.ok(!judgeBlock.safeParse({ rubric: '' }).success);
  assert.ok(!judgeBlock.safeParse({ rubric: 'x'.repeat(2001) }).success);
  assert.ok(!judgeBlock.safeParse({ rubric: 'a', samples: 6 }).success);
  assert.ok(!judgeBlock.safeParse({ rubric: 'a', threshold: 1.5 }).success);
  assert.ok(!judgeBlock.safeParse({ rubric: 'a', unknown: 1 }).success);
});

test('browser judge cannot combine with assert-jsonpath', () => {
  assert.equal(judgeBlock.safeParse({ rubric: 'a' }).success, true);
  const browser = { kind: 'browser', observation: { schemaVersion: 1, observationId: 'o', pngBase64: 'x', viewport: { width: 1, height: 1 }, elements: [] } };
  const result = runJudgePrecheck(browser, checks);
  assert.equal(result.ok, false);
  assert.match(result.reason, /cannot combine with assert-jsonpath/);
});

test('project schema 1.26.0 accepts a judge on request steps, with or without deterministic keys', () => {
  const project = judge => ({ version: 1, scenarios: { s: { steps: [{ request: { url: 'https://x.invalid/', ...judge } }] } } });
  const ok = { judge: { rubric: 'names the item', threshold: 0.8, samples: 3, vote: 'majority',
    judges: [{ provider: 'anthropic' }], baseline: { run: 'latest', max_score_drop: 0.05 }, budget: { max_cost_usd: 0.02, timeout_ms: 15000 } } };
  assert.equal(inferVersion('journey-project', project(ok)), '1.26.0');
  assert.deepEqual(validate('journey-project', '1.26.0', project(ok)), []);
  assert.deepEqual(validate('journey-project', '1.26.0', project({ ...ok, assert: { contains: 'x' } })), []);
  assert.ok(validate('journey-project', '1.26.0', project({ judge: { rubric: '' } })).length);
  assert.ok(validate('journey-project', '1.26.0', project({ judge: { rubric: 'x'.repeat(2001) } })).length);
});
