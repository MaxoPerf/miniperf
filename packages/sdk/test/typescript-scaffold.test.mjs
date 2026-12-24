// tier: e2e
import { createServer } from 'node:http';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readerEnv } from '../../../test/helpers-reader.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const sdkName = '@maxoperf/miniperf-sdk';
const cliName = '@maxoperf/miniperf';
const json = file => JSON.parse(readFileSync(file, 'utf8'));
const save = (path, value) => writeFileSync(path, JSON.stringify(value));

// Seed the consumer with registry resolutions from npm ci, then let npm install and
// prune its own dependency tree offline. Each local package must come from its tarball.
function install(project, npm, tarballs, production = false) {
  const pkg = json(join(project, 'package.json'));
  const originalManifest = JSON.stringify(pkg);
  const seed = json(join(root, 'package-lock.json'));
  seed.name = pkg.name;
  seed.version = pkg.version;
  for (const key of Object.keys(seed.packages)) {
    if (!key.startsWith('node_modules/') || seed.packages[key].link) delete seed.packages[key];
  }
  for (const { manifest, archive } of tarballs) {
    const { name, version, bin, dependencies, peerDependencies } = manifest;
    const local = `file:${archive}`;
    if (!Object.hasOwn(pkg.peerDependencies ?? {}, name)) pkg.dependencies = { ...pkg.dependencies, [name]: local };
    seed.packages[`node_modules/${name}`] = { version, resolved: local, bin, dependencies, peerDependencies };
  }
  seed.packages[''] = pkg;
  if (JSON.stringify(pkg) !== originalManifest) save(join(project, 'package.json'), pkg);
  save(join(project, 'package-lock.json'), seed);
  npm(project, 'install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', production ? '--omit=dev' : '--include=dev');
}

