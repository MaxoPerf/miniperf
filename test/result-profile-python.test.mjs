// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { pythonMask, redact, redactValues } from '../dist/result-profile.js';

const values = ['s3cret', 'p@ss word', 'abc/def+1', 'a b*c', "it's (ok)~", "x*y!z~(1)'", 'é ü/+&='.concat('%')];

test('python mask equals redact for awkward values', () => {
  for (const value of values) {
    const env = { MINIPERF_REDACT_ENV: 'V', V: value };
    const forms = redactValues(env);
    const script = `${pythonMask}\nimport json,sys\nprint(json.dumps([sorted(_secret_values), mask(sys.argv[1])]))`;
    const sentence = ['start', ...forms, 'end'].join(' | ');
    const out = execFileSync('python3', ['-I', '-c', script, sentence], { env: { ...env, PATH: process.env.PATH }, encoding: 'utf8' });
    const [pyForms, pyMasked] = JSON.parse(out);
    assert.deepEqual(pyForms, [...forms].sort(), 'forms differ');
    assert.equal(pyMasked, redact(sentence, forms));
  }
});
