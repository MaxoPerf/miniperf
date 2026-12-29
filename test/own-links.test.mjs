// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';

// Bug: four clips were deleted and the pages of their examples still linked to them, so readers got a 404.
test('every link to a file of this repository leads to a file that exists', () => {
  // The list from git also makes scripts/test-affected.mjs run this test for a change of any page.
  const pages = execFileSync('git', ['ls-files', '-z', '--', 'README.md', 'CONTRIBUTING.md', 'docs/*.md', 'site/*.md', 'examples/*.md'], {encoding: 'utf8'})
    .split('\0').filter(path => path && existsSync(path));
  const missing = pages.flatMap(page => [...readFileSync(page, 'utf8')
    .matchAll(/(?:raw\.githubusercontent\.com\/MaxoPerf\/miniperf\/main|github\.com\/MaxoPerf\/miniperf\/(?:blob|raw|tree)\/main)\/([^\s)"'<>#?`]+)/g)]
    // The end of a sentence and Markdown marks are not part of an address.
    .map(([, path]) => decodeURIComponent(path.replace(/[.,;:!*_|\]]+$/, '')))
    .filter(path => !existsSync(path)).map(path => `${page}: ${path}`));
  assert.ok(pages.length > 100, String(pages.length));
  assert.deepEqual(missing, []);
});
