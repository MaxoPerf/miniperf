import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { loadPlugins } from '../dist/plugins.js';

const root = resolve('.');
async function fixture(t, manifest, body = '') {
  const dir = await mkdtemp(join(tmpdir(), 'miniperf-plugin-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const plugin = join(dir, 'plugin'); const project = join(dir, 'project');
  await mkdir(plugin); await mkdir(project);
  await writeFile(join(plugin, 'package.json'), JSON.stringify({name:'fixture-plugin', version:'1.2.3', type:'module', exports:'./index.js'}));
  await writeFile(join(plugin, 'index.js'), `export default { manifest: ${JSON.stringify(manifest)}, contributions: { executors: { worker: { create: () => ({ check: () => true }) } }, reporters: { output: {} }, panels: { overview: {} } } ${body} };`);
  execFileSync('npm', ['pack', '--silent', '--pack-destination', dir], {cwd:plugin, stdio:'pipe'});
  await writeFile(join(project, 'package.json'), JSON.stringify({name:'fixture-project', version:'1.0.0', private:true, type:'module'}));
  execFileSync('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', join(dir, 'fixture-plugin-1.2.3.tgz')], {cwd:project, stdio:'pipe'});
  return project;
}
const manifest = {id:'fixture', packageVersion:'1.2.3', sdkVersion:'^0.1.0', configSchema:{type:'object'}, hooks:['check'], sampleKinds:['request'], controls:[], capabilities:[]};

test('loads an independently packed project plugin with version and namespaced contributions', async t => {
  const project = await fixture(t, {...manifest, sdkVersion:'0.1.x'});
  const loaded = await loadPlugins({projectDir:project, packages:['fixture-plugin'], capabilities:[]});
  assert.deepEqual(loaded.resolved, [{package:'fixture-plugin', id:'fixture', version:'1.2.3', sdkVersion:'0.1.x'}]);
  assert.equal(loaded.registry.executors.get('fixture:worker').create({}, {}).check(), true);
  assert.ok(loaded.registry.reporters.has('fixture:output'));
  assert.ok(loaded.registry.panels.has('fixture:overview'));
});

test('rejects incompatible versions, unavailable capabilities and duplicate IDs', async t => {
  for (const [changes, options, expected] of [
    [{sdkVersion:'^1.0.0'}, {}, /SDK.*\^1\.0\.0/],
    [{capabilities:['network']}, {}, /network/],
    [{}, {packages:['fixture-plugin','fixture-plugin']}, /duplicate/i],
    [{packageVersion:'9.0.0'}, {}, /version/i],
    [{id:'bad:namespace'}, {}, /manifest/i],
  ]) {
    const project = await fixture(t, {...manifest, ...changes});
    await assert.rejects(loadPlugins({projectDir:project, packages:['fixture-plugin'], ...options}), expected);
  }
});

test('does not resolve unconfigured or path package inputs', async t => {
  const project = await fixture(t, manifest);
  assert.equal((await loadPlugins({projectDir:project, packages:[]})).registry.executors.size, 0);
  await assert.rejects(loadPlugins({projectDir:project, packages:['../plugin']}), /package name/i);
});

test('rejects malformed lifecycle contributions before running a plugin', async t => {
  const project = await fixture(t, manifest);
  const entry = join(project, 'node_modules', 'fixture-plugin', 'index.js');
  await writeFile(entry, `export default { manifest: ${JSON.stringify(manifest)}, contributions: { executors: { broken: {} } } };`);
  await assert.rejects(loadPlugins({projectDir:project, packages:['fixture-plugin']}), /broken.*create/i);
});

test('enforces plugin configuration schema at module creation and retains provenance', async t => {
  const project = await fixture(t, {...manifest, configSchema:{type:'object', required:['target'], properties:{target:{type:'string'}}, additionalProperties:false}});
  const {registry} = await loadPlugins({projectDir:project, packages:['fixture-plugin']});
  const executor = registry.executors.get('fixture:worker');
  assert.throws(() => executor.create({}, {provenance:{source:'config.yml', path:'execution'}}), /config.yml:execution.*target/);
  assert.equal(executor.create({target:'https://example.test'}, {provenance:{source:'config.yml', path:'execution'}}).check(), true);
});

test('scaffolds, packs and checks an independently installed extension', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'miniperf-scaffold-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  execFileSync('npm', ['pack', '--silent', '--pack-destination', dir], {cwd:join(root,'packages/sdk'), stdio:'pipe'});
  const sdk = join(dir, 'maxoperf-miniperf-sdk-0.1.0.tgz');
  const plugin = join(dir, 'hello-extension');
  execFileSync('node', [join(root,'packages/sdk/bin/miniperf-sdk.mjs'), 'scaffold', plugin], {stdio:'pipe'});
  execFileSync('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--no-save', sdk], {cwd:plugin, stdio:'pipe'});
  execFileSync('npm', ['pack', '--silent', '--pack-destination', dir], {cwd:plugin, stdio:'pipe'});
  const project = join(dir,'consumer'); await mkdir(project);
  await writeFile(join(project,'package.json'), JSON.stringify({name:'consumer',version:'1.0.0',private:true,type:'module'}));
  execFileSync('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', sdk, join(dir,'hello-extension-0.1.0.tgz')], {cwd:project, stdio:'pipe'});
  const result = execFileSync('node', [join(project,'node_modules/@maxoperf/miniperf-sdk/bin/miniperf-sdk.mjs'), 'check', join(project,'node_modules/hello-extension/index.js')], {cwd:project, encoding:'utf8'});
  assert.match(result, /conformance passed/i);
  const loaded = await loadPlugins({projectDir:project, packages:['hello-extension']});
  assert.ok(loaded.registry.executors.has('hello-extension:hello'));
});
