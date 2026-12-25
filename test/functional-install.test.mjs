// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { pathExecutable } from '../dist/native-tools.js';
import { functionalCommand, resolveFunctionalTool, resolvePytestPackages } from '../dist/prerequisites/functional.js';

const exec = promisify(execFile);

test('a configured functional executable must pass its version probe', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'miniperf-tool-check-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const path = join(dir, 'configured');
  await writeFile(path, `#!${process.execPath}\nconsole.log('unrecognized')\n`);
  await chmod(path, 0o700);
  await assert.rejects(resolveFunctionalTool('mocha', {path, command:path}, dir), /either command or path/);
  await assert.rejects(resolveFunctionalTool('mocha', {path, 'downloads-disabled':true}, dir), /version/);
});

test('a broken program on PATH is named with its own error instead of a bare verification failure', {skip:process.platform === 'win32'}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'miniperf-tool-check-'));
  const original = process.env.PATH;
  t.after(() => { process.env.PATH = original; return rm(dir, {recursive:true, force:true}); });
  const path = join(dir, 'mocha');
  await writeFile(path, `#!${process.execPath}\nconsole.error('ImportError: stale install'); process.exit(1)\n`);
  await chmod(path, 0o700);
  process.env.PATH = dir;
  await assert.rejects(resolveFunctionalTool('mocha', {}, dir),
    error => error.message.includes(path) && /ImportError: stale install/.test(error.message) && /modules\.mocha\.path/.test(error.message));
});

test('a failed locked install reports the npm error code and the offline options', {skip:process.platform !== 'linux'}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'miniperf-tool-check-'));
  const original = process.env.PATH;
  t.after(() => { process.env.PATH = original; return rm(dir, {recursive:true, force:true}); });
  await writeFile(join(dir, 'npm'), `#!${process.execPath}\nconsole.error('npm error code ECONNREFUSED'); process.exit(1)\n`);
  await chmod(join(dir, 'npm'), 0o700);
  process.env.PATH = dir;
  await assert.rejects(resolveFunctionalTool('mocha', {'cache-dir':join(dir, 'cache')}, dir), /with npm \(ECONNREFUSED\).*MINIPERF_DISABLE_DOWNLOADS=1/);
});

test('managed pytest and Robot start as python -m with their locked wheels, and again from the cache offline', {timeout:120_000}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'miniperf-managed-python-'));
  const original = process.env.PATH;
  const configured = process.env.MINIPERF_PYTEST_PATH;
  delete process.env.MINIPERF_PYTEST_PATH;
  t.after(() => { process.env.PATH = original; if (configured) process.env.MINIPERF_PYTEST_PATH = configured; return rm(dir, {recursive:true, force:true, maxRetries:10}); });
  const python = await pathExecutable(process.platform === 'win32' ? 'python' : 'python3', original);
  assert.ok(python, 'these tests need a Python 3 on PATH');
  // A PATH with only this Python: no pytest or robot of the system can be found, so the wheels are used.
  let path = join(dir, 'bin');
  if (process.platform === 'win32') path = join(python, '..');
  else { await mkdir(path); await symlink(python, join(path, 'python3')); }
  process.env.PATH = path;
  assert.equal(await pathExecutable('pytest', path) ?? await pathExecutable('robot', path), undefined, 'no system pytest or Robot on the test PATH');
  const cache = join(dir, 'cache');
  for (const name of ['pytest', 'robot']) {
    const work = join(dir, 'work-' + name);
    await mkdir(work);
    const tool = await resolveFunctionalTool(name, {'cache-dir':cache}, work, t.signal);
    assert.equal(tool.source, 'managed');
    await assert.rejects(stat(tool.path), {code:'ENOENT'}, 'there is no script with a shebang line to start');
    const invocation = functionalCommand(name, tool.path, ['--version']);
    assert.deepEqual([invocation.file, ...invocation.args.slice(0, 2)], [await pathExecutable(process.platform === 'win32' ? 'python' : 'python3', path), '-m', name]);
    const run = await exec(invocation.file, invocation.args, {env:invocation.env}).catch(error => error);
    assert.match(run.stdout, name === 'pytest' ? /^pytest 8\.3\.4/ : /^Robot Framework 7\.2\.2/);
    // The same install from a cache with downloads off.
    const offline = await resolveFunctionalTool(name, {'cache-dir':cache, 'downloads-disabled':true}, work, t.signal);
    assert.equal(offline.version, tool.version);
  }
  await assert.rejects(resolveFunctionalTool('pytest', {'cache-dir':join(dir, 'empty'), 'downloads-disabled':true}, dir, t.signal), /missing or corrupt in offline cache/);
});

