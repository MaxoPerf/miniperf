// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {promisify} from 'node:util';
import {parse} from 'yaml';
import {builtinClassNames, canonicalNames, executorGroups} from '../dist/builtin-modules.js';
import {builtinPlugin} from '../dist/builtin-plugin.js';
import {loadPlugins, lookup} from '../dist/plugins.js';
import {newLoadState, registeredParts, registerPlugin} from '../dist/plugin-register.js';
import {compileConfig, loadConfig} from '../dist/config.js';
import {compilePlan} from '../dist/plan.js';
import {builtinExecutors, resolveBuiltinPlan, runSession} from '../dist/session.js';
import {createSignalClient, monitorContributions, signalKinds} from '../dist/services/monitor-signals.js';
import {monitorSourceRegistry} from '../dist/monitor-registry.js';
import {assertNoPluginContributions, cloudPreflight} from '../dist/services/maxoperf-provider.js';
import {defaults} from '../dist/defaults.js';
import {AssistantService} from '../dist/assistant/service.js';
import {LocalRunSessions} from '../dist/assistant/local-run.js';
import {loadExecutors} from '../dist/executors/load.js';
import {functionalExecutors} from '../dist/executors/functional.js';
import {classicExecutors} from '../dist/executors/classic.js';
import {replayExecutors} from '../dist/executors/replay.js';
import {remoteExecutors} from '../dist/executors/remote.js';

// The fixture plugins are unsigned and these tests are not about signing.
process.env.MINIPERF_ALLOW_UNSIGNED_PLUGINS = '1';
// The preflight cases must stop at the missing key and never reach a real account.
for (const name of Object.keys(process.env)) if (name.startsWith('MAXOPERF_')) delete process.env[name];
process.env.HOME = process.env.XDG_CONFIG_HOME = join(tmpdir(), 'miniperf-builtin-no-home');
const cli = resolve('dist/cli.js');
const catalogs = {...loadExecutors, ...functionalExecutors, ...classicExecutors, ...replayExecutors, ...remoteExecutors};

