// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import plugin from './index.mjs';

const bin = fileURLToPath(new URL('../../../dist/cli.js', import.meta.url));

// The CLI loads the plugin from a throwaway project, as an installed package.
async function project(t) {
  const dir = await mkdtemp(join(tmpdir(), 'mp-pipeline-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'node_modules'));
  await cp(fileURLToPath(new URL('.', import.meta.url)), join(dir, 'node_modules', 'queue-pipeline-plugin'), { recursive: true });
  await writeFile(join(dir, 'input.jtl'), 'timeStamp,elapsed,label,responseCode,responseMessage,success\n' +
    '1700000000000,25,browse,200,OK,true\n1700000001000,90,checkout,500,Error,false\n');
  await writeFile(join(dir, 'schema.json'), '{"version":"2"}');
  return dir;
}

async function cli(dir, config) {
  await writeFile(join(dir, 'run.json'), JSON.stringify(config));
  const env = { ...process.env, MINIPERF_ALLOW_UNSIGNED_PLUGINS: '1' };
  const args = [bin, '-n', '--allow-monitor', 'pipeline:backlog', 'run.json'];
  const result = await promisify(execFile)(process.execPath, args, { cwd: dir, env, timeout: 30_000 }).catch(error => error);
  return { code: result.code ?? 0, output: result.stdout + result.stderr };
}

const settings = { 'artifacts-dir': 'results', plugins: ['queue-pipeline-plugin'] };

// `install-checker` is a check-only run: it starts no workload.
const check = (dir, version) => cli(dir, { settings, services: ['install-checker'], modules: {
  'install-checker': { include: ['pipeline:schema'], offline: true },
  'pipeline:schema': { file: 'schema.json', version },
} });

async function measure(dir, lag) {
  await writeFile(join(dir, 'lag.txt'), lag);
  return cli(dir, {
    settings: { ...settings, aggregator: 'pipeline:slowest', 'sample-listeners': ['pipeline:failures'] },
    modules: { 'pipeline:slowest': { output: 'slowest.txt' }, 'pipeline:failures': { output: 'failures.txt' } },
    services: [{ module: 'monitoring', 'pipeline:backlog': [{ label: 'orders', metric: 'lag', unit: 'count' }],
      criteria: [{ source: 'orders', metric: 'lag', above: 100, policy: 'fail' }] }],
    execution: [{ executor: 'external-results-loader', 'data-file': 'input.jtl' }],
  });
}

test('the installer checks, the monitor gates and both consumers report', async t => {
  const dir = await project(t);
  const ready = await check(dir, '2');
  assert.equal(ready.code, 0, ready.output);
  assert.match(ready.output, /pipeline:schema: ready/);
  const healthy = await measure(dir, '3');
  assert.equal(healthy.code, 0, healthy.output);
  assert.equal(await readFile(join(dir, 'slowest.txt'), 'utf8'), 'slowest 90 ms\n');
  assert.equal(await readFile(join(dir, 'failures.txt'), 'utf8'), 'failed checkout\n');
  const backed = await measure(dir, '101');
  assert.equal(backed.code, 3, backed.output);
  assert.match(backed.output, /orders\.lag/);
});

test('a wrong prerequisite version fails the check', async t => {
  const dir = await project(t);
  const result = await check(dir, '3');
  assert.notEqual(result.code, 0, result.output);
  assert.match(result.output, /Expected schema 3, found 2/);
});

test('a cancelled poll or install rejects and an unreadable backlog is not zero', async t => {
  const dir = await project(t);
  const { monitorSources, installers } = plugin.contributions;
  const file = join(dir, 'lag.txt');
  await writeFile(file, '');
  const poll = monitorSources.backlog.create({ file });
  await assert.rejects(poll(new AbortController().signal), /does not hold a number/);
  await assert.rejects(poll(AbortSignal.abort()), { name: 'AbortError' });
  await assert.rejects(installers.schema.install({ file: join(dir, 'schema.json'), version: '2' }, { signal: AbortSignal.abort() }),
    { name: 'AbortError' });
});
