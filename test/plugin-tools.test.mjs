// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, fork, spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
// feature: commands/tool pluginContributions/tools pluginContributions/installers
test('packed CLI selects external installers in YAML and invokes namespaced commands with exact arguments', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'miniperf-tool-consumer-'));
  t.after(() => rm(temp, {recursive:true, force:true}));
  const project = join(temp, 'project');
  await mkdir(project);
  await writeFile(join(project, 'package.json'), '{"name":"example-consumer","version":"1.0.0","private":true}');
  const npm = (args, cwd) => execFileSync('npm', args, {cwd, encoding:'utf8', stdio:['ignore','pipe','pipe']});
  const archives = [root, join(root, 'packages/sdk'), join(root, 'test/fixtures/tool-plugin')].map(cwd => {
    const [archive] = JSON.parse(npm(['pack','--json','--ignore-scripts','--pack-destination',temp], cwd));
    return join(temp, archive.filename);
  });
  npm(['install','--prefer-offline','--ignore-scripts','--no-fund','--no-audit',...archives], project);
  const bin = join(project, 'node_modules','.bin');
  // The fixture package is unsigned and this test is not about signing, so opt in for the spawned CLI only.
  const env = {PATH:process.env.PATH, MINIPERF_ALLOW_UNSIGNED_PLUGINS:'1'};
  const run = (binary, args, cwd = project) => spawnSync(process.execPath, [join(bin, binary), ...args], {
    cwd, env, encoding:'utf8', timeout:15000, stdio:['ignore','pipe','pipe'],
  });
  const result = (proc, expected) => {
    if (proc.error) throw proc.error;
    assert.equal(proc.status, expected, proc.stdout + proc.stderr);
    return proc.stdout + proc.stderr;
  };

  const cfg = join(project, 'install.yml');
  const install = async ({offline = false, version = '1.0.0', packages = ['fixture-local-tools']} = {}) => {
    await writeFile(cfg, `settings:
  artifacts-dir: ${JSON.stringify(join(temp,'artifacts'))}
  plugins: ${JSON.stringify(packages)}
modules:
  install-checker:
    include: ["fixture:helper", "fixture:excluded"]
    exclude: ["fixture:excluded"]
    offline: ${offline}
  fixture:helper: {version: ${JSON.stringify(version)}}
services: [install-checker]
`);
    return run('miniperf', ['-n', cfg], temp);
  };
  const helper = join(project, 'installed-helper.cjs');
  assert.match(result(await install({packages:[]}), 1), /Tool checks failed: fixture:helper/);
  assert.match(result(await install({version:'other'}), 1), /Invalid configuration for fixture:helper.*modules\.fixture:helper/);
  assert.match(result(await install({offline:true}), 1), /offline cache missing or corrupt/);
  await assert.rejects(stat(helper), {code:'ENOENT'});
  assert.match(result(await install(), 0), /fixture helper 1\.0\.0/);
  const original = await stat(helper);
  assert.match(result(await install({offline:true}), 0), /fixture helper 1\.0\.0/);
  assert.equal((await stat(helper)).mtimeMs, original.mtimeMs);

  const valid = join(project, 'valid.json');
  await writeFile(valid, JSON.stringify({version:'1.0.0'}));
  const checked = result(run('miniperf-sdk', ['check','node_modules/fixture-local-tools/index.js','--valid',valid]), 0);
  assert.match(checked, /fixture:helper provides install\(\)/);
  assert.match(checked, /fixture:echo provides run\(\)/);
  const tool = (...args) => run('miniperf', ['tool','--offline','--plugin','fixture-local-tools', ...args]);
  const args = ['--plugin','--help', 'space inside', '', 'x;$example', '--'];
  const alternate = run('miniperf', ['tool','-offline','-plugin','fixture-local-tools','fixture:echo','-offline','-help','--plugin']);
  result(alternate,7);
  assert.deepEqual(JSON.parse(alternate.stdout),['-offline','-help','--plugin']);
  const command = tool('fixture:echo','--',...args);
  result(command, 7);
  assert.deepEqual(JSON.parse(command.stdout), args);
  assert.equal(command.stderr.trim(), 'fixture diagnostic');
  assert.match(result(tool('fixture:invalid'), 1), /integer exit code from 0 to 255/);
  assert.match(result(tool('fixture:failed'), 1), /reported failure/);
  assert.match(result(tool('fixture:missing'), 2), /No command tool registered/);
  assert.match(result(run('miniperf',['tool','fixture:echo']), 2), /--plugin PACKAGE/);
  const child = fork(join(bin, 'miniperf'), ['tool','--plugin','fixture-local-tools','fixture:wait'], {
    cwd:project, env, execArgv:[], silent:true,
  });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
  const [ready] = await once(child, 'message', {signal:AbortSignal.timeout(10000)});
  assert.equal(ready, 'ready');
  const closed = once(child, 'close', {signal:AbortSignal.timeout(10000)});
  child.kill('SIGTERM');
  assert.deepEqual(await closed, [143, null]);

  await writeFile(helper, 'process.exitCode = 99;');
  assert.match(result(await install({offline:true}), 1), /offline cache missing or corrupt/);

  const entry = join(project, 'node_modules','fixture-local-tools','index.js');
  const source = await readFile(entry, 'utf8');
  for (const [hook, broken, error] of [
    ['async install(config, context)', 'async incomplete(config, context)', /fixture:helper requires install\(\)/],
    ['echo: {run(args, context)', 'echo: {incomplete(args, context)', /fixture:echo requires run\(\)/],
  ]) {
    await writeFile(entry, source.replace(hook, broken));
    assert.match(result(tool('fixture:echo'), 1), error);
  }
});
