// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import { platformResults, redact, redactBytes, redactValues } from '../dist/result-profile.js';

test('profile unset, empty, platform', () => {
  assert.equal(platformResults({}), false);
  assert.equal(platformResults({ MINIPERF_RESULT_PROFILE: '' }), false);
  assert.equal(platformResults({ MINIPERF_RESULT_PROFILE: 'platform' }), true);
});

test('invalid profile throws without the value', () => {
  for (const value of ['Platform', '1', 'true']) {
    assert.throws(() => platformResults({ MINIPERF_RESULT_PROFILE: value }), error => /platform or unset/.test(error.message) && !error.message.includes(`=${value}`) && !error.message.endsWith(value));
  }
  assert.throws(() => platformResults({ MINIPERF_RESULT_PROFILE: 'Platform' }), error => !error.message.includes('Platform'));
});

test('default env argument', () => {
  const saved = process.env.MINIPERF_RESULT_PROFILE;
  try {
    process.env.MINIPERF_RESULT_PROFILE = 'platform';
    assert.equal(platformResults(), true);
    delete process.env.MINIPERF_RESULT_PROFILE;
    assert.equal(platformResults(), false);
  } finally {
    if (saved === undefined) delete process.env.MINIPERF_RESULT_PROFILE; else process.env.MINIPERF_RESULT_PROFILE = saved;
  }
});

test('names parsing', () => {
  assert.deepEqual(redactValues({ MINIPERF_REDACT_ENV: 'A, B ,,MISSING,E', A: 'aaa', B: 'bb', E: '' }), ['aaa', 'bb']);
  assert.deepEqual(redactValues({ MINIPERF_REDACT_ENV: 'A', A: '' }), []);
  assert.deepEqual(redactValues({}), []);
});

const spelled = [
  ['p@ss word', ['p@ss word', 'p%40ss%20word', 'p%40ss+word', 'p%40ss word']],
  ['abc/def+1', ['abc/def+1', 'abc%2Fdef%2B1', 'abc%2fdef%2b1', 'abc/def%2B1', 'abc\\/def+1']],
  ["it's (ok)~*!", ["it's%20(ok)~*!", 'it%27s+%28ok%29%7E%2A%21', "it's%20(ok)%7E*!", 'it&apos;s (ok)~*!']],
  ['a"b\\c&d<é😀', ['a"b\\c&d<é😀', 'a\\"b\\\\c&d<é😀', 'a&quot;b\\c&amp;d&lt;é😀', 'a%22b%5Cc%26d%3C%C3%A9%F0%9F%98%80', 'a\\"b\\\\c\\u0026d\\u003C\\u00e9\\uD83D\\ude00']],
];
test('a secret is found in every spelling, also when a tool escapes only some characters', () => {
  for (const [value, texts] of spelled) {
    const values = redactValues({ MINIPERF_REDACT_ENV: 'V', V: value });
    assert.deepEqual(values, [value]);
    for (const text of texts) {
      assert.equal(redact(`<${text}>`, values), '<********>', text);
      assert.equal(redactBytes(Buffer.from(`\u0000é${text}é`), values).toString(), '\u0000é********é', text);
    }
  }
  const binary = Buffer.from([255, 0, 200]);
  assert.strictEqual(redactBytes(binary, ['abc']), binary);
});

test('longest first', () => {
  const env = { MINIPERF_REDACT_ENV: 'A,B', A: 'abc', B: 'abcdef' };
  assert.equal(redact('abcdef', redactValues(env)), '********');
});

test('redact examples', () => {
  const values = redactValues({ MINIPERF_REDACT_ENV: 'PASS,TOKEN', PASS: 'p@ss word', TOKEN: 'abc' });
  assert.equal(redact('login p@ss word ok', values), 'login ******** ok');
  assert.equal(redact('GET /x?pw=p%40ss%20word&t=abc', values), 'GET /x?pw=********&t=********');
  assert.equal(redact('nothing here', values), 'nothing here');
  const text = 'same';
  assert.strictEqual(redact(text, redactValues({})), text);
});

test('default values come from process.env and redact is idempotent', () => {
  const saved = { names: process.env.MINIPERF_REDACT_ENV, v: process.env.MP_FAKE_SECRET };
  try {
    process.env.MINIPERF_REDACT_ENV = 'MP_FAKE_SECRET';
    process.env.MP_FAKE_SECRET = 'p@ss word';
    const once = redact('x p@ss word y p%40ss%20word');
    assert.equal(once, 'x ******** y ********');
    assert.equal(redact(once), once);
  } finally {
    if (saved.names === undefined) delete process.env.MINIPERF_REDACT_ENV; else process.env.MINIPERF_REDACT_ENV = saved.names;
    if (saved.v === undefined) delete process.env.MP_FAKE_SECRET; else process.env.MP_FAKE_SECRET = saved.v;
  }
});
