// tier: e2e
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

// feature: commands/monitor
test('monitor extension guide installs the documented plugin and enforces a strict one-second limit', { timeout: 120000 }, async (t) => {
  const guide = await readFile(new URL('../site/guides/monitor-extension.md', import.meta.url), 'utf8');
  const blocks = [...guide.matchAll(/^```(\w+)\n([\s\S]*?)^```$/gm)];
  const fences = (language) => blocks.filter(([, lang]) => lang === language).map(([, , code]) => code);
  const [setup, install, denied, orders, returns] = fences('sh');
  const [queue, run] = fences('yaml');
  const scratch = process.env.MINIPERF_QUAL_TMP ?? (tmpdir() === '/tmp' ? homedir() : tmpdir());
  const root = await mkdtemp(join(scratch, '.monitor-guide-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const cwd = join(root, 'queue-lab');
  // The guide's plugin is unsigned and this test is not about signing.
  const env = { PATH: process.env.PATH, HOME: root, TMPDIR: root, npm_config_offline: 'true', MINIPERF_ALLOW_UNSIGNED_PLUGINS: '1',
    npm_config_cache: process.env.npm_config_cache || join(homedir(), '.npm') };
  const cli = join(cwd, 'node_modules/@maxoperf/miniperf/dist/cli.js');
  const save = (name, data) => writeFile(join(cwd, name), data);
  function invoke(command, args, dir = cwd) {
    const result = spawnSync(command, args, { cwd: dir, env, encoding: 'utf8', timeout: 45000 });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return result.stdout.trim();
  }
  // Download nothing. Build and install the single public tarball from the checkout lock.
  invoke(process.execPath, ['scripts/locked-runtime.mjs', cwd], process.cwd());
  await assert.rejects(access(join(cwd, 'node_modules/@maxoperf/miniperf-sdk')), { code: 'ENOENT' });
  assert.match(setup, /^miniperf sdk scaffold lag-reader --monitor$/m);
  invoke(process.execPath, [cli, 'sdk', 'scaffold', 'lag-reader', '--monitor']);
  invoke(process.execPath, [cli, 'sdk', 'scaffold', 'typed-reader', '-monitor', '-typescript']);
  const typed = join(cwd, 'typed-reader');
  invoke(process.execPath, [resolve('node_modules/typescript/bin/tsc'), '-p', 'tsconfig.json',
    '--typeRoots', resolve('node_modules/@types')], typed);
  const ts = await readFile(join(typed, 'src/index.ts'), 'utf8');
  assert.match(ts, /from '@maxoperf\/miniperf\/sdk'/);
  const plugin = join(cwd, 'lag-reader');
  const manifest = JSON.parse(await readFile(join(plugin, 'package.json'), 'utf8'));
  assert.deepEqual(manifest.peerDependencies, { '@maxoperf/miniperf': '^0.1.1' });
  await save('queue.yaml', queue);
  await save('run.yaml', run);

  // Read only the literal printf data and supported commands. Never execute a shell fence.
  const data = setup.replace(/\\\n\s*/g, '');
  const [, header, row] = data.match(/^printf '%s\\n' '([^']+)' '([^']+)' > input\.jtl$/m);
  await save('input.jtl', header + '\n' + row + '\n');
  for (const [, value, file] of data.matchAll(/^printf '%s\\n' (\d+) > ((?:orders|returns)\.txt)$/gm)) {
    await save(file, value + '\n');
  }
  const archive = invoke('npm', ['pack', '--silent', '--ignore-scripts', '--pack-destination', cwd], plugin);
  assert.equal(archive, 'lag-reader-0.1.0.tgz');
  await rm(plugin, { recursive: true });
  invoke('npm', ['install', './' + archive, '--offline', '--ignore-scripts', '--no-audit', '--no-fund']);
  const check = 'sdk check node_modules/lag-reader/index.js --allow-monitor lag-reader:file';
  assert.equal(install.trim(), [
    'npm pack ./lag-reader',
    'npm install @maxoperf/miniperf ./lag-reader-0.1.0.tgz',
    'miniperf ' + check,
  ].join('\n'));
  for (const command of [check, check.replace('--allow-monitor', '-allow-monitor')]) {
    const output = invoke(process.execPath, [cli, ...command.split(' ')]);
    assert.match(output, /lag-reader:file/);
    assert.match(output, /Conformance passed/);
  }

  function execute(block, code) {
    const [, QUEUE, args, dir] = block.match(
      /^QUEUE=(orders|returns|unknown) miniperf ((?:-n )?--allow-unsigned-plugin (?:--allow-monitor lag-reader:file )?-o settings\.artifactsDir=(\w+) run\.yaml)\n/,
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
  assert.match(execute(orders.replace('QUEUE=orders', 'QUEUE=unknown').replace('artifactsDir=ok', 'artifactsDir=unknown'), 1).output,
    /Invalid monitor source factory or configuration/);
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
    const replay = spawnSync(process.execPath, [cli, 'monitor', 'replay', dir + '/monitor-replay.json'],
      { cwd, env, encoding: 'utf8', timeout: 15000 });
    assert.equal(replay.status, code, replay.stderr);
    assert.equal(JSON.parse(replay.stdout).gaps, lag === null ? 2 : 0);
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
