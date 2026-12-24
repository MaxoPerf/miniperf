// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { areas } from '../scripts/features.mjs';

// Every packable example extension is packed, installed into an empty external project and loaded by name.
const examples = ['extensions/extension/plugin', 'extensions/reporter-panel-hook', 'extensions/browser-provider', 'ai/inference-provider',
  'integrations/mcp-result-tools', 'extensions/secret-provider', 'extensions/shared-state-provider', 'extensions/reader-plugin', 'extensions/pipeline-plugin'];

const shown = {
  'extensions/extension/plugin': 'examples/extensions/extension/verify.test.mjs', 'extensions/reporter-panel-hook': 'examples/extensions/reporter-panel-hook/verify.test.mjs',
  'extensions/browser-provider': 'examples/extensions/browser-provider/verify.test.mjs', 'ai/inference-provider': 'test/inference-example.test.mjs',
  'integrations/mcp-result-tools': 'test/mcp-plugins.test.mjs', 'extensions/secret-provider': 'examples/extensions/secret-provider/verify.test.mjs',
  'extensions/shared-state-provider': 'examples/extensions/shared-state-provider/verify.test.mjs', 'extensions/reader-plugin': 'examples/extensions/reader-plugin/verify.test.mjs',
  'extensions/pipeline-plugin': 'examples/extensions/pipeline-plugin/verify.test.mjs',
};

test('every extension kind has a packed example with a behaviour test', async () => {
  const { pluginContributions } = await areas();
  const contributed = new Set();
  for (const dir of examples) {
    assert.ok(existsSync(shown[dir]), dir + ': no behaviour test');
    const manifest = JSON.parse(readFileSync(join('examples', dir, 'package.json'), 'utf8'));
    const entry = typeof manifest.exports === 'string' ? manifest.exports : manifest.main;
    const plugin = (await import(pathToFileURL(resolve('examples', dir, entry ?? 'index.mjs')))).default;
    for (const [kind, entries] of Object.entries(plugin.contributions)) if (Object.keys(entries).length) contributed.add(kind);
  }
  assert.deepEqual(pluginContributions.filter(kind => !contributed.has(kind)), []);
});

test('each packed example extension installs into a clean project and exposes its contributions', () => {
  const work = mkdtempSync(join(tmpdir(), 'mp-pack-'));
  try {
    const project = join(work, 'project');
    assert.equal(spawnSync('mkdir', [project]).status, 0);
    writeFileSync(join(project, 'package.json'), '{"name":"external-project","private":true,"type":"module"}');
    const names = [];
    for (const dir of examples) {
      const source = resolve('examples', dir);
      const pack = spawnSync('npm', ['pack', '--silent', '--pack-destination', work], { cwd: source, encoding: 'utf8' });
      assert.equal(pack.status, 0, dir + ': ' + pack.stderr);
      const tarball = join(work, pack.stdout.trim().split('\n').pop());
      assert.ok(existsSync(tarball), dir + ': tarball missing');
      const manifest = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
      assert.ok(manifest.peerDependencies?.['@maxoperf/miniperf'], dir + ' must declare the host as a peer dependency');
      assert.ok(!manifest.dependencies?.['@maxoperf/miniperf'], dir + ' must not bundle the host');
      const install = spawnSync('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts', '--legacy-peer-deps', tarball],
        { cwd: project, encoding: 'utf8' });
      assert.equal(install.status, 0, dir + ': ' + install.stderr);
      names.push(manifest.name);
    }
    for (const name of names) {
      const entry = join(project, 'node_modules', name);
      assert.ok(existsSync(entry), name + ' not installed');
      const pkg = JSON.parse(readFileSync(join(entry, 'package.json'), 'utf8'));
      assert.ok(pkg.exports || pkg.main, name + ' has no entry point');
      const mod = spawnSync(process.execPath, ['--input-type=module', '-e',
        `const m=(await import(${JSON.stringify(name)})).default; if(!m||typeof m.contributions!=='object')process.exit(3); console.log(Object.keys(m.contributions).join(','))`],
        { cwd: project, encoding: 'utf8' });
      assert.equal(mod.status, 0, name + ': ' + mod.stderr);
      assert.ok(mod.stdout.trim().length > 0, name + ' contributes nothing');
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
