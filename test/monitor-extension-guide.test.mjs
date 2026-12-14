import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

test('monitor extension guide installs the documented plugin and enforces a strict one-second limit', async (t) => {
  const guide = await readFile(new URL('../site/guides/monitor-extension.md', import.meta.url), 'utf8');
  const blocks = [...guide.matchAll(/^```(\w+)\n([\s\S]*?)^```$/gm)];
  const fences = (language) => blocks.filter(([, lang]) => lang === language).map(([, , code]) => code);
  const [setup, install, denied, orders, returns] = fences('sh');
  const [queue, run] = fences('yaml');
  const root = await mkdtemp(join(tmpdir(), 'monitor-guide-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const cwd = join(root, 'queue-lab');
  const env = { PATH: process.env.PATH, HOME: root, TMPDIR: root, npm_config_cache: join(root, 'cache') };
  await mkdir(join(cwd, 'lag-reader'), { recursive: true });
  const save = (name, data) => writeFile(join(cwd, name), data);
  await save('package.json', '{"name":"queue-lab","version":"1.0.0","private":true}');
  await save('lag-reader/package.json', fences('json')[0]);
  await save('lag-reader/index.js', fences('js')[0]);
  await save('queue.yaml', queue);
  await save('run.yaml', run);

  // Read only the literal printf data and supported commands. Never execute a shell fence.
  const data = setup.replace(/\\\n\s*/g, '');
  const [, header, row] = data.match(/^printf '%s\\n' '([^']+)' '([^']+)' > input\.jtl$/m);
  await save('input.jtl', header + '\n' + row + '\n');
  for (const [, value, file] of data.matchAll(/^printf '%s\\n' (\d+) > ((?:orders|returns)\.txt)$/gm)) {
    await save(file, value + '\n');
  }
  assert.equal(install.trim(), 'npm install ./lag-reader');
  const installed = spawnSync('npm', ['install', './lag-reader', '--offline', '--ignore-scripts', '--no-audit', '--no-fund'], {
    cwd, env, encoding: 'utf8', timeout: 15000,
  });
  assert.ifError(installed.error);
  assert.equal(installed.status, 0, installed.stdout + installed.stderr);

  function execute(block, code) {
    const [, QUEUE, args, dir] = block.match(
      /^QUEUE=(orders|returns) miniperf (-n (?:--allow-monitor lag-reader:file )?-o settings\.artifactsDir=(\w+) run\.yaml)\n/,
    );
    const result = spawnSync(process.execPath, [cli, ...args.split(' ')], {
      cwd, env: { ...env, QUEUE }, encoding: 'utf8', timeout: 15000,
    });
    assert.ifError(result.error);
    const output = result.stdout + result.stderr;
    assert.equal(result.status, code, output);
    return { dir, output };
  }

  assert.match(execute(denied, 1).output, /--allow-monitor lag-reader:file/);
  for (const [command, lag, code] of [
    [orders, 1000, 0],
    [returns, 1001, 3],
    [orders.replace('artifactsDir=ok', 'artifactsDir=below'), 999, 0],
    [orders.replace('artifactsDir=ok', 'artifactsDir=missing'), null, 3],
  ]) {
    if (lag === 999 || lag === null) await save('orders.txt', lag === null ? '' : '999\n');
    const { dir, output } = execute(command, code);
    const read = (file) => readFile(join(cwd, dir, file), 'utf8');
    const { verdict } = JSON.parse(await read('miniperf-verdict.json'));
    assert.equal(verdict.exit_code, code);
    if (code === 3) assert.equal(verdict.reason, 'criterion_failed');
    const rows = (await read('maxoperf-kpis.ldjson')).trim().split('\n').map(JSON.parse);
    const checkout = rows.filter((row) => row.label === 'checkout' && row.outcome === 'all');
    assert.deepEqual(checkout.map((row) => [row.count, row.fail, row.response_code_counts]), [[1, 0, { 200: 1 }]]);
    const csv = await read('monitor-queue-lag.csv');
    if (lag === null) {
      assert.equal(csv, 'ts,value,unit\n');
      assert.match(output, /queue\.lag.*unavailable/);
    } else {
      assert.ok(csv.includes(',' + lag + ',milliseconds\n'), csv);
      if (code === 3) assert.match(output, /queue\.lag > 1s.*1001 milliseconds/);
    }
  }
});
