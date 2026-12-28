// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pythonMask, redact, redactBytes } from '../dist/result-profile.js';
import { maskFiles } from '../dist/executors/load/mask-files.js';
import { createRunOutput } from '../dist/run-output.js';
import { redactor } from '../dist/journey/page-look.js';

// The same sequence on every run, without a short period.
const random = alphabet => { let state = 7; return length => Array.from({ length }, () => alphabet[(state = (state * 48271) % 2147483647) % alphabet.length]).join(''); };
const punctuation = random('!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~ '), letters = random('abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789');
const size = 64 * 1024;
const values = {
  punctuation: punctuation(size),
  json: JSON.stringify(Array.from({ length: 2000 }, (_, id) => ({ id, password: letters(12), note: 'a&b <c> "d"/e' }))).slice(0, size),
  letters: letters(size),
  lines: '-----BEGIN PRIVATE KEY-----\n' + Array.from({ length: 1100 }, () => letters(62) + '+/').join('\n').slice(0, size - 28),
};
const xml = value => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
const spelled = value => [value, encodeURIComponent(value), JSON.stringify(value).slice(1, -1), xml(value), value.replaceAll('\n', '\r\n')];
const python = (value, script, input) => JSON.parse(execFileSync('python3', ['-I', '-c', `${pythonMask}\nimport sys, time\n${script}`],
  { input: JSON.stringify(input), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { PATH: process.env.PATH, MINIPERF_REDACT_ENV: 'V', V: value } }));

test('a value of 64 KiB is hidden in plain, URL, JSON and XML spelling, also by the Python mask', () => {
  for (const [name, value] of Object.entries(values)) {
    assert.equal(value.length, size, name);
    const texts = spelled(value).map(form => `a ${form} z`);
    texts.forEach((text, index) => {
      assert.ok(redact(text, [value]) === 'a ******** z', `${name} form ${index}`);
      assert.ok(redactBytes(Buffer.from(text), [value]).toString() === 'a ******** z', `${name} bytes form ${index}`);
    });
    assert.deepEqual(python(value, 'print(json.dumps([mask(text) for text in json.load(sys.stdin)]))', texts), texts.map(() => 'a ******** z'), name);
  }
});

// A tool writes a JSON answer as text into a JSON line, a quoted log field, XML or an address.
const json = text => JSON.stringify(text).slice(1, -1), ascii = text => json(text).replace(/[^\x20-\x7e]|[<>&'"]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const nested = value => [1, 2, 3, 4].flatMap(rounds => {
  const text = Array.from({ length: rounds }).reduce(json, value), wide = Array.from({ length: rounds - 1 }).reduce(json, ascii(value.replaceAll('"', '')));
  return [text, ...(value.includes('"') ? [] : [wide]), ...(rounds < 3 ? [xml(text), encodeURIComponent(text)] : [])];
});

test('a value is hidden after up to four rounds of JSON escapes, also inside XML and an address', () => {
  const short = { quote: 'made"up', slashes: 'C:\\\\srv\\up', end: 'ends with \\', start: '\\"starts', lines: 'one\ntwo\r\n\tthree', windows: '\\\nx', other: "it's/é😀<&>", control: 'a\u001bb' };
  for (const [name, value] of Object.entries({ ...short, json: values.json, pem: values.lines })) {
    const texts = nested(value).map(form => `a ${form} z`), expected = texts.map(() => 'a ******** z');
    texts.forEach((text, index) => {
      assert.ok(redact(text, [value]) === expected[0], `${name} form ${index}${value.length < 99 ? `: ${text} gave ${redact(text, [value])}` : ''}`);
      assert.ok(redactBytes(Buffer.from(text), [value]).toString() === expected[0], `${name} bytes form ${index}`);
    });
    assert.ok(JSON.stringify(python(value, 'print(json.dumps([mask(text) for text in json.load(sys.stdin)]))', texts)) === JSON.stringify(expected), `${name} in Python`);
  }
});