test('Selenium and Apiritif keep a configured or PATH pytest, and without one stop clearly while downloads are off', {skip:process.platform === 'win32' && 'uses a shell script as pytest'}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'miniperf-pytest-packages-'));
  const original = {PATH:process.env.PATH, off:process.env.MINIPERF_DISABLE_DOWNLOADS, configured:process.env.MINIPERF_PYTEST_PATH};
  delete process.env.MINIPERF_PYTEST_PATH;
  t.after(() => { process.env.PATH = original.PATH; if (original.configured) process.env.MINIPERF_PYTEST_PATH = original.configured; if (original.off === undefined) delete process.env.MINIPERF_DISABLE_DOWNLOADS; else process.env.MINIPERF_DISABLE_DOWNLOADS = original.off; return rm(dir, {recursive:true, force:true, maxRetries:10}); });
  process.env.PATH = dir;
  assert.deepEqual(await resolvePytestPackages('selenium', {path:'/opt/pytest'}, dir), {path:'/opt/pytest', source:'configured'});
  process.env.MINIPERF_DISABLE_DOWNLOADS = '1';
  await assert.rejects(resolvePytestPackages('apiritif', {'cache-dir':join(dir, 'cache')}, dir), /MiniPerf could not set up its own CPython.*Downloads are disabled/s);
  await writeFile(join(dir, 'pytest'), '#!/bin/sh\n', {mode:0o700});
  assert.deepEqual(await resolvePytestPackages('apiritif', {}, dir), {path:'pytest', source:'path'});
});