test('packed TypeScript scaffold builds independently and a production consumer retains its measured transaction', { timeout: 90000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'miniperf-sdk-typescript-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // The scaffolded plugin is unsigned and this test is not about signing, so its CLI runs opt in.
  const env = { ...process.env, npm_config_offline: 'true', npm_config_update_notifier: 'false', MINIPERF_ALLOW_UNSIGNED_PLUGINS: '1' };
  const npm = (cwd, ...args) => execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' });
  const pack = (cwd, build = false) => {
    const manifest = json(join(cwd, 'package.json'));
    npm(cwd, 'pack', '--silent', ...(build ? [] : ['--ignore-scripts']), '--pack-destination', dir);
    const filename = `${manifest.name.replace(/^@/, '').replace('/', '-')}-${manifest.version}.tgz`;
    return { manifest, archive: join(dir, filename) };
  };
  // The CLI compiles English steps with a local answer. npm keeps the real home and its cache.
  const { HOME, XDG_CONFIG_HOME, PATH } = (await readerEnv(t)).env;
  const cliEnv = { ...env, HOME, XDG_CONFIG_HOME, PATH };
  const run = (cwd, bin, ...args) => execFileSync(process.execPath, [bin, ...args], { cwd, env: cliEnv, encoding: 'utf8', stdio: 'pipe' });
  const sdk = pack(join(root, 'packages/sdk'));
  const cli = pack(root);
  const project = join(dir, 'consumer');
  mkdirSync(project);
  save(join(project, 'package.json'), {name: 'sdk-consumer', version: '1.0.0', private: true});
  install(project, npm, [sdk, cli], true);
  const sdkBin = join(project, 'node_modules', sdkName, 'bin/miniperf-sdk.mjs');
  const cliBin = join(project, 'node_modules', cliName, 'dist/cli.js');
  assert.deepEqual(JSON.parse(run(project, cliBin, 'project', 'schema')),
    json(join(project, 'node_modules', cliName, 'schemas/journey-v1.schema.json')));
  const examples = join(project, 'node_modules', cliName, 'examples/api/journey');
  assert.match(run(project, join(examples, 'snapshot.mjs')), /Restored [a-f0-9]{64} first\.submit/);
  assert.match(run(project, join(examples, 'edit-flow.mjs')), /demo\.yaml:5:9 now resolves to 2 AI steps/);
  assert.match(run(project, join(examples, 'repair.mjs')), /Updated cart\.buy and preserved cart\.cancel/);
  assert.match(run(project, join(examples, 'editor.mjs')), /pick maps from row 3 to YAML line \d+\. other belongs to gate/);
  const draft = JSON.parse(run(project, cliBin, 'project', 'import-ai', join(examples, 'reserve.txt'), '--output', 'reserve.yaml', '--json'));
  assert.deepEqual(draft.lines.map(row => row.line), [2, 3, 4, 5, 6]);
  run(project, cliBin, 'compile', 'reserve.yaml');
  assert.ok(existsSync(join(project, 'reserve.lock.yaml')));
  const guidance = JSON.parse(run(project, cliBin, 'plan', join(examples, 'guidance.yaml'), '--explain', '--json'));
  assert.equal(guidance.scenarios[0].resolution[0].modeSource, 'call');
  const plugin = join(dir, 'measured-plugin');
  run(project, sdkBin, 'scaffold', plugin, '--typescript');
  assert.equal(json(join(plugin, 'tsconfig.json')).compilerOptions.strict, true);
  install(plugin, npm, [sdk]);
  npm(plugin, 'run', 'build');
  // Resolve the public package as an external customer using the author's compiler.
  writeFileSync(join(project, 'managed.mts'), readFileSync(join(examples, 'managed.ts')));
  run(project, join(plugin, 'node_modules/typescript/bin/tsc'), '--noEmit', '--strict',
    '--skipLibCheck', '--module', 'nodenext', '--target', 'es2022',
    '--typeRoots', join(plugin, 'node_modules/@types'), 'managed.mts');
  // The unshipped compiler and type packages are installed only in the authoring project.
  assert.ok(existsSync(join(plugin, 'node_modules/typescript')));
  assert.ok(existsSync(join(plugin, 'dist/index.d.ts')));
  assert.match(run(plugin, join(plugin, 'node_modules', sdkName, 'bin/miniperf-sdk.mjs'), 'check', 'dist/index.js'), /Conformance passed/);
  rmSync(join(plugin, 'dist'), {recursive:true});
  const pluginPackage = pack(plugin, true);
  assert.equal(pluginPackage.manifest.dependencies, undefined);
  assert.deepEqual(pluginPackage.manifest.peerDependencies, {[sdkName]: '^0.1.0'});
  install(project, npm, [sdk, cli, pluginPackage], true);
  assert.ok(!existsSync(join(project, 'node_modules/typescript')));
  const installed = join(project, 'node_modules/measured-plugin');
  assert.ok(!existsSync(join(installed, 'src')));
  assert.ok(existsSync(join(installed, 'dist/index.d.ts')));
  assert.ok(existsSync(join(installed, 'dist/index.js.map')));
  assert.ok(!existsSync(join(installed, 'node_modules/typescript')));
  assert.match(run(project, sdkBin, 'check', join(installed, 'dist/index.js')), /Conformance passed/);
  // The very same package also supplies a typed loop hook and named journey tool.
  const journey = join(project,'books.yaml');
  writeFileSync(journey,readFileSync(join(examples,'sdk-hooks.yaml')));
  run(project,cliBin,'compile',journey);
  assert.equal(JSON.parse(run(project,cliBin,'run',journey,'--trust-tools','--frozen','--json')).completed,1);
  const compiled=join(installed,'dist/index.js');
  const original=readFileSync(compiled,'utf8');
  writeFileSync(compiled,original+'\n// changed after review\n');
  const changed=spawnSync(process.execPath,[cliBin,'run',journey,'--trust-tools','--frozen','--json'],{cwd:project,env,encoding:'utf8'});
  assert.equal(changed.status,1);
  assert.match(changed.stderr,/dependency drift/);
  writeFileSync(compiled,original);
  const plan = 'settings:\n  plugins: [measured-plugin]\n  artifacts-dir: artifacts\nexecution:\n  - executor: measured-plugin:hello\n    scenario: package-read\n    scenario-id: file-scope\nscenarios:\n  package-read: {}\nreporting:\n  - module: measured-plugin:output\n';
  writeFileSync(join(project, 'plan.yml'), plan);
  const output = run(project, cliBin, 'plan.yml');
  const bytes = statSync(join(installed, 'package.json')).size;
  const report = /package-read: Read package\.json \((\d+) bytes, ([0-9.e+-]+) ms\)/.exec(output);
  assert.ok(report, output);
  assert.equal(Number(report[1]), bytes);
  const artifacts = join(project, 'artifacts');
  const rows = readFileSync(join(artifacts, 'maxoperf-kpis.ldjson'), 'utf8').trim().split('\n').map(JSON.parse);
  const row = rows.find(row => row.label === 'Read package.json' && row.outcome === 'passed');
  assert.ok(row);
  assert.equal(row.scenario_id, 'file-scope');
  assert.equal(row.scenario_ref, 'package-read');
  assert.equal(row.executor, 'measured-plugin:hello');
  assert.equal(row.sample_kind, 'transaction');
  assert.equal(row.count, 1);
  assert.equal(typeof row.sum_rt_ms, 'number');
  assert.ok(row.sum_rt_ms >= 0);
  const inspected = JSON.parse(run(project, cliBin, 'inspect', artifacts, '--filter=passed'));
  assert.equal(inspected.summary.count, 1);
  assert.equal(row.sum_rt_ms, Number(report[2]));
  assert.equal(inspected.summary.sumRtMs, row.sum_rt_ms);

  const alternate = join(installed, 'dist/check-fixture.js');
  const checkManifest = (kinds, invalid = false) => {
    const override = invalid ? `plugin.contributions.executors.hello.create = () => ({ async check(ctx) { await ctx.emit({ kind: 'observation', timestamp: Date.now(), sampleKind: 'transaction' }); return true; } });` : '';
    writeFileSync(alternate, `import plugin from './index.js'; plugin.manifest.sampleKinds = ${JSON.stringify(kinds)}; ${override} export default plugin;`);
    return spawnSync(process.execPath, [sdkBin, 'check', alternate], {cwd:project, env, encoding:'utf8'});
  };
  assert.equal(checkManifest(['observation']).status, 0);
  for (const rejected of [checkManifest(['request']), checkManifest(['transaction'], true)]) {
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /Invalid sample/);
  }
});

