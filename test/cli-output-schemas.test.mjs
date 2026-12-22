import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validate } from '../dist/schemas/index.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

test('run --json failures, check --json and flow extract --json match their cataloged schemas', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'miniperf-cli-schema-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const run = args => {
    const result = spawnSync(process.execPath, [cli, ...args], {cwd:dir, encoding:'utf8', env:{...process.env, HOME:dir}, timeout:60000});
    return {code:result.status, stderr:result.stderr, value:JSON.parse(result.stdout.trim().split('\n').at(-1))};
  };
  const failed = run(['run', 'missing.yaml', '--json']);
  assert.notEqual(failed.code, 0, failed.stderr);
  assert.deepEqual(validate('run-error', '1.0.0', failed.value), []);

  await writeFile(join(dir, 'miniperf.yaml'), 'scenarios:\n  s:\n    steps:\n      - request:\n          url: http://127.0.0.1:9/login\n      - request:\n          url: http://127.0.0.1:9/cart\n');
  const checked = run(['check', 'miniperf.yaml', '--json']);
  assert.deepEqual(validate('editor-check', '1.0.0', checked.value), [], JSON.stringify(checked.value));
  const extracted = run(['flow', 'extract', 'miniperf.yaml', '--scenario', 's', '--steps', '1-2', '--name', 'open', '--json']);
  assert.equal(extracted.code, 0, extracted.stderr);
  assert.deepEqual(validate('editor-flow-extract', '1.0.0', extracted.value), []);
});

test('project, AI and bundle --json outputs match their cataloged schemas', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'miniperf-cli-report-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const seen = [];
  const run = (id, args) => {
    const result = spawnSync(process.execPath, [cli, ...args], {cwd:dir, encoding:'utf8',
      env:{...process.env, HOME:dir, XDG_CONFIG_HOME:join(dir, '.config')}, timeout:60000});
    assert.equal(result.status, 0, args.join(' ') + ': ' + result.stderr);
    const value = JSON.parse(result.stdout.trim().split('\n').at(-1));
    assert.deepEqual(validate(id, '1.0.0', value), [], args.join(' ') + ': ' + result.stdout);
    seen.push({id, version:'1.0.0', value});
    return value;
  };
  run('init-result', ['init', '--json']);
  await writeFile(join(dir, 'tools.mjs'), 'export function hello(name) { return {hi:name}; }\n');
  run('tool-add', ['project', 'tools', 'add', 'greet', 'miniperf.yaml', '--module', './tools.mjs', '--function', 'hello:name', '--write', '--json']);
  run('tool-catalog', ['project', 'tools', 'miniperf.yaml', '--json']);
  run('tool-try', ['project', 'tools', 'try', 'greet.hello', 'miniperf.yaml', '--args', '{"name":"x"}', '--trust-tools', '--json']);
  run('ai-settings', ['ai', 'use', 'openai', '--model', 'm', '--api-key-env', 'OPENAI_KEY', '--json']);
  run('ai-settings', ['ai', 'use', '--show', '--json']);
  run('ai-settings', ['ai', 'use', 'gw', '--provider', 'openai', '--model', 'm', '--json']);
  run('ai-settings', ['ai', 'use', 'gw', '--json']);
  run('ai-settings', ['ai', 'use', '--show', 'gw', '--json']);
  run('ai-settings', ['ai', 'use', '--reset', 'gw', '--json']);
  run('ai-settings', ['ai', 'use', '--reset', '--json']);
  run('ai-discovery', ['ai', 'discover', '--json']);
  run('ai-probe', ['ai', 'probe', '--provider', 'openai', '--check', 'compile', '--model', 'm', '--json']);
  await writeFile(join(dir, '.mcp.json'), JSON.stringify({mcpServers:{a:{url:'http://127.0.0.1:9/mcp'}}}));
  run('mcp-import', ['project', 'import-mcp', 'miniperf.yaml', '--from', '.mcp.json', '--json']);
  run('mcp-import', ['project', 'import-mcp', 'miniperf.yaml', '--from', '.mcp.json', '--server', 'a', '--method', 'ping', '--json']);
  const packed = run('project-bundle-summary', ['project', 'pack', 'miniperf.yaml', '--json']);
  run('project-bundle-summary', ['project', 'pack', 'miniperf.yaml', '--output', 'b.mpb', '--revision', packed.revision, '--json']);
  run('project-bundle-summary', ['project', 'inspect', 'b.mpb', '--json']);
  run('project-bundle-summary', ['project', 'unpack', 'b.mpb', '--output', 'unpacked', '--revision', packed.revision, '--json']);
  run('project-bundle-diff', ['project', 'diff', 'b.mpb', 'miniperf.yaml', '--json']);
  run('doctor-report', ['doctor', 'miniperf.yaml', '--json']);
  const request = name => `  ${name}:\n    steps:\n      - request:\n          url: http://127.0.0.1:9/${name}\n          status: 200\n`;
  await writeFile(join(dir, 'api.yaml'), 'version: 1\nscenarios:\n' + request('a') + request('b') +
    'execution:\n' + ['a', 'b'].map(name => `  - executor: http\n    scenario: ${name}\n    concurrency: 1\n    iterations: 1\n`).join(''));
  run('journey-native-groups', ['plan', 'api.yaml', '--executor', 'k6', '--json']);
  if (process.env.DUMP_FIXTURES) await writeFile(process.env.DUMP_FIXTURES, JSON.stringify(seen));
});