test('packed CLI acquires locked functional tools and verifies each offline cache', {
  timeout:240_000, skip:process.env.MINIPERF_QUALIFY_FUNCTIONAL_INSTALL !== '1' && 'Run in native qualification with MINIPERF_QUALIFY_FUNCTIONAL_INSTALL=1',
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'miniperf-functional-install-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const project = join(dir, 'project'), bin = join(dir, 'bin'), cache = join(dir, 'cache');
  await mkdir(project); await mkdir(bin);
  await symlink(process.execPath, join(bin, 'node'));
  for (const name of ['npm', 'python3']) {
    const path = await pathExecutable(name, process.env.PATH);
    assert.ok(path, `${name} must be available to qualify managed installations`);
    await symlink(path, join(bin, name));
  }
  const packages = [];
  for (const cwd of [resolve('packages/sdk'), resolve('.')]) {
    const {stdout} = await exec('npm', ['pack','--json','--ignore-scripts','--pack-destination',dir], {cwd});
    packages.push(join(dir, JSON.parse(stdout)[0].filename));
  }
  await writeFile(join(project, 'package.json'), '{"private":true}');
  await exec('npm', ['install','--ignore-scripts','--no-fund','--no-audit',...packages], {cwd:project});
  const cli = join(project, 'node_modules/.bin/miniperf');
  const env = {...process.env, PATH:bin};
  for (const key of ['MINIPERF_MOCHA_PATH','MINIPERF_NEWMAN_PATH','MINIPERF_PYTEST_PATH','MINIPERF_ROBOT_PATH','NODE_PATH','PYTHONPATH']) delete env[key];
  const projectFiles = await Promise.all(['package.json','package-lock.json'].map(file => readFile(join(project,file),'utf8')));
  const hits = [];
  const server = createServer((req,res) => { hits.push(req.url); res.end('ok'); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  await writeFile(join(project, 'case.cjs'), `it('sends a request', async () => { const r = await fetch('${origin}/mocha'); require('node:assert/strict').equal(await r.text(), 'ok'); });\n`);
  await writeFile(join(project, 'test_case.py'), `from urllib.request import urlopen\ndef test_request(): assert urlopen('${origin}/pytest').read()==b'ok'\n`);
  await writeFile(join(project, 'collection.json'), JSON.stringify({info:{name:'example',schema:'https://schema.getpostman.com/json/collection/v2.1.0/collection.json'},item:[{name:'GET sample',request:{method:'GET',url:origin+'/newman'}}]}));
  await writeFile(join(project, 'suite.robot'), '*** Settings ***\nLibrary    OperatingSystem\n*** Test Cases ***\nCheck configured marker\n    ${seen}=    Get File    marker.txt\n    Should Be Equal    ${seen}    ${expected}\n');
  await writeFile(join(project, 'marker.txt'), 'verified');
  for (const [name, script] of Object.entries({mocha:'case.cjs',newman:'collection.json',pytest:'test_case.py',robot:'suite.robot'})) {
    await t.test(name, async () => {
      async function run(label, offline) {
        const yaml = join(project, 'suite.yml');
        await writeFile(yaml, `settings:\n  artifacts-dir: ${join(project, name+'-'+label)}\nmodules:\n  ${name}:\n    cache-dir: ${cache}\n    downloads-disabled: ${offline}\n${label === 'isolated' ? '    caseIsolation: true\n' : ''}execution:\n  executor: ${name}\n${label==='parallel'?'  concurrency: 2\n':''}  scenario: suite\nscenarios:\n  suite:\n    script: ${script}\n${name === 'robot' ? '    variables: {expected: verified}\n' : ''}reporting:\n  - module: final-stats\n`);
        return exec(cli, ['-n', yaml], {cwd:project, env, timeout:120_000});
      }
      const offlineFailure = err => err.code !== 0 && /missing or corrupt in offline cache/i.test(err.stdout + err.stderr);
      await assert.rejects(run('missing', true), offlineFailure);
      for (const label of ['cold','offline']) {
        const {stdout,stderr} = await run(label, label === 'offline');
        assert.match(stdout + stderr, /Samples count: 1, 0.00% failures/);
      }
      if (name === 'pytest') {
        const parallel = await run('parallel', true);
        assert.match(parallel.stdout + parallel.stderr, /Samples count: 1, 0.00% failures/);
        const {stdout,stderr} = await run('isolated', true);
        assert.match(stdout + stderr, /Samples count: 1, 0.00% failures/);
      }
      if (name === 'pytest' || name === 'robot') {
        const manifest = name === 'pytest' ? 'pytest-wheels.json' : 'robot-packages.json';
        const [{url,sha256}] = JSON.parse(await readFile(resolve('src/prerequisites', manifest), 'utf8'));
        await writeFile(join(cache, 'python', sha256, new URL(url).pathname.split('/').at(-1)), 'corrupt');
      } else {
        const lock = JSON.parse(await readFile(resolve(`src/prerequisites/${name}-lock.json`), 'utf8'));
        const sri = lock.packages['node_modules/'+name].integrity;
        const hash = Buffer.from(sri.slice('sha512-'.length), 'base64').toString('hex');
        await writeFile(join(cache, 'npm','_cacache','content-v2','sha512',hash.slice(0,2),hash.slice(2,4),hash.slice(4)), 'corrupt');
      }
      await assert.rejects(run('corrupt', true), offlineFailure);
      if (name !== 'robot') assert.equal(hits.filter(path => path === '/'+name).length, name === 'pytest' ? 4 : 2);
    });
  }
  assert.deepEqual(await Promise.all(['package.json','package-lock.json'].map(file => readFile(join(project,file),'utf8'))), projectFiles);
});
