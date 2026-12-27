// tier: unit
// The checks of the metric-truth suite must fail on a wrong result. A check that cannot fail proves nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FORMS, check, checkRuleResults, checkSecrets } from './metric-truth-check.mjs';

const url = 'http://127.0.0.1:1';
const spec = { users: 1, labels: { $OK: { path: '/ok', bytes: [1100, 1200], timed: true } } };
const row = (over = {}) => ({ sample_kind: 'transaction', outcome: 'all', label: url + '/ok', timestamp: 1, concurrency: 1,
  bytes: 5500, avg_lt: 0.041, avg_ct: 0.001, avg_rt: 0.042, succ: 5, fail: 0, ...over });
const result = (over = {}) => ({ exitCode: 0, output: '', hits: { '/ok': 5 }, url, errors: [], kpis: [row(), row({ label: 'COMBINED' })], ...over });
const broken = (over) => result({ kpis: [row(over), row({ ...over, label: 'COMBINED' })] });

test('a result that matches the server passes', () => { check(spec, result()); });

test('each wrong field fails', () => {
  assert.throws(() => check(spec, broken({ bytes: 0 })), /bytes a sample/);
  assert.throws(() => check(spec, broken({ concurrency: undefined })), /concurrency is undefined/);
  assert.throws(() => check(spec, broken({ concurrency: 2 })), /VUs/);
  assert.throws(() => check(spec, broken({ avg_lt: 0 })), /latency/);
  assert.throws(() => check(spec, broken({ succ: 1 })), /samples, 5 served/);
  assert.throws(() => check(spec, result({ exitCode: 1 })), /exit code/);
  assert.throws(() => check(spec, result({ kpis: [row({ label: url + '/other' }), row({ label: 'COMBINED' })] })), /labels/);
});

test('a failed request needs its error row', () => {
  const failing = { users: 1, labels: { $OK: { path: '/ok', bytes: [1100, 1200], timed: true, fail: ['404', 'error', /404/] } } };
  const kpis = [row({ succ: 0, fail: 5 }), row({ label: 'COMBINED', succ: 0, fail: 5 })];
  assert.throws(() => check(failing, result({ kpis })), /error rows cover every failure/);
  check(failing, result({ kpis, errors: [{ label: url + '/ok', errorType: 'error', responseCode: '404', responseMessage: 'Not found 404', sample_count: 5 }] }));
});

test('a secret in any spelling fails, and a hidden one needs its mask', () => {
  const clean = { exitCode: 0, output: '', kpis: [{ label: 'open ********' }], errors: [], files: [['maxoperf-kpis.ldjson', Buffer.from('open ********')]] };
  checkSecrets(clean);
  for (const form of FORMS) {
    assert.throws(() => checkSecrets({ ...clean, output: 'x ' + form }), /terminal output/);
    assert.throws(() => checkSecrets({ ...clean, files: [['rows.ldjson', Buffer.from('x ' + form)]] }), /in rows\.ldjson/);
  }
  assert.throws(() => checkSecrets({ ...clean, kpis: [{ label: 'open' }] }), /shows as \*{8}/);
  assert.throws(() => checkSecrets({ ...clean, exitCode: 1 }), /not a failed run/);
});

test('rule results must agree with the verdicts rule by rule', () => {
  const rules = [{ outcome: 'breached', text: 'a' }, { outcome: 'ok', text: 'b' }];
  checkRuleResults(rules, [true, false]);
  assert.throws(() => checkRuleResults(rules, [false, false]), /rule 1/);
  assert.throws(() => checkRuleResults(rules, [true]), /one result for each rule/);
  const silent = [{ outcome: 'no-data', fail: true, text: 'c' }, { outcome: 'no-data', fail: false, text: 'd' }];
  checkRuleResults(silent, [false, false]);
  assert.throws(() => checkRuleResults(silent, [true, false]), /rule 1/, 'a rule without data did not fire');
});
