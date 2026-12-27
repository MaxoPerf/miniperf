// tier: unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseGatling395 } from '../dist/executors/classic/gatling-legacy.js';

test('3.9.5 native rows retain group paths, timestamps and failure detail', () => {
  const header = 'RUN\torders.Check\tcheck\t900\t\t3.9.5\n';
  const lines = 'REQUEST\tshop,cart\topen\t1000\t1014\tOK\t\nREQUEST\t\topen\t1020\t1028\tKO\tmissing text\n';
  assert.deepEqual(parseGatling395(Buffer.from(header + lines)), [
    { label: 'open', groups: ['shop', 'cart'], timestampMs: 1014, elapsedMs: 14, passed: true, message: '', users: 0 },
    { label: 'open', groups: [], timestampMs: 1028, elapsedMs: 8, passed: false, message: 'missing text', users: 0 },
  ]);
  for (const text of [
    lines,
    header + header + lines,
    header.replace('3.9.5', '3.13.5') + lines,
    header + lines.replace('1014', '90'),
    header + lines.replace('KO', '?'),
    header + lines.replace('1000', ''),
  ])
    assert.throws(() => parseGatling395(Buffer.from(text)), /Gatling/);
});