test('a masked JSON line is still JSON, and what stands around the value stays', () => {
  for (const value of ['q"', '"q', '\\q', 'q\\', '\nq', '/q', 'uq'])
    for (const around of ['', '\\', '"', '\n', 'x'])
      for (const rounds of [1, 2, 3]) {
        const wrap = text => Array.from({ length: rounds }).reduce(inner => JSON.stringify({ inner }), text);
        let masked = redact(wrap(`<${around}${value}${around}>`), [value]);
        for (let round = 0; round < rounds; round++) masked = JSON.parse(masked).inner;
        assert.match(masked, /^<.?\*{8}.?>$|^<\*{8,}>$|^<.*\*{8}.*>$/s, `${JSON.stringify(value)} in ${JSON.stringify(around)}, ${rounds} rounds`);
      }
});

test('a long run of backslashes or quotes is searched in linear time', () => {
  for (const value of ['\\'.repeat(32) + 'x', '\\"'.repeat(40), '\\\n'.repeat(16) + 'x', '"'.repeat(20) + 'x', '\\'.repeat(300) + '"'])
    for (const text of ['\\'.repeat(20_000), '\\\\"'.repeat(7000), '%5C'.repeat(7000), '"'.repeat(20_000)]) {
      const started = performance.now();
      redact(text, [value]);
      const took = performance.now() - started;
      assert.ok(took < 1000, `${JSON.stringify(value.slice(0, 40))} on ${JSON.stringify(text.slice(0, 9))}: ${took} ms`);
    }
});

test('text that nearly holds a value with many escapes is searched in under a second', () => {
  for (const [name, pair] of Object.entries({ quote: '\\"', slash: '\\/', line: '\\\n', letter: '\\é', percent: '\\%5C' })) {
    const value = pair.repeat(12) + 'x';
    const texts = [1, 2, 3, 4].map(rounds => `${Array.from({ length: rounds }).reduce(json, pair.repeat(12))}y`);
    assert.ok(redact(`${texts[2].slice(0, -1)}x`, [value]) === '********', name);
    for (const [index, text] of texts.entries()) {
      const started = performance.now();
      assert.ok(redact(text, [value]) === text, `${name} text ${index}`);
      const took = performance.now() - started;
      assert.ok(took < 1000, `${name} text ${index}: ${took} ms`);
    }
    const slowest = python(value, 'texts = json.load(sys.stdin)\nspent = []\nfor text in texts:\n    started = time.time()\n    assert mask(text) == text\n    spent.append(time.time() - started)\nprint(json.dumps(max(spent)))', texts);
    assert.ok(slowest < 1, `${name} in Python: ${slowest} s`);
  }
});

test('a long value matches whichever spelling its characters allow, and a shorter one still counts beside it', () => {
  // A literal "&" or "%" followed by these letters also reads as one encoded character.
  const value = 'x'.repeat(31) + '&amp;%25' + 'y'.repeat(20), short = 'tok&1', listed = [value, short];
  const text = `${value}|${xml(value)}|${encodeURIComponent(value)}|tok&amp;1|${value.slice(0, -1)}`;
  const expected = `********|********|********|********|${value.slice(0, -1)}`;
  assert.equal(redact(text, listed), expected);
  const out = execFileSync('python3', ['-I', '-c', `${pythonMask}\nimport sys\nprint(mask(sys.argv[1]))`, text],
    { encoding: 'utf8', env: { PATH: process.env.PATH, MINIPERF_REDACT_ENV: 'A,B', A: value, B: short } });
  assert.equal(out, expected + '\n');
});

test('files are masked when a value of 64 KiB crosses the borders of the pieces', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mask-large-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const value = values.punctuation;
  await writeFile(join(dir, 'log'), spelled(value).map(form => `a ${form} z\n`).join(''));
  await maskFiles(dir, [value], size);
  assert.ok(await readFile(join(dir, 'log'), 'utf8') === 'a ******** z\n'.repeat(5));
});

