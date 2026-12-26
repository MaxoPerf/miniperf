// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const script = resolve('scripts/build-classic/siege.sh');
// What each archive links or ships, and the licence files that must travel with it.
const needed = {
  ab: ['openssl-LICENSE.txt', 'apr-LICENSE', 'apr-NOTICE', 'apr-util-LICENSE', 'apr-util-NOTICE'],
  siege: ['openssl-LICENSE.txt'],
  tsung: ['openssl-LICENSE.txt', 'erlang-otp-LICENSE.txt'],
};

const pack = (tool, files) => {
  const dir = mkdtempSync(join(tmpdir(), 'classic-pack-')), root = join(dir, 'root'), out = join(dir, 'out');
  mkdirSync(join(root, 'licenses'), { recursive: true }); mkdirSync(join(dir, 'src'));
  writeFileSync(join(root, 'LICENSE'), 'tool licence');
  for (const file of files) writeFileSync(join(root, 'licenses', file), 'text');
  const run = spawnSync('sh', ['-c', `. "$(dirname "$0")/lib.sh"; pack ${tool} 1.0 "${root}"`, script, join(dir, 'src'), out], { encoding: 'utf8' });
  return { run, out, dir };
};

for (const [tool, files] of Object.entries(needed)) {
  test(`the ${tool} archive is not built without the licences of what it holds`, () => {
    for (const missing of files) {
      const { run, out, dir } = pack(tool, files.filter(file => file !== missing));
      try {
        assert.notEqual(run.status, 0, `${missing} is missing`);
        assert.match(run.stderr, new RegExp(missing.replace('.', '\\.')));
        assert.equal(existsSync(out) ? readdirSync(out).filter(name => name.endsWith('.tar.gz')).length : 0, 0, 'no archive is left behind');
      } finally { rmSync(dir, { recursive: true, force: true }); }
    }
    const { run, dir } = pack(tool, files);
    try { assert.equal(run.status, 0, run.stderr); } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}