test('flow and journey run --json outputs match their cataloged schemas', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'miniperf-cli-flow-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const server = createServer((request, response) => response.end('ok'));
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const env = {...process.env, HOME:dir, XDG_CONFIG_HOME:join(dir, '.config')};
  const seen = [];
  const run = async (id, args) => {
    const {stdout} = await promisify(execFile)(process.execPath, [cli, ...args, '--json'], {cwd:dir, env, timeout:60000});
    const value = JSON.parse(stdout.trim().split('\n').at(-1));
    assert.deepEqual(validate(id, '1.0.0', value), [], args.join(' ') + ': ' + stdout);
    seen.push({id, version:'1.0.0', value});
    return value;
  };
  await mkdir(join(dir, 'flows'));
  await writeFile(join(dir, 'flows', 'open.yaml'), 'steps: [{ai: Click Sign in}, {ai: Click Next}]\n');
  await writeFile(join(dir, 'miniperf.yaml'), 'scenarios:\n  s:\n    steps:\n      - use: open\n      - ai: Buy it\n' +
    '  t:\n    steps:\n      - ai: Open the shop\n      - ai: Click Sign in\n      - ai: Click Next\n');
  const project = (id, action, ...rest) => run(id, ['project', action, 'miniperf.yaml', ...rest]);
  await project('project-flow-fetch', 'fetch-flows', '--scenario', 's', '--offline');
  const review = await project('project-flow-pin', 'pin-flows', '--scenario', 's');
  await project('project-flow-pin', 'pin-flows', '--scenario', 's', '--show-source');
  await project('project-flow-pin', 'pin-flows', '--scenario', 's', '--apply', '--revision', review.revision);
  const {suggestions} = await project('project-flow-suggest', 'flow-suggest', '--scenario', 't');
  assert.equal(suggestions.length, 1);
  await project('project-flow-rewrite', 'flow-suggest', '--scenario', 't', '--apply', '--revision', suggestions[0].revision);
  const detach = await project('project-flow-rewrite', 'flow-detach', '--scenario', 's', '--step', 'steps[0]');
  await project('project-flow-rewrite', 'flow-detach', '--scenario', 's', '--step', 'steps[0]', '--apply', '--revision', detach.revision);
  await writeFile(join(dir, 'run.yaml'), 'version: 1\nscenarios:\n  s:\n    steps:\n      - request:\n          url: http://127.0.0.1:' +
    server.address().port + '/a\nexecution:\n  - {scenario: s, executor: http, concurrency: 1, iterations: 1}\n');
  await run('journey-run-result', ['run', 'run.yaml']);
  if (process.env.DUMP_FLOW_FIXTURES) await writeFile(process.env.DUMP_FLOW_FIXTURES, JSON.stringify(seen));
});

test('project freeze and project activate --json outputs match their cataloged schemas', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'miniperf-cli-freeze-activate-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const env = {...process.env, HOME:dir};
  const run = async (id, args) => {
    const result = spawnSync(process.execPath, [cli, ...args, '--json'], {cwd:dir, encoding:'utf8', env, timeout:60000});
    assert.equal(result.status, 0, args.join(' ') + ': ' + result.stderr);
    const value = JSON.parse(result.stdout.trim().split('\n').at(-1));
    assert.deepEqual(validate(id, '1.0.0', value), [], args.join(' ') + ': ' + result.stdout);
    return value;
  };

  // project freeze: AC06.1-06.3 closes the schema-only version of the compiled
  // reviewed actions that the dashboard's confirmation sheet also reads.
  await writeFile(join(dir, 'miniperf.yaml'),
    'scenarios:\n  browse:\n    steps:\n      - id: select\n        ai:\n          mode: compile-on-run\n          action: [click]\n          instruction: "Click CSS #private-item"\n');
  assert.equal(spawnSync(process.execPath, [cli, 'compile', '--json'], {cwd:dir, encoding:'utf8', env, timeout:60000}).status, 0);
  const preview = await run('journey-freeze-receipt', ['project', 'freeze']);
  await run('journey-freeze-receipt', ['project', 'freeze', 'miniperf.yaml', '--output', 'copy', '--revision', preview.revision]);

  // project activate: the scenario-target control confirmation review and apply receipt.
  const sdk = await import('../dist/index.js');
  const file = join(dir, 'activate.yaml');
  await writeFile(file, '# keep\nscenarios:\n  cart:\n    steps:\n      - {id: add, ai: Add my book}\n');
  await sdk.compileJourney(file, {signal:AbortSignal.timeout(10000), providerId:'original',
    compileProvider:{compile:async () => [{click:{css:'#x1'}}]}});
  const first = sdk.previewJourneyBundle(file);
  await sdk.packJourney(file, join(dir, 'bundle.json'), first.revision);
  await rm(join(dir, 'activate.lock.yaml'));
  await sdk.compileJourney(file, {signal:AbortSignal.timeout(10000), providerId:'revised',
    compileProvider:{compile:async () => [{click:{css:'#x2'}}]}});
  const review = await run('journey-activate-review', ['project', 'activate', 'bundle.json', 'activate.yaml']);
  await run('journey-activate-review',
    ['project', 'activate', 'bundle.json', 'activate.yaml', '--apply', '--revision', review.revision, '--backup', 'backup.json']);
});