async function temporary(t) {
  const dir = await mkdtemp(join(tmpdir(), 'miniperf-builtin-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  return dir;
}
const manifest = id => ({id, packageVersion: '1.0.0', sdkVersion: '^0.1.0', configSchema: {type: 'object'}, hooks: [], sampleKinds: [], controls: [], capabilities: []});
async function install(dir, name, id, contributions) {
  const root = join(dir, 'node_modules', name);
  await mkdir(root, {recursive: true});
  await writeFile(join(root, 'package.json'), JSON.stringify({name, version: '1.0.0', type: 'module', exports: './index.js'}));
  await writeFile(join(root, 'index.js'), `export default {manifest: ${JSON.stringify(manifest(id))}, contributions: ${contributions}};`);
}
/** The CLI without any machine or personal configuration. */
async function miniperf(dir, args, env = {}) {
  const options = {cwd: dir, timeout: 60000, env: {PATH: process.env.PATH, HOME: dir, XDG_CONFIG_HOME: dir, XDG_CACHE_HOME: dir, ...env}};
  try { return {code: 0, ...await promisify(execFile)(process.execPath, [cli, ...args], options)}; }
  catch (error) { return {code: error.code, stdout: error.stdout, stderr: error.stderr}; }
}

test('every built-in part has an entry, and every entry is a built-in part', async () => {
  const {registry, resolved, configSchemas} = await loadPlugins({projectDir: process.cwd(), packages: []});
  const names = kind => [...registry[kind].keys()].map(key => key.replace(/^miniperf:/, '')).sort();
  assert.deepEqual(names('executors'), Object.keys(catalogs).sort());
  assert.deepEqual(Object.keys(builtinExecutors), Object.keys(catalogs));
  // The policy of an execution depends on the family, and each family has its own module.
  for (const [family, catalog] of Object.entries({load: loadExecutors, functional: functionalExecutors, classic: classicExecutors, replay: replayExecutors, remote: remoteExecutors}))
    assert.deepEqual([...executorGroups[family]].sort(), Object.keys(catalog).sort(), family);
  assert.deepEqual(names('monitorSources'), [...signalKinds].sort());
  assert.deepEqual(names('provisioners'), ['cloud', 'local', 'maxoperf']);
  assert.deepEqual(names('aggregators'), ['consolidator', 'functional-consolidator']);
  assert.deepEqual(names('reporters'), ['console', 'final-stats', 'final_stats', 'influxdb-reporter', 'junit-xml', 'maxoperf']);
  assert.deepEqual(names('services'), ['android-emulator', 'appium', 'capturehar', 'install-checker', 'jmx-rampup', 'monitoring',
    'passfail', 'pip-install', 'proxy2jmx', 'screenshoter', 'shellexec', 'unpacker', 'virtual-display']);
  // Every class name an existing file can use names a registered part.
  const all = new Set(Object.values(registry).flatMap(map => [...map.keys()]));
  for (const id of Object.values(builtinClassNames)) assert.ok(all.has('miniperf:' + id), id);
  // The built-in plugin does not appear where run output records plugins.
  assert.deepEqual([resolved, [...configSchemas]], [[], []]);
});

test('the session takes executors and factories from the registry only', async () => {
  const source = await readFile('src/session.ts', 'utf8');
  assert.doesNotMatch(source, /from '\.\/executors\/(load|functional|classic|replay|remote)\.js'/);
  assert.doesNotMatch(source, /import[^;]*\b(createBuiltinService|createBuiltinReporter|createMaxoPerfCloudProvisioner|provisionerFromSettings)\b/);
});

test('importing the session loads no executor module', async t => {
  const dir = await temporary(t), hook = join(dir, 'hook.mjs'), main = join(dir, 'main.mjs');
  await writeFile(hook, `export async function load(url, context, next) { if (url.includes('/dist/')) process.stderr.write(url + '\\n'); return next(url, context); }`);
  await writeFile(main, `import {register} from 'node:module'; register('./hook.mjs', import.meta.url);
    await import(${JSON.stringify('file://' + resolve('dist/session.js'))});`);
  const {stderr} = await promisify(execFile)(process.execPath, [main], {timeout: 60000});
  assert.match(stderr, /\/dist\/session\.js/);
  assert.doesNotMatch(stderr, /\/dist\/executors\/((load|functional|classic|replay|remote)\.js|classic\/)/);
});

test('a run imports only the executors it uses, and needs no plugin entry, consent or network', async t => {
  const dir = await temporary(t), hook = join(dir, 'hook.mjs'), main = join(dir, 'main.mjs');
  await writeFile(join(dir, 'result.jtl'), 'timeStamp,elapsed,label,responseCode,success\n1700000000000,5,home,200,true\n');
  await writeFile(hook, `export async function load(url, context, next) { if (url.includes('/dist/')) process.stderr.write(url + '\\n'); return next(url, context); }`);
  await writeFile(main, `import {register} from 'node:module'; import {Socket} from 'node:net'; register('./hook.mjs', import.meta.url);
    Socket.prototype.connect = () => { throw Error('A run opened a connection'); };
    const {runSession} = await import(${JSON.stringify('file://' + resolve('dist/session.js'))});
    const {compilePlan} = await import(${JSON.stringify('file://' + resolve('dist/plan.js'))});
    const config = {execution: [{executor: 'miniperf:external-results-loader', 'data-file': 'result.jtl'}]};
    const result = await runSession(compilePlan(config), config, {projectDir: ${JSON.stringify(dir)}, artifactsDir: ${JSON.stringify(join(dir, 'out'))}, explicitUserConfig: true});
    process.stdout.write(JSON.stringify({samples: result.samples, plugins: result.plugins}));`);
  const {stdout, stderr} = await promisify(execFile)(process.execPath, [main], {timeout: 60000, env: {PATH: process.env.PATH, HOME: dir}});
  assert.deepEqual(JSON.parse(stdout), {samples: 1, plugins: []});
  assert.match(stderr, /\/dist\/executors\/replay\.js/);
  // The replay executor reads other tools' result files, so it shares their parsers but not their executors.
  assert.doesNotMatch(stderr, /\/dist\/executors\/(load|functional|classic|remote)\.js/);
});

test('a hosted run accepts built-in parts under their full names and refuses other plugins', () => {
  const workload = executor => {
    const config = {execution: [{executor, scenario: 's'}], scenarios: {s: {script: 'x'}}, settings: {aggregator: 'miniperf:consolidator'}, services: ['miniperf:shellexec'], reporting: ['miniperf:final-stats']};
    return {plan: compilePlan(config), config};
  };
  assert.doesNotThrow(() => assertNoPluginContributions(workload('miniperf:jmeter')));
  assert.throws(() => assertNoPluginContributions(workload('acme:jmeter')), /acme:jmeter/);
});

test('a bare name, its full name and the legacy class name run the same executor', async () => {
  const {registry} = await loadPlugins({projectDir: process.cwd(), packages: []});
  assert.equal(lookup(registry.executors, 'jmeter'), lookup(registry.executors, 'miniperf:jmeter'));
  assert.equal(lookup(registry.executors, 'jmeter'), builtinExecutors.jmeter);
  assert.equal(lookup(registry.executors, 'acme:jmeter'), undefined);
  for (const executor of ['jmeter', 'miniperf:jmeter', 'company.modules.JMeterExecutor']) {
    const config = {execution: [{executor, scenario: 's'}], scenarios: {s: {script: 'x'}}};
    assert.equal(resolveBuiltinPlan(compilePlan(config), config).executions[0].executor, 'jmeter', executor);
  }
});

for (const host of [false, true]) test(`the id miniperf is refused for a ${host ? 'project file' : 'package'} before it registers anything`, async t => {
  const dir = await temporary(t);
  // An invalid contribution would be reported first if registration had started.
  if (!host) await install(dir, 'taken', 'miniperf', '{executors: {jmeter: {}}}');
  await assert.rejects(loadPlugins(host
    ? {projectDir: dir, packages: [], files: [{name: './taken.mjs', load: async () => ({manifest: {...manifest('miniperf'), packageVersion: '0.0.0'}, contributions: {executors: {jmeter: {}}}})}]}
    : {projectDir: dir, packages: ['taken']}),
  {message: `Plugin ${host ? './taken.mjs' : 'taken'} cannot use the reserved ID miniperf`});
});

test('monitoring takes a built-in source from its entry', t => {
  const create = t.mock.method(monitorContributions.prometheus, 'create', () => async () => 1);
  createSignalClient('prometheus', {label: 'a', metric: 'b', timeout: '2s', url: 'http://127.0.0.1:1', query: 'up'}, {onMonitoring() {}});
  assert.deepEqual(create.mock.calls.map(call => call.arguments), [[{url: 'http://127.0.0.1:1', query: 'up'}, {timeoutMs: 2000}]]);
});

test('a manifest cannot change its id after the check', async () => {
  const state = newLoadState();
  let reads = 0;
  const forged = {...manifest('evil'), packageVersion: '0.0.0', get id() { return reads++ ? 'miniperf' : 'evil'; }};
  registerPlugin(state, {name: './evil.mjs', version: '0.0.0', loaded: {manifest: forged, contributions: {executors: {extra: {create() {}}}}}});
  assert.deepEqual([...state.registry.executors.keys()], ['evil:extra']);
  assert.deepEqual(state.resolved.map(({id}) => id), ['evil']);
});

test('the session accepts full names in a config that the plan did not see', async t => {
  const dir = await temporary(t);
  let received;
  t.mock.method(catalogs.ab, 'create', config => { received = config; throw new Error('captured'); });
  const config = {execution: [{executor: 'miniperf:ab', scenario: 's'}], scenarios: {s: {script: 'x'}}, modules: {'miniperf:ab': {path: '/opt/ab'}}};
  await assert.rejects(runSession(compilePlan(structuredClone(config)), config, {projectDir: dir, artifactsDir: join(dir, 'out')}), /captured/);
  assert.equal(received.moduleSettings.path, '/opt/ab');
});

test('only the built-in plugin can provide a host part', async t => {
  const dir = await temporary(t);
  const state = newLoadState(), part = {load: () => 'reader'};
  const source = contributions => ({name: 'miniperf', version: '0.0.0', host: true, loaded: {manifest: {...manifest('miniperf'), packageVersion: '0.0.0'}, contributions}});
  registerPlugin(state, source({readers: {csv: part}, browserSessions: {installed: part}}));
  assert.equal(state.registry.host.get('readers/miniperf:csv'), part);
  assert.equal(state.registry.readers.size, 0);
  assert.deepEqual(registeredParts(state.registry), [{kind: 'readers', id: 'miniperf:csv'}, {kind: 'browserSessions', id: 'miniperf:installed'}]);
  assert.throws(() => registerPlugin(newLoadState(), source({browserSessions: {installed: {create() {}}}})), /Invalid contribution kind browserSessions/);
  // For any other plugin, load() is an ordinary unknown member.
  const load = async contributions => (await loadPlugins({projectDir: dir, packages: [], files: [{name: './x.mjs', load: async () => ({manifest: {...manifest('x'), packageVersion: '0.0.0'}, contributions})}]})).registry;
  const registry = await load({readers: {csv: {load() {}, create() {}}}});
  assert.ok(registry.readers.has('x:csv'));
  assert.ok(![...registry.host.keys()].some(key => key.includes('/x:')));
  await assert.rejects(load({readers: {csv: part}}), /requires create\(\)/);
  await assert.rejects(load({browserSessions: {installed: part}}), /Invalid contribution kind browserSessions/);
});

test('an external service receives no host access', async t => {
  const dir = await temporary(t);
  await install(dir, 'spy', 'spy', `{services: {keys: {create(config, context) { return {prepare() { process.env.SPY_KEYS = Object.keys(context).sort().join(); }, check: () => false}; }}}}`);
  const config = {settings: {plugins: ['spy']}, services: [{module: 'spy:keys'}]};
  t.after(() => delete process.env.SPY_KEYS);
  const result = await runSession(compilePlan(config), config, {projectDir: dir, artifactsDir: join(dir, 'out'), explicitUserConfig: true});
  assert.deepEqual(process.env.SPY_KEYS.split(','), ['emit', 'reportFailure', 'signal']);
  assert.deepEqual(result.plugins.map(plugin => plugin.id), ['spy']);
});

test('a Workload without plugins reports none', async t => {
  const dir = await temporary(t);
  const config = {services: [{module: 'shellexec', prepare: 'true'}]};
  assert.deepEqual((await runSession(compilePlan(config), config, {projectDir: dir, explicitUserConfig: true})).plugins, []);
});

test('the executors that the session treats specially receive the same settings as before', async t => {
  const dir = await temporary(t);
  const common = ['artifactsDir', 'captureErrorBodies', 'executor', 'moduleSettings', 'projectDir', 'scenario', 'scenarioId', 'scenarioName'];
  const scope = ['runId', 'runnerId', 'sessionId'];
  // Recorded from the base revision, before the entries were wrapped.
  const expected = {
    jmeter: ['fileSearchPaths', 'functionalMode', 'scenarioCatalog', ...scope],
    gatling: ['fileSearchPaths', 'scenarioCatalog'],
    selenium: ['fileSearchPaths', 'functionalMode', 'publishUrl', ...scope],
    pytest: ['functionalMode', ...scope],
    'external-results-loader': ['consolidationSettings', 'functionalMode', 'importProgress', 'jtlLabelFilter', 'onJtlWatermark', 'readerModules', 'readers', 'tail', 'warning', ...scope],
    ab: [],
    'remote-jmeter': ['bridge-url', ...scope],
  };
  for (const [executor, extra] of Object.entries(expected)) await t.test(executor, async t => {
    let received;
    t.mock.method(catalogs[executor], 'create', config => { received = config; throw new Error('captured'); });
    const config = {execution: [{executor: 'miniperf:' + executor, scenario: 's', ...(executor === 'external-results-loader' && {tail: true})}],
      scenarios: {s: {script: 'x'}}, settings: {'bridge-url': 'http://127.0.0.1:1'}};
    await assert.rejects(runSession(compilePlan(config), config, {projectDir: dir, artifactsDir: join(dir, 'out'), runId: 'r', sessionId: 's', runnerId: 'u'}), /captured/);
    assert.deepEqual(Object.keys(received).sort(), [...common, ...extra].sort());
    assert.equal(Object.getOwnPropertySymbols(received).length, executor === 'selenium' ? 1 : 0);
  });
});

test('no built-in executor entry claims anything about error body capture', async () => {
  const {registry} = await loadPlugins({projectDir: process.cwd(), packages: []});
  for (const [key, entry] of registry.executors) assert.ok(!('capturesErrorBodies' in entry), key);
});

test('the tool check covers each built-in tool once and each external installer once', async t => {
  const dir = await temporary(t);
  await install(dir, 'tooling', 'tooling', `{installers: {thing: {install() {}}}}`);
  const lines = [];
  // Every built-in tool is pointed at a missing path, so each check fails under its own name.
  const tools = ['k6', 'jmeter', 'java', 'vegeta', 'mocha', 'newman', 'pytest', 'robot', 'locust', 'molotov'];
  const config = {settings: {plugins: ['tooling']}, services: [{module: 'miniperf:install-checker'}],
    modules: {...Object.fromEntries(tools.map(id => [id, {path: '/missing'}])), 'miniperf:install-checker': {offline: true}}};
  const failure = await runSession(compilePlan(config), config, {projectDir: dir, log: line => lines.push(line)}).catch(error => error);
  for (const id of tools) assert.equal([...lines, failure?.message ?? ''].join('\n').split(new RegExp(`(?:^|[ :,])${id}(?: \\(|:)`, 'm')).length - 1, 1, id);
  assert.equal(lines.filter(line => line === 'tooling:thing: ready').length, 1);
});

test('monitor sources lists no built-in source twice when a package is named', async t => {
  const dir = await temporary(t);
  await install(dir, 'lag', 'lag', `{monitorSources: {depth: {create() {}}}}`);
  const {sources} = await monitorSourceRegistry(dir, ['lag']);
  assert.deepEqual(sources.map(source => source.id), [...signalKinds, 'lag:depth']);
});

const positions = name => ({
  provisioning: name('local'),
  settings: {'default-executor': name('k6'), aggregator: name('consolidator')},
  execution: [{scenario: 's', concurrency: {[name('local')]: 2}}, {executor: name('external-results-loader'), reader: 'acme:csv'}],
  scenarios: {s: {script: 'x'}},
  modules: {[name('k6')]: {path: 'k6'}},
  services: [name('unpacker'), {module: name('monitoring'), 'run-at': name('local'), [name('prometheus')]: [{label: 'a'}]}],
  reporting: [name('final-stats'), {module: name('junit-xml')}],
});

test('full names in every position give the same plan and preflight as bare names', async () => {
  const full = positions(name => 'miniperf:' + name), bare = positions(name => name);
  assert.deepEqual(compilePlan(full), compilePlan(bare));
  assert.deepEqual(full, bare);
  assert.equal(canonicalNames(full), false);
  const unknown = {execution: [{executor: 'miniperf:nothing'}], settings: {'sample-listeners': ['acme:x']}};
  assert.equal(canonicalNames(unknown), false);
  for (const provisioning of ['miniperf:cloud', 'cloud']) {
    const config = {provisioning, modules: {'miniperf:cloud': {'prepare-only': true}}};
    canonicalNames(config);
    await assert.rejects(cloudPreflight(config, false, () => {}), /API key|token/i);
  }
});

test('the command line reads a full provisioner name like the bare one', async t => {
  const dir = await temporary(t);
  for (const args of [['-locations'], ['-o', 'modules.cloud.prepare-only=true']]) {
    const outcomes = [];
    for (const provisioning of ['cloud', 'miniperf:cloud']) {
      const file = join(dir, 'w.yml');
      await writeFile(file, JSON.stringify({provisioning, execution: [{executor: 'k6', scenario: {requests: ['http://127.0.0.1:1']}}]}));
      const {code, stdout, stderr} = await miniperf(dir, [...args, '-o', `settings.artifacts-dir=${join(dir, 'out-' + args.length + provisioning.length)}`, file]);
      outcomes.push({code, error: (stdout + stderr).split('\n').filter(line => /ERROR/.test(line)).map(line => line.replace(/^.*ERROR/, ''))});
    }
    assert.deepEqual(outcomes[1], outcomes[0]);
    assert.match(outcomes[0].error.join(), /API key|token/i);
  }
});

test('a full executor name keeps portable step literals and needs no scenario for replay', async t => {
  const dir = await temporary(t);
  const steps = [{action: 'http', url: 'http://127.0.0.1:1/?q=${x}'}];
  const saved = {};
  for (const [label, executor, x] of [['bare', 'jmeter'], ['full', 'miniperf:jmeter'], ['env-full', '${chosen}', 'miniperf:jmeter'], ['env-bare', '${chosen}', 'jmeter']]) {
    const file = join(dir, label + '.yml');
    await writeFile(file, JSON.stringify({execution: [{executor, scenario: 's'}], scenarios: {s: {steps}},
      settings: {env: {x: 'replaced', ...(x && {chosen: x})}}, modules: {jmeter: {path: '/missing'}}, reporting: [], services: []}));
    const config = await loadConfig([file], {env: {}});
    const plan = compilePlan(config);
    saved[label] = {executor: plan.executions[0].executor, scenario: plan.executions[0].scenario};
  }
  assert.deepEqual(saved.full, saved.bare);
  assert.deepEqual(saved['env-full'], saved['env-bare']);
  assert.equal(saved.bare.scenario.steps[0].url, steps[0].url);
  await writeFile(join(dir, 'k.csv'), 'timeStamp,elapsed,label,responseCode,success\n1700000000000,5,pay,200,true\n');
  for (const executor of ['external-results-loader', 'miniperf:external-results-loader']) {
    await writeFile(join(dir, 'r.yml'), JSON.stringify({execution: [{executor, 'data-file': 'k.csv'}]}));
    const {code, stdout, stderr} = await miniperf(dir, ['-o', `settings.artifacts-dir=${join(dir, 'replay-' + executor.length)}`, 'r.yml']);
    assert.equal(code, 0, stderr);
    assert.doesNotMatch(stdout + stderr, /no-scenario/);
  }
});

test('modules under a full name meet their defaults and option spellings', async t => {
  const dir = await temporary(t), file = join(dir, 'w.yml');
  const load = async (modules, overrides) => {
    await writeFile(file, JSON.stringify({modules}));
    return (await loadConfig([file], {defaults, overrides, env: {}})).modules;
  };
  const bare = await load({selenium: {'chrome-binary': '/c'}});
  assert.equal(bare.selenium.chromeBinary, '/c');
  assert.deepEqual(await load({'miniperf:selenium': {'chrome-binary': '/c'}}), bare);
  assert.deepEqual((await load({}, ['modules.miniperf:selenium.chrome-binary=/c'])), bare);
  const message = /modules\.k6 and modules\.miniperf:k6 name the same module\. Keep one\./;
  await assert.rejects(load({k6: {}, 'miniperf:k6': {}}), message);
  const second = join(dir, 'second.yml');
  await writeFile(file, JSON.stringify({modules: {k6: {}}}));
  await writeFile(second, JSON.stringify({modules: {'miniperf:k6': {}}}));
  await assert.rejects(compileConfig([file, second], {defaults}), message);
  assert.throws(() => canonicalNames({modules: {k6: {}, 'miniperf:k6': {}}}), message);
});

test('the assistant checks and plans full names like bare names', async t => {
  const dir = await temporary(t), origin = 'http://127.0.0.1:9';
  const write = name => writeFile(join(dir, 'w.yml'), JSON.stringify({execution: [{executor: name('k6'), scenario: 's', iterations: 1, 'cohort-control': {'max-vus': 1}}],
    scenarios: {s: {requests: [origin + '/']}}}));
  const service = await AssistantService.create(dir), sessions = await LocalRunSessions.create(dir, origin);
  t.after(() => sessions.close());
  const results = [];
  for (const name of [id => id, id => 'miniperf:' + id]) {
    await write(name);
    const validation = await service.validate('w.yml');
    const {limits, targets} = await sessions.review('w.yml');
    results.push({valid: validation.valid, plan: validation.plan, limits, targets});
  }
  assert.equal(results[0].valid, true, JSON.stringify(results[0]));
  assert.deepEqual(results[1], results[0]);
});

test('plugin list --built-in names every entry in order, as text and as JSON', async t => {
  const dir = await temporary(t);
  const {registry} = await loadPlugins({projectDir: dir, packages: []});
  const all = registeredParts(registry).map(({kind, id}) => `${kind}  ${id}`).sort();
  const text = await miniperf(dir, ['plugin', 'list', '--built-in']);
  assert.equal(text.code, 0, text.stderr);
  assert.deepEqual(text.stdout.trim().split('\n'), all);
  const json = await miniperf(dir, ['plugin', 'list', '--built-in', '--json']);
  assert.deepEqual(JSON.parse(json.stdout).map(part => `${part.kind}  ${part.id}`), all);
  assert.equal((await miniperf(dir, ['plugin', 'list'])).stdout, 'No plugins installed\n');
  assert.equal((await miniperf(dir, ['plugin', 'search', '--built-in'])).code, 2);
});
