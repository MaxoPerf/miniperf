// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { loadPlugins } from '../dist/plugins.js';

// The fixture plugins are unsigned and these tests are not about signing. Each test file runs in its own process.
process.env.MINIPERF_ALLOW_UNSIGNED_PLUGINS='1';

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

// feature: pluginContributions/reporters pluginContributions/panels
test('loads an independently packed project plugin with version and namespaced contributions', async t => {
  const project = await fixture(t, {...manifest, sdkVersion:'0.1.x'});
  const loaded = await loadPlugins({projectDir:project, packages:['fixture-plugin'], capabilities:[]});
  assert.deepEqual(loaded.resolved, [{package:'fixture-plugin', id:'fixture', version:'1.2.3', sdkVersion:'0.1.x', optionalCapabilities:{granted:[], unavailable:[]}}]);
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
  // Only the built-in plugin is there; the installed package is not loaded because nothing names it.
  const unconfigured = await loadPlugins({projectDir:project, packages:[]});
  assert.deepEqual([...unconfigured.registry.executors.keys()].filter(key => !key.startsWith('miniperf:')), []);
  assert.deepEqual(unconfigured.resolved, []);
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

test('loads deprecated 0.1.0 contribution kinds with a warning and ignores them', async t => {
  const project = await fixture(t, manifest);
  const entry = join(project, 'node_modules', 'fixture-plugin', 'index.js');
  const original = await readFile(entry, 'utf8');
  for (const [index, kind] of ['generators', 'converters', 'providers'].entries()) {
    const file = entry.replace('index.js', `unused-${index}.js`);
    await writeFile(file, original.replace('panels: { overview: {} }', `${kind}: { spare: { create() {} } }`));
    await writeFile(join(project, 'node_modules', 'fixture-plugin', 'package.json'),
      JSON.stringify({name:'fixture-plugin', version:'1.2.3', type:'module', exports:`./unused-${index}.js`}));
    const warnings = [];
    const onWarning = w => warnings.push(w);
    process.on('warning', onWarning);
    const loaded = await loadPlugins({projectDir:project, packages:['fixture-plugin']});
    await new Promise(r => setImmediate(r));
    process.off('warning', onWarning);
    assert.ok(warnings.some(w => w.code === 'MINIPERF_PLUGIN_DEPRECATED_KIND' && w.message.includes(kind)));
    assert.ok(!(kind in loaded.registry));
  }
});

// Each role receives host-added keys next to the plugin's options; the schema must only judge the options.
test('validates the plugin options of every role, not the host-built argument', async t => {
  const schema = {type:'object', required:['target'], properties:{target:{type:'string'}}, additionalProperties:false};
  const project = await fixture(t, {...manifest, configSchema:schema});
  const entry = join(project, 'node_modules', 'fixture-plugin', 'index.js');
  const make = '{ create: () => ({ check: () => true }) }';
  await writeFile(entry, `export default { manifest: ${JSON.stringify({...manifest, configSchema:schema})}, contributions: { executors: { w: ${make} }, services: { s: ${make} }, provisioners: { p: ${make} }, aggregators: { a: ${make} }, listeners: { l: ${make} }, readers: { r: ${make} } } };`);
  const {registry} = await loadPlugins({projectDir:project, packages:['fixture-plugin']});
  const ok = {target:'x'};
  const cases = {
    executors: {w: [{...ok, scenario:{}, scenarioId:'a', scenarioName:'a', moduleSettings:{}, projectDir:'.', artifactsDir:'.', captureErrorBodies:false, runId:'r', executor:'fixture:w'}, {scenario:{}}]},
    services: {s: [{...ok, module:'fixture:s', 'run-at':'local', criteria:[]}, {module:'fixture:s'}]},
    provisioners: {p: [{plan:{}, config:{modules:{'fixture:p':ok}}}, {plan:{}, config:{modules:{}}}]},
    aggregators: {a: [{...ok, class:'fixture:a'}, {class:'fixture:a'}]},
    listeners: {l: [{...ok, class:'fixture:l'}, {class:'fixture:l'}]},
    readers: {r: [{...ok, 'data-file':'/x'}, {'data-file':'/x'}]},
  };
  for (const [kind, roles] of Object.entries(cases)) for (const [id, [good, bad]] of Object.entries(roles)) {
    const item = registry[kind].get(`fixture:${id}`);
    assert.equal(item.create(good, {}).check(), true, `${kind} accepts host keys`);
    assert.throws(() => item.create(bad, {}), /target/, `${kind} still rejects missing options`);
  }
  // Executor options may also come from modules[...] settings.
  assert.equal(registry.executors.get('fixture:w').create({scenario:{}, moduleSettings:ok}, {}).check(), true);
});

test('a sample consumer with its own schema is checked against it and not against the manifest schema', async t => {
  const project = await fixture(t, {...manifest, configSchema:{type:'object', required:['dir']}});
  const make = `{ schema: {type:'object', required:['file'], additionalProperties:false, properties:{file:{type:'string'}}}, create: () => ({ check: () => true }) }`;
  await writeFile(join(project, 'node_modules', 'fixture-plugin', 'index.js'),
    `export default { manifest: ${JSON.stringify({...manifest, configSchema:{type:'object', required:['dir']}})}, contributions: { listeners: { l: ${make} }, aggregators: { a: ${make} } } };`);
  const {registry} = await loadPlugins({projectDir:project, packages:['fixture-plugin']});
  for (const [kind, id] of [['listeners','fixture:l'], ['aggregators','fixture:a']]) {
    const item = registry[kind].get(id);
    assert.equal(item.create({file:'x', class:id}, {}).check(), true, kind);
    assert.throws(() => item.create({fiel:'x', class:id}, {}), /Invalid configuration for fixture:/, kind);
  }
});

test('optional capabilities are negotiated: granted, unavailable, or refused when required', async t => {
  const optional = await fixture(t, {...manifest, optionalCapabilities:['reporter:lifecycle','absent:thing']});
  const both = await loadPlugins({projectDir:optional, packages:['fixture-plugin'], capabilities:['reporter:lifecycle']});
  assert.deepEqual(both.resolved[0].optionalCapabilities, {granted:['reporter:lifecycle'], unavailable:['absent:thing']});
  const none = await loadPlugins({projectDir:optional, packages:['fixture-plugin'], capabilities:[]});
  assert.deepEqual(none.resolved[0].optionalCapabilities, {granted:[], unavailable:['reporter:lifecycle','absent:thing']});
  const required = await fixture(t, {...manifest, capabilities:['reporter:lifecycle']});
  await assert.rejects(loadPlugins({projectDir:required, packages:['fixture-plugin'], capabilities:[]}), /requires unavailable capabilities: reporter:lifecycle/);
  const bad = await fixture(t, {...manifest, optionalCapabilities:'reporter:lifecycle'});
  await assert.rejects(loadPlugins({projectDir:bad, packages:['fixture-plugin'], capabilities:[]}), /Invalid manifest/);
});