const engineKinds = {scheduler: 'schedulers:waves', transport: 'transports:node', 'request-hook': 'requestHooks:header', step: 'steps:echo',
  extractor: 'extractors:field', check: 'checks:status', 'data-source': 'dataSources:users', output: 'listeners:csv'};

test('every --kind writes one short TypeScript file that type-checks, passes sdk check and runs', { timeout: 90000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'miniperf-sdk-kinds-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // Resolve both public import names as an installed project would.
  mkdirSync(join(dir, 'node_modules/@maxoperf'), { recursive: true });
  symlinkSync(join(root, 'packages/sdk'), join(dir, 'node_modules', sdkName), 'junction');
  symlinkSync(root, join(dir, 'node_modules', cliName), 'junction');
  save(join(dir, 'package.json'), { type: 'module' });
  const run = (...args) => spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8', timeout: 20000 });
  const sdkBin = join(root, 'packages/sdk/bin/miniperf-sdk.mjs');
  const files = [];
  for (const [kind, part] of Object.entries(engineKinds)) {
    const [contributions, id] = part.split(':');
    const file = `plugins/my-${kind}.ts`;
    files.push(file);
    // The SDK binary imports the SDK package, the CLI imports the CLI package.
    const bundled = files.length % 2 === 0;
    const created = bundled ? run(join(root, 'dist/cli.js'), 'sdk', 'scaffold', file, '-kind', kind)
      : run(sdkBin, 'scaffold', file, '--kind', kind);
    assert.equal(created.status, 0, created.stderr);
    assert.ok(created.stdout.includes(`my-${kind}:${id}`), created.stdout);
    const source = readFileSync(join(dir, file), 'utf8');
    assert.ok(source.includes(`from '${bundled ? '@maxoperf/miniperf/sdk' : sdkName}'`), source);
    assert.ok(source.trimEnd().split('\n').length <= 40, kind);
    const checked = run(sdkBin, 'check', file);
    assert.equal(checked.status, 0, `${kind}: ${checked.stderr}`);
    assert.ok(checked.stdout.includes(`Engine part: my-${kind}:${id} (${contributions} passed)`), checked.stdout);
  }
  const typed = run(join(root, 'node_modules/typescript/bin/tsc'), '--noEmit', '--strict', '--skipLibCheck',
    '--module', 'nodenext', '--target', 'es2022', '--types', 'node', '--typeRoots', join(root, 'node_modules/@types'), ...files);
  assert.equal(typed.status, 0, typed.stdout);
  // One journey uses every file as scaffolded. The server records what reaches it.
  const seen = [];
  const server = createServer((request, response) => {
    seen.push(`${request.method} ${request.url} ${request.headers['x-load-test']}`);
    response.end('{"id":"i-7"}');
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${server.address().port}`;
  save(join(dir, 'journey.yaml'), {
    version: 1,
    plugins: files.map(file => './' + file),
    execution: [{ scenario: 'buy', concurrency: 2, iterations: 2, duration: '10s',
      scheduler: { plugin: 'my-scheduler:waves', with: { everyMs: 50, size: 1 } } }],
    datasets: { users: { plugin: 'my-data-source:users' } },
    outputs: [{ plugin: 'my-output:csv', with: { file: join(dir, 'samples.csv') } }],
    scenarios: { buy: {
      transport: { plugin: 'my-transport:node' },
      requestHooks: [{ plugin: 'my-request-hook:header' }],
      steps: [
        { request: { url: origin + '/${data.users.name}', extract: { id: { plugin: 'my-extractor:field' } },
          assert: [{ plugin: 'my-check:status' }] } },
        { plugin: 'my-step:echo', with: { message: '${id}' }, save: 'said' },
        { request: { url: origin + '/said/${said}' } },
      ],
    } },
  });
  const ran = await new Promise(done => execFile(process.execPath, [join(root, 'dist/cli.js'), 'run', 'journey.yaml', '--trust-tools', '--json'],
    { cwd: dir, timeout: 30000 }, (error, stdout, stderr) => done({ error, stdout, stderr })));
  assert.equal(ran.error, null, ran.stderr);
  const result = JSON.parse(ran.stdout.trim().split('\n').at(-1));
  assert.deepEqual([result.completed, result.failed, result.plugins.length], [4, 0, 8]);
  assert.deepEqual([...new Set(seen)].sort(), ['GET /said/i-7 miniperf', 'GET /user-1 miniperf', 'GET /user-2 miniperf']);
  assert.equal(seen.length, 8);
  assert.match(readFileSync(join(dir, 'samples.csv'), 'utf8'), /^timestamp,label,outcome,elapsedMs\n\d+,"buy",passed,/);
  writeFileSync(join(dir, files[0]), 'mine');
  const again = run(sdkBin, 'scaffold', files[0], '--kind', 'scheduler');
  assert.equal(again.status, 1);
  assert.equal(readFileSync(join(dir, files[0]), 'utf8'), 'mine');
  for (const [args, expected] of [
    [['other.ts', '--kind', 'executor'], /--kind takes one of: scheduler/],
    [['other.ts', '--kind'], /a new \.ts file and one kind/],
    [['other.ts', '--kind', 'step', '--typescript'], /no other flags/],
    [['other.js', '--kind', 'step'], /writes one TypeScript file/],
    [['My Plugin.ts', '--kind', 'step'], /writes one TypeScript file/],
  ]) {
    const refused = run(sdkBin, 'scaffold', ...args);
    assert.equal(refused.status, 1, args.join(' '));
    assert.match(refused.stderr, expected);
    assert.ok(!existsSync(join(dir, args[0])));
  }
});
