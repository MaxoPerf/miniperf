// tier: unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { renameWhenUnlocked } from '../dist/tools.js';

function moveFailing(times, code) {
  const move = async () => { move.calls++; if (move.calls <= times) throw Object.assign(new Error(code), {code}); };
  move.calls = 0;
  return move;
}

test('publishing a tool retries while Windows holds the new executable locked, and only then', async () => {
  for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
    const move = moveFailing(2, code);
    await renameWhenUnlocked('from', 'to', undefined, 'win32', move);
    assert.equal(move.calls, 3);
  }
  for (const [platform, code] of [['linux', 'EPERM'], ['win32', 'ENOENT']]) {
    const move = moveFailing(1, code);
    await assert.rejects(renameWhenUnlocked('from', 'to', undefined, platform, move), {code});
    assert.equal(move.calls, 1);
  }
});

// Bug: a virus scan held the unpacked Chrome for a moment, and its installation on Windows failed with EPERM.
test('every installer moves a finished folder with the retry for Windows', async () => {
  const source = await readFile('src/installers/index.ts', 'utf8');
  assert.doesNotMatch(source, /\brename\(/);
  assert.equal(source.match(/await renameWhenUnlocked\(/g).length, 3);
});
