// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {checkReport} from '../dist/terminal/check.js';

const look = {unicode: false, color: false};
test('a long path keeps every diagnostic line within 120 columns and the location whole', () => {
  const file = 'examples/some/very/long/directory/structure/that/keeps/going/for/a/while/journey.yaml';
  const message = 'steps.3 needs one of: go, click, type, select, wait, assert, scroll, press, upload, download, request';
  const out = checkReport(file, 'a: 1\nb: 2\nc: 3\n', [{line: 2, column: 1, message}], look);
  const diagnostic = out.split('\n').filter(row => !/^\s*\d+ \||^\s+\|/.test(row));
  assert.ok(diagnostic.every(row => [...row].length <= 120), diagnostic.join('\n'));
  assert.ok(out.includes(`${file}:2:1\n`));
  assert.ok(out.includes('request'));
});
test('a short location stays on one line', () => {
  const out = checkReport('a.yaml', 'x: 1\n', [{line: 1, column: 1, message: 'bad'}], look);
  assert.ok(out.includes('a.yaml:1:1 bad\n'));
});
test('a long list of alternatives stays on one line so one typo gives a short report', () => {
  const choices = Array.from({length: 150}, (_, i) => `step${i}`).concat('request').join(', ');
  const out = checkReport('a.yaml', 'a: 1\nreqest: x\nc: 3\n', [{line: 2, column: 1, message: `Unknown key reqest. steps.0 needs one of: ${choices}`}], look);
  assert.ok(out.split('\n').filter(row => row.includes('needs one of:')).length === 1);
  assert.ok(/needs one of: .*request/.test(out));
  assert.ok(out.trim().split('\n').length <= 12, out);
});
