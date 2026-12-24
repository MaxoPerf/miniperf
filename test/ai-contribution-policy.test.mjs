// tier: unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkPolicy, files, obligations } from '../scripts/ci/check-ai-contribution-policy.mjs';

test('AI contribution policy rejects removal of every obligation from each entrypoint', () => {
  const originals = Object.fromEntries(files.map((file) => [file, readFileSync(new URL('../' + file, import.meta.url), 'utf8')]));
  assert.deepEqual(checkPolicy(), []);
  assert.deepEqual(checkPolicy((file) => originals[file]), []);
  for (const file of files) for (const obligation of obligations) {
    const errors = checkPolicy((name) => name === file ? originals[name].replace(obligation, '') : originals[name]);
    assert.ok(errors.includes(`${file}: ${obligation}`), `${file}: ${obligation}`);
  }
});

test('AI contribution policy rejects removal of complete mode or recognition policy', () => {
  const originals = Object.fromEntries(files.map((file) => [file, readFileSync(new URL('../' + file, import.meta.url), 'utf8')]));
  for (const file of files) {
    for (const marker of ['For every AI-capable test action', 'Natural prompt shorthand']) {
      const paragraphs = originals[file].split('\n\n');
      const paragraph = paragraphs.find((part) => part.startsWith(marker));
      assert.ok(paragraph, `${file}: ${marker}`);
      const errors = checkPolicy((name) => name === file ? originals[name].replace(paragraph, '') : originals[name]);
      assert.ok(errors.some((error) => error.startsWith(`${file}:`)), `${file}: ${marker}`);
    }
  }
});
