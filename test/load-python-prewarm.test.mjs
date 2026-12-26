// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import { resolveLoadPython } from '../dist/prerequisites/load-python.js';
import lock from '../src/prerequisites/load-python-lock.json' with { type: 'json' };

const exec = promisify(execFile);
const cli = resolve('dist/cli.js');
const archives = process.env.MINIPERF_LOAD_PYTHON_ARCHIVES;
const python = process.env.MINIPERF_LOAD_PYTHON_INTERPRETER;

async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(), 'load-prewarm-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'bin'));
  await mkdir(join(dir, 'temp'));
  return dir;
}

test('relative PATH launchers are pinned to the executable checked in the project', {
  skip: process.platform === 'win32',
}, async (t) => {
  const dir = await workspace(t);
  for (const [name, version] of [['locust', '2.47.0'], ['molotov', '2.6']]) {
    const binary = join(dir, 'bin', name);
    const banner = name === 'locust' ? 'locust ' + version : version;
    await writeFile(binary, '#!/bin/sh\necho "' + banner + '"\n', { mode: 0o700 });
    const env = { PATH: './bin', MINIPERF_DISABLE_DOWNLOADS: '1' };
    for (const path of [name, undefined]) {
      const result = await resolveLoadPython(name, { path, version, 'auto-install': false }, env, dir, t.signal);
      assert.equal(result.source, path ? 'configured' : 'path');
      assert.equal(result.path, binary);
      const { stdout } = await exec(result.path, ['--version'], { env, cwd: join(dir, 'temp') });
      assert.equal(stdout.trim(), banner);
    }
  }
});

test('an empty environment override cannot silently fall back to another installation', async (t) => {
  const dir = await workspace(t);
  for (const name of ['locust', 'molotov']) {
    const key = 'MINIPERF_' + name.toUpperCase() + '_PATH';
    const env = { PATH: join(dir, 'bin'), [key]: '', MINIPERF_DISABLE_DOWNLOADS: '1' };
    await assert.rejects(resolveLoadPython(name, {}, env, dir, t.signal), /path must be a non-empty string/i);
  }
});

// feature: workloadKeys/python-path
test('install-tools prewarms both engines with project interpreters, then runs the same YAML offline', {
  skip: (!archives || !python) && 'Requires the locked Python archives and CPython 3.11', timeout: 240_000,
}, async (t) => {
  const dir = await workspace(t);
  await symlink(python, join(dir, 'bin', 'project-python'));
  const traffic = [], downloads = [];
  const server = createServer(async (req, res) => {
    if (req.url.startsWith('/packages/')) {
      const name = basename(req.url);
      downloads.push(name);
      try { res.end(await readFile(join(archives, name))); }
      catch { res.writeHead(404).end(); }
    } else {
      traffic.push(req.url);
      res.end('ok');
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const settings = { autoInstall: true, cacheDir: './cache', mirror: origin + '/packages' };
  const env = { PATH: './bin', HOME: dir, TMPDIR: join(dir, 'temp') };
  await writeFile(join(dir, 'suite.py'), `from molotov import scenario
@scenario()
async def browse(session):
    async with session.get("${origin}/molotov") as response:
        assert response.status == 200
`);
  await writeFile(join(dir, 'run.yml'), stringify({
    modules: {
      locust: { ...settings, pythonPath: './bin/project-python' },
      molotov: { ...settings, pythonPath: 'project-python' },
      'install-checker': { include: ['locust', 'molotov'] },
    },
    execution: [
      { executor: 'locust', scenario: 'first', iterations: 1 },
      { executor: 'molotov', scenario: 'second', iterations: 1 },
    ],
    scenarios: { first: { requests: [origin + '/locust'] }, second: { script: 'suite.py' } },
  }));
  const run = (phase, flags, offline) => exec(process.execPath, [
    cli, ...flags, '-o', 'settings.artifactsDir=' + join(dir, phase), 'run.yml',
  ], { cwd: dir, env: offline ? { ...env, MINIPERF_DISABLE_DOWNLOADS: '1' } : env, signal: t.signal, timeout: 110_000 })
    .catch(error => { throw new Error([error.message, error.stdout, error.stderr].join('\n')); });
  const { stdout } = await run('prewarm', ['--install-tools'], false);
  for (const [name, release] of Object.entries(lock.engines)) {
    assert.ok(stdout.includes(name + ': ' + release.version + ' (managed)'), stdout);
  }
  assert.deepEqual(traffic, []);
  const system = process.platform === 'linux' ? process.arch : process.platform + '-' + process.arch;
  const names = new Set(Object.values(lock.engines).flatMap(engine => [...engine.packages, ...(process.platform === 'win32' ? engine.win32 ?? [] : [])]));
  const expected = [...names].map(pkg => basename((lock.packages[pkg].any ?? lock.packages[pkg][system]).url)).sort();
  assert.deepEqual([...downloads].sort(), expected);
  await run('offline', [], true);
  assert.deepEqual(traffic.sort(), ['/locust', '/molotov']);
  assert.deepEqual([...downloads].sort(), expected);
  assert.ok(!(await readdir(env.TMPDIR)).some(name => name.startsWith('miniperf-python-load-')));
});
