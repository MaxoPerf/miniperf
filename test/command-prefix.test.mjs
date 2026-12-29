// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {commandPrefix, miniperf} from '../dist/command.js';

const cli = '/node_modules/@maxoperf/miniperf/dist/cli.js';
const npx = '/home/me/.npm/_npx/af1c'+cli;
const pnpm = '/node_modules/.pnpm/@maxoperf+miniperf@0.1.77'+cli;
const hash = 'b346cfdb02ef9987b4d7344f01d8f760300642d9c7270f673b07183db0e7a540';

test('the printed command starts the way this user started MiniPerf', () => {
  for (const [file, cwd, want] of [
    [npx, '/home/me/shop', 'npx @maxoperf/miniperf'],
    ['C:\\Users\\me\\AppData\\Local\\npm-cache\\_npx\\af1c'+cli.replaceAll('/', '\\'), '/home/me/shop', 'npx @maxoperf/miniperf'],
    ['/home/me/.cache/pnpm/dlx/'+hash+'/1a2c-236bf9'+pnpm, '/home/me/shop', 'pnpm dlx @maxoperf/miniperf'],
    ['/home/me/shop'+cli, '/home/me/shop', 'npx miniperf'],
    ['/home/me/shop'+pnpm, '/home/me/shop/tests/api', 'npx miniperf'],
    ['/home/me/dlx/app'+cli, '/home/me/dlx/app', 'npx miniperf'],
    ['C:\\Shop'+cli.replaceAll('/', '\\'), 'c:\\shop\\tests', 'npx miniperf'],
    ['/home/me/shop'+cli, '/home/me/shop-two', 'miniperf'],
    ['/usr/local/lib'+cli, '/home/me/shop', 'miniperf'],
    ['C:\\Users\\me\\AppData\\Roaming\\npm'+cli.replaceAll('/', '\\'), 'D:\\shop', 'miniperf'],
    ['/home/me/miniperf/dist/cli.js', '/home/me/miniperf', 'miniperf'],
    ['/srv/api/dist/main.js', '/srv/api', 'miniperf'],
  ]) assert.equal(commandPrefix(file, cwd), want, file+' from '+cwd);
});

test('in a clone of the repository npx needs a version', t => {
  const root = mkdtempSync(join(tmpdir(), 'command-prefix-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const below = join(root, 'examples', 'api');
  mkdirSync(below, {recursive:true});
  writeFileSync(join(root, 'package.json'), '{"name":"@maxoperf/miniperf"}');
  assert.equal(commandPrefix(npx, root), 'npx @maxoperf/miniperf@latest');
  assert.equal(commandPrefix(npx, below), 'npx @maxoperf/miniperf@latest');
  for (const text of ['{"name":"shop"}', '{broken', 'null']) {
    writeFileSync(join(below, 'package.json'), text);
    assert.equal(commandPrefix(npx, below), 'npx @maxoperf/miniperf', text);
  }
});

test('a program that imports MiniPerf gets the plain name', () => assert.equal(miniperf, 'miniperf'));