test('text that does not hold a value of 64 KiB, or nearly holds it, is searched in under a second', () => {
  for (const [name, value] of Object.entries(values)) {
    const near = value.slice(0, -1) + '\u0001', fill = text => text.repeat(Math.ceil(1024 * 1024 / text.length));
    const texts = [fill('GET /items?page=2&sort=name%20up "ok" <a> 200\n'), fill(near), fill(encodeURIComponent(near))];
    for (const [index, text] of texts.entries()) {
      const started = performance.now();
      assert.ok(redact(text, [value]) === text);
      const took = performance.now() - started;
      assert.ok(took < 1000, `${name} text ${index}: ${took} ms`);
    }
    // A slow machine is slow at everything: beside each search it reads the same text letter by letter, which takes about 0.017 s on a usual one.
    const slowest = python(value, 'texts = json.load(sys.stdin)\nspent = []\nfor text in texts:\n    started = time.time()\n    assert mask(text) == text\n    took = time.time() - started\n    started = time.time()\n    sum(map(ord, text))\n    spent.append([took, max(1, 60 * (time.time() - started))])\nprint(json.dumps(max(spent, key=lambda pair: pair[0] / pair[1])))', texts);
    assert.ok(slowest[0] < slowest[1], `${name} in Python: ${slowest[0]} s, limit ${slowest[1]} s`);
  }
});

test('an error of the regex engine carries neither the pattern nor a value', t => {
  const value = values.punctuation;
  t.mock.method(RegExp.prototype, 'exec', function () { throw new SyntaxError(`Invalid regular expression: /${this.source}/: ${value}`); });
  for (const mask of [() => redact('GET /a', [value]), () => redact('GET /a', ['short']), () => redactBytes(Buffer.from('GET /a'), [value])])
    assert.throws(mask, error => error.message === 'Could not mask secret values' && !error.cause);
});

test('the page redaction removes a value of 64 KiB in any letter case', () => {
  const value = values.letters;
  assert.equal(redactor([value])(`a ${value.toUpperCase()} z ${value.slice(0, -1)}`), `a [redacted] z ${value.slice(0, -1)}`);
});

test('a run that records values of 64 KiB finishes and writes no part of them', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mask-run-'));
  const before = { MINIPERF_REDACT_ENV: process.env.MINIPERF_REDACT_ENV, PUNCT: process.env.PUNCT, DOC: process.env.DOC };
  t.after(async () => {
    for (const [name, value] of Object.entries(before)) value === undefined ? delete process.env[name] : process.env[name] = value;
    await rm(dir, { recursive: true, force: true });
  });
  const secrets = { PUNCT: values.punctuation, DOC: values.json };
  Object.assign(process.env, secrets, { MINIPERF_REDACT_ENV: 'PUNCT,DOC' });
  const output = await createRunOutput(dir, { captureErrorBodies: false }, undefined, 'r', false, false, undefined, true);
  for (const [name, value] of Object.entries(secrets)) await output.accept({ kind: 'observation', timestampMs: 1000, timestamp: 1000, scenarioId: 's',
    scenarioRef: 's', executor: 'k6', label: `call ${name} ${value}`, sampleKind: 'transaction', outcome: 'failed_assertion', elapsedMs: 5, responseCode: '500',
    error: { code: 'E', message: `refused ${encodeURIComponent(value)}` } });
  await output.finish();
  const written = [];
  for (const file of await readdir(dir, { recursive: true, withFileTypes: true }))
    if (file.isFile()) written.push(await readFile(join(file.parentPath, file.name), 'utf8'));
  const text = written.join('\n');
  assert.ok(text.includes('call PUNCT ********') && text.includes('call DOC ********'), 'the results were written');
  for (const value of Object.values(secrets)) for (const form of spelled(value))
    for (let at = 0; at + 24 <= form.length; at += 997) assert.ok(!text.includes(form.slice(at, at + 24)), `part at ${at} is visible`);
});
