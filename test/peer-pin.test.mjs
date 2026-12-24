// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('a checkout without the pinned peer revision fails by name before building anything', { skip: process.platform === 'win32' }, t => {
  const dir = mkdtempSync(join(tmpdir(), 'peer-pin-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', dir]);
  const result = spawnSync('bash', [fileURLToPath(new URL('../scripts/ci/journey-peers.sh', import.meta.url))], { cwd: dir, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /pinned revision [0-9a-f]{40} is not in this checkout\. Push the tag/);
  assert.deepEqual(readdirSync(dir), ['.git']);
});
