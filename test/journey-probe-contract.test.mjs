// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

test('documented probe preview fields match the CLI output and send nothing', () => {
  const run = spawnSync(process.execPath, ['dist/cli.js', 'ai', 'probe', '--provider', 'codex', '--check', 'compile', '--json'], { encoding: 'utf8' });
  const out = JSON.parse(run.stdout.trim().split('\n').pop());
  const doc = readFileSync('docs/inference-providers.md', 'utf8');
  for (const key of Object.keys(out)) assert.ok(doc.includes('`' + key + '`') || key === 'status', key);
  for (const key of Object.keys(out.estimate)) assert.ok(doc.includes('`' + key + '`'), key);
  assert.equal(out.elapsedMs, undefined);
  if (out.status) assert.ok(doc.includes('`' + out.status + '`'));
});
