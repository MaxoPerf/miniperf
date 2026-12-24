// tier: e2e
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createPipInstallService } from '../dist/services/pip-install.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const fixtures = fileURLToPath(new URL('./fixtures/pip-install', import.meta.url));
const python = process.platform === 'win32' ? 'python' : 'python3';
const hasPip = spawnSync(python, ['-m', 'pip', '--version']).status === 0;

test('requires explicit configuration and validates pip service options', () => {
  assert.throws(() => createPipInstallService({}, { explicitUserConfig: false }), /explicitly authored/);
  for (const spec of [{ packages: [{}] }, { packages: 'one' }, { temp: 'false' }]) {
    assert.throws(() => createPipInstallService(spec, { explicitUserConfig: true }), /pip-install/);
  }
});

test('CLI installs a real local wheel, reuses named pins, and continues after pip rejects a requirement', { skip: !hasPip, timeout: 90000 }, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'miniperf-pip-test-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const home = join(cwd, 'home'), wheels = join(cwd, 'wheels $(literal)');
  await mkdir(home);
  await cp(join(fixtures, 'probe.py'), join(cwd, 'probe.py'));
  await writeFile(join(cwd, 'input.jtl'), 'timeStamp,elapsed,label,responseCode,responseMessage,threadName,success,bytes,grpThreads,allThreads,Latency,Connect\n1700000000000,14,local,200,OK,t,true,10,1,1,5,1\n');
  const env = { ...process.env, HOME: home, USERPROFILE: home, PIP_NO_INDEX: '1', PIP_FIND_LINKS: pathToFileURL(wheels).href, PIP_CONFIG_FILE: process.platform === 'win32' ? 'nul' : '/dev/null', PIP_DISABLE_PIP_VERSION_CHECK: '1', PYTHONPATH: '' };
  const built = spawnSync(python, [join(fixtures, 'make_wheel.py'), wheels, '1.0'], { cwd, env });
  assert.equal(built.status, 0, built.stderr?.toString());
  const alias = 'project-packages';
  async function run(label, service, settings = {}) {
    await writeFile(join(cwd, 'plan.json'), JSON.stringify({
      settings: { 'artifacts-dir': label, 'check-interval': '50ms' },
      modules: { [alias]: { class: 'vendor.modules.services.PipInstaller', ...settings } },
      services: [...(service ? [service] : []), { module: 'shellexec', startup: `${python} probe.py` }],
      execution: [{ executor: 'external-results-loader', 'data-file': 'input.jtl' }],
    }));
    await rm(join(cwd, 'probe.json'), { force: true });
    const child = spawnSync(process.execPath, [cli, 'plan.json'], { cwd, env, encoding: 'utf8', timeout: 30000 });
    assert.equal(child.status, 0, child.stderr + child.stdout);
    return JSON.parse(await readFile(join(cwd, 'probe.json'), 'utf8'));
  }
  const wheel = join(wheels, 'miniperf_pip_fixture-1.0-py3-none-any.whl');
  const temporary = await run('temporary', { module: alias, packages: [wheel], temp: true }, { temp: false });
  assert.equal(temporary.version, '1.0');
  assert.ok(temporary.module.startsWith(join(cwd, 'temporary', 'python-packages')));
  if (process.platform !== 'win32') await assert.rejects(stat(temporary.module), { code: 'ENOENT' });
  const persistent = await run('persistent', { module: alias, packages: ['miniperf-pip-fixture==1.0'] }, { temp: false });
  assert.equal(persistent.version, '1.0');
  assert.ok(persistent.module.startsWith(join(home, '.miniperf', 'python-packages')));
  await rm(wheels, { recursive: true });
  const warm = await run('warm', { module: alias, packages: [{ name: 'miniperf-pip-fixture', version: '1.0' }] }, { temp: false });
  assert.deepEqual(warm, persistent);
  assert.deepEqual(await run('warm-no-service'), persistent);
  assert.deepEqual(await run('invalid-pin', { module: 'pip-install', packages: [{version: '1.0'}] }), persistent);
  assert.deepEqual(await run('missing', { module: 'pip-install', packages: ['miniperf-never-published-fixture'] }), persistent);
});


test('a normal replay without Python package directories never starts Python', { skip: process.platform === 'win32' }, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'miniperf-no-pip-test-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await writeFile(join(cwd, 'python3'), '#!/bin/sh\necho unexpected > python-invoked\nexit 1\n', {mode: 0o755});
  await writeFile(join(cwd, 'input.jtl'), 'timeStamp,elapsed,label,responseCode,success\n1700000000000,14,local,200,true\n');
  await writeFile(join(cwd, 'plan.json'), JSON.stringify({ settings: {'artifacts-dir': 'out'}, execution: [{executor: 'external-results-loader', 'data-file': 'input.jtl'}] }));
  const child = spawnSync(process.execPath, [cli, 'plan.json'], { cwd, env: {...process.env, HOME: cwd, PATH: cwd}, encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr + child.stdout);
  await assert.rejects(stat(join(cwd, 'python-invoked')), {code: 'ENOENT'});
});

test('the native offline switch stops pip-install from asking an index', { skip: !hasPip, timeout: 60000 }, async t => {
  const { createServer } = await import('node:http');
  const dir = await mkdtemp(join(tmpdir(), 'miniperf-pip-offline-'));
  let requests = 0;
  const server = createServer((_req, res) => { requests++; res.writeHead(404); res.end(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const saved = { ...process.env };
  t.after(async () => { for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]; Object.assign(process.env, saved); server.close(); await rm(dir, { recursive: true, force: true }); });
  Object.assign(process.env, { MINIPERF_DISABLE_DOWNLOADS: '1', PIP_INDEX_URL: `http://127.0.0.1:${server.address().port}/simple`, PIP_CONFIG_FILE: '/dev/null', PIP_DISABLE_PIP_VERSION_CHECK: '1', PYTHONPATH: '' });
  const service = createPipInstallService({ packages: ['miniperf-never-published-fixture'] }, { explicitUserConfig: true, projectDir: dir, artifactsDir: dir, output() {} });
  await service.prepare({ signal: new AbortController().signal });
  await service.postProcess?.({});
  assert.equal(requests, 0);
});
