// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {functionalCommand, windowsScript} from '../dist/prerequisites/functional.js';

// What npm writes into NAME.cmd for a project's own program: it starts the script with Node.
const shim = target => '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\n'
  + 'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\' + target + '" %*\r\n';

test('the project\'s Playwright and WebdriverIO are started through Node on Windows, as their .cmd cannot be spawned', async t => {
  const root = await mkdtemp(resolve('.windows-cli-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const file = async (name, text) => { await mkdir(dirname(join(root, name)), {recursive: true}); await writeFile(join(root, name), text); return join(root, name); };
  const playwright = await file('node_modules/playwright/cli.js', '');
  const wdio = await file('node_modules/@wdio/cli/bin/wdio.js', '');
  await file('node_modules/.bin/playwright.cmd', shim('..\\playwright\\cli.js'));
  await file('node_modules/.bin/wdio.cmd', shim('..\\@wdio\\cli\\bin\\wdio.js'));
  const path = join(root, 'node_modules', '.bin');
  assert.equal(await windowsScript('playwright', path, 'win32'), playwright);
  assert.equal(await windowsScript('wdio', path, 'win32'), wdio);
  assert.equal(await windowsScript('playwright', path, 'linux'), undefined);
  assert.equal(await windowsScript('mocha', path, 'win32'), undefined);
  for (const [executor, script] of [['playwright', playwright], ['wdio', wdio]]) {
    assert.deepEqual(functionalCommand(executor, script, ['run', 'x'], {}, 'win32'), {file: process.execPath, args: [script, 'run', 'x'], env: {}});
    assert.deepEqual(functionalCommand(executor, script, ['run', 'x'], {}, 'linux'), {file: script, args: ['run', 'x'], env: {}});
  }
});

test('npm of Node on Windows starts through its own script: the npm.cmd that Node ships is no shim that points to a program', async t => {
  const {npmInvocation} = await import('../dist/prerequisites/npm.js');
  const root = await mkdtemp(resolve('.windows-npm-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  // The npm.cmd of the Node installer: it sets NPM_CLI_JS and runs "%NODE_EXE%" "%NPM_CLI_JS%" %*.
  await writeFile(join(root, 'npm.cmd'), ':: Created by npm, please don\'t edit manually.\r\n@ECHO OFF\r\nSETLOCAL\r\nSET "NODE_EXE=%~dp0\\node.exe"\r\nSET "NPM_CLI_JS=%~dp0\\node_modules\\npm\\bin\\npm-cli.js"\r\n"%NODE_EXE%" "%NPM_CLI_JS%" %*\r\n');
  const cli = join(root, 'node_modules', 'npm', 'bin', 'npm-cli.js');
  await mkdir(dirname(cli), {recursive: true});
  await writeFile(cli, '');
  assert.deepEqual(await npmInvocation(['ci'], {PATH: `${join(root, 'empty')};${root}`}, 'win32'), {file: process.execPath, args: [cli, 'ci']});
  await assert.rejects(npmInvocation(['ci'], {PATH: join(root, 'empty')}, 'win32'), /npm is required/);
});

test('the path of a Playwright file is given as a pattern: a Windows path and a route folder in brackets are found as they are', async () => {
  const {literalPattern} = await import('../dist/executors/functional/playwright-discovery.js');
  for (const path of ['D:\\a\\new\\case.spec.cjs', '/home/me/app/(shop)/[id]/page.spec.ts']) assert.ok(new RegExp(literalPattern(path)).test(path));
});
