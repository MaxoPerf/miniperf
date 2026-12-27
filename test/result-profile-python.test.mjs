// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { pythonMask, redact, redactValues } from '../dist/result-profile.js';

const values = ['s3cret', 'p@ss word', 'abc/def+1', 'a b*c', "it's (ok)~", "x*y!z~(1)'", 'é ü/+&=%', 'a"b\\c<d>😀', 'line\nbreak'];

test('python mask equals redact for awkward values', () => {
  for (const value of values) {
    const env = { MINIPERF_REDACT_ENV: 'V', V: value };
    const strict = encodeURIComponent(value).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
    const spelled = [value, encodeURIComponent(value), strict, strict.toLowerCase(), strict.replaceAll('%20', '+'), strict.replaceAll('%2F', '/'),
      encodeURIComponent(value).replaceAll('~', '%7E'), JSON.stringify(value).slice(1, -1), value.replaceAll('&', '&amp;').replaceAll('<', '&lt;'),
      value.replace(/[^a-z0-9]/gi, c => `&#${c.codePointAt(0)};`).replaceAll('&#55357;&#56832;', '&#128512;'), value.replaceAll('\n', '\r\n')];
    const sentence = ['start', ...spelled, 'end'].join(' | ');
    const out = execFileSync('python3', ['-I', '-c', `${pythonMask}\nimport sys\nprint(json.dumps(mask(sys.argv[1])))`, sentence],
      { env: { ...env, PATH: process.env.PATH }, encoding: 'utf8' });
    const masked = redact(sentence, redactValues(env));
    assert.equal(JSON.parse(out), masked);
    assert.equal(masked, ['start', ...spelled.map(() => '********'), 'end'].join(' | '), value);
  }
});
