// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawn, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {plan} from '../scripts/ci/plan-tests.mjs';
import {isTest, selection} from '../scripts/test-affected.mjs';

const real = JSON.parse(readFileSync(new URL('../scripts/ci/test-plan.json', import.meta.url), 'utf8'));
const names = Array.from({length: 40}, (_, i) => `test/t${String(i).padStart(2, '0')}.test.mjs`);
const [a, b, c] = names;
const picked = (tests, all = names) => ({full: false, base: 'f'.repeat(40), all, tests});
const shards = {name: 'x64', runner: 'ubuntu-24.04', node: '22.16.0', toolbox: true, files: '*', maxShards: 5};
const config = extra => ({shardSeconds: 100, groups: [shards], environments: [], serial: [], commandOnly: [], ...extra});
const filesOf = legs => legs.flatMap(leg => leg.runs.flatMap(run => run.files));

test('a full plan runs every test file once on Linux x64 or in a command leg', () => {
  const {full, selected, legs} = plan({selection: selection({env: {}}), config: real, durations: {}});
  const all = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {encoding: 'utf8'}).split('\0').filter(isTest).sort();
  assert.equal(full, true);
  assert.deepEqual(selected, all);
  const x64 = legs.filter(leg => leg.runs && leg.runner === 'ubuntu-24.04');
  // A second run of a file is planned only with another environment.
  const extra = real.environments.filter(entry => entry.extra).flatMap(entry => entry.files);
  assert.deepEqual([...filesOf(x64), ...real.commandOnly].sort(), [...all, ...extra].sort());
});

test('the real plan keeps the engines on ARM and refuses skips where one machine is the only proof', () => {
  const {legs} = plan({selection: selection({env: {}}), config: real, durations: {}});
  const arm = filesOf(legs.filter(leg => leg.runs && leg.runner === 'ubuntu-24.04-arm'));
  for (const name of ['adapter-outcome-matrix', 'functional-outcome-matrix', 'functional-native', 'native-engine-matrix', 'native-tools', 'load',
    'load-jmeter-cli', 'load-molotov', 'native-load-cli', 'timed-k6-native', 'control-native-run', 'control-native-script', 'control-native-jmeter', 'control-native-gatling'])
    assert.ok(arm.includes(`test/${name}.test.mjs`), name);
  for (const leg of legs.filter(leg => /^(controls|install|desktop|docs-commands)-|^phantom$/.test(leg.name)))
    assert.equal(leg.env.MINIPERF_NO_SKIPS, '1', leg.name);
  const firefox = legs.flatMap(leg => leg.runs ?? []).filter(run => run.env.MINIPERF_WAIT_BROWSER === 'firefox');
  assert.ok(firefox.length && firefox.every(run => run.env.MINIPERF_NO_SKIPS === '1'));
  assert.match(readFileSync(new URL('../scripts/ci/legs/server-agent.sh', import.meta.url), 'utf8'), / MINIPERF_NO_SKIPS=1 /);
});

test('the real plan fits the runner limits', () => {
  const {legs} = plan({selection: selection({env: {}}), config: real, durations: Object.fromEntries(selection({env: {}}).all.map(file => [file, 600]))});
  assert.ok(legs.length <= 60, `${legs.length} legs`);
  // GitHub starts five macOS machines at a time. Two short legs end within five minutes, so two parts of the slow Intel install leg may wait for them.
  assert.ok(legs.filter(leg => leg.runner.startsWith('macos')).length <= 7);
});

test('the longest shard is at most the average plus the longest file', () => {
  const durations = Object.fromEntries(names.map((file, i) => [file, 1 + (i * 37) % 60]));
  const {legs} = plan({selection: picked(names), config: config(), durations});
  const loads = legs.map(leg => filesOf([leg]).reduce((sum, file) => sum + durations[file], 0));
  assert.equal(legs.length, 5);
  assert.deepEqual(filesOf(legs).sort(), names);
  assert.ok(Math.max(...loads) <= loads.reduce((x, y) => x + y) / 5 + Math.max(...Object.values(durations)), String(loads));
});

test('a plan without durations is valid and repeatable', () => {
  const make = tests => plan({selection: picked(tests), config: config(), durations: {}});
  const {legs} = make(names);
  assert.deepEqual(legs.map(leg => leg.name), ['x64-01', 'x64-02', 'x64-03', 'x64-04']);
  assert.deepEqual(filesOf(legs).sort(), names);
  assert.deepEqual(make([...names].reverse()).legs, legs);
});

const commands = [
  {name: 'package', runner: 'ubuntu-24.04', node: '22.16.0', command: 'bash package.sh'},
  {name: 'only-a', runner: 'ubuntu-24.04', node: '22.16.0', command: 'bash a.sh', files: [a, b]},
  {name: 'only-c', runner: 'ubuntu-24.04', node: '22.16.0', command: 'bash c.sh', files: [c]},
];

test('one affected file runs in one shard, the permanent legs and the command legs that name it', () => {
  const result = plan({selection: picked([a]), config: config({groups: [shards, ...commands]}), durations: {}});
  assert.deepEqual(result.legs, [
    {name: 'x64-01', runner: 'ubuntu-24.04', node: '22.16.0', toolbox: true, runs: [{files: [a], env: {}, serial: false}]},
    ...commands.slice(0, 2),
  ]);
  assert.deepEqual([result.full, result.selected], [false, [a]]);
});

test('a file that only a command leg starts is selected but not sharded', () => {
  const result = plan({selection: picked([a]), config: config({commandOnly: [a]}), durations: {}});
  assert.deepEqual([result.selected, result.legs], [[a], []]);
});

test('nothing affected leaves only the permanent legs', () => {
  const {legs} = plan({selection: picked([]), config: config({groups: [shards, ...commands]}), durations: {}});
  assert.deepEqual(legs, [commands[0]]);
});

test('environments and serial files get their own runs', () => {
  const {legs: [leg]} = plan({selection: picked([a, b, c]), durations: {}, config: config({
    serial: [a],
    environments: [{files: [b], env: {BROWSER: 'firefox'}, extra: true}, {files: [b, c], env: {CHROME: '$SYSTEM_CHROME'}}],
  })});
  assert.deepEqual(leg.runs, [
    {files: [b, c], env: {CHROME: '$SYSTEM_CHROME'}, serial: false},
    {files: [b], env: {CHROME: '$SYSTEM_CHROME', BROWSER: 'firefox'}, serial: false},
    {files: [a], env: {}, serial: true},
  ]);
});

test('a wrong file name or a duplicate group is rejected', () => {
  const make = extra => () => plan({selection: picked([a]), config: config(extra), durations: {}});
  const gone = 'test/gone.test.mjs', unknown = {message: `test-plan.json names an unknown test file: ${gone}`};
  assert.throws(make({serial: [gone]}), unknown);
  assert.throws(make({commandOnly: [gone]}), unknown);
  assert.throws(make({groups: [{...shards, files: [gone]}]}), unknown);
  assert.throws(make({environments: [{files: [gone], env: {}}]}), unknown);
  assert.throws(make({groups: [shards, shards]}), {message: 'test-plan.json has two groups named x64'});
});

function leg(t, machine, tests, env = {}) {
  const root = mkdtempSync(join(tmpdir(), 'mp-plan-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  cpSync(fileURLToPath(new URL('../scripts', import.meta.url)), join(root, 'scripts'), {recursive: true});
  mkdirSync(join(root, 'test'));
  for (const [file, body] of Object.entries(tests)) writeFileSync(join(root, file), "import test from 'node:test'; import assert from 'node:assert/strict';\n" + body);
  writeFileSync(join(root, 'plan.json'), JSON.stringify({legs: [{name: 'one', ...machine}]}));
  const child = {...process.env, RUNNER_TEMP: root, ...env};
  delete child.NODE_TEST_CONTEXT;
  delete child.DISPLAY;
  const node = (mode, own) => spawnSync(process.execPath, ['scripts/ci/plan-tests.mjs', ...mode.split(' ')], {cwd: root, env: {...child, ...own}, encoding: 'utf8', timeout: 60_000});
  return {
    root, node, run: name => node('run ' + name),
    report: () => readFileSync(join(root, 'reports/one.ndjson'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)),
  };
}

test('the plan command gives the workflow every field of a machine', t => {
  const {root, node} = leg(t, {}, {[a]: "test('passes', () => {});"});
  const groups = JSON.parse(readFileSync(join(root, 'scripts/ci/test-plan.json'), 'utf8')).groups.map(group => group.files && group.files !== '*' ? {...group, files: [a]} : group);
  writeFileSync(join(root, 'scripts/ci/test-plan.json'), JSON.stringify({shardSeconds: 600, groups, environments: [], serial: [], commandOnly: []}));
  for (const args of [['init', '-q'], ['add', '.']]) execFileSync('git', args, {cwd: root});
  const result = node('plan', {GITHUB_OUTPUT: join(root, 'output'), MINIPERF_TEST_FULL: 'test'});
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const {include} = JSON.parse(readFileSync(join(root, 'output'), 'utf8').replace(/^matrix=/, ''));
  const fields = ['runner', 'node', 'java', 'python', 'toolbox', 'container', 'prepare'];
  const machine = (name, from) => [name, ...fields.map(field => from[field])];
  assert.deepEqual(include.map(row => machine(row.name, row)), groups.flatMap(group => group.parts ? Array.from({length: group.parts}, (_, i) => machine(`${group.name}-${i + 1}`, group)) : [machine(group.command ? group.name : group.name + '-01', group)]));
});

test('a leg runs everything after a failure, reports it and fails', t => {
  const {run, report} = leg(t, {env: {FROM_LEG: '$SOURCE', MISSING: '$NOT_SET'}, runs: [
    {files: [a], env: {}, serial: false},
    {files: [b], env: {FROM_RUN: 'yes'}, serial: false},
  ]}, {
    [a]: "test('fails', () => { throw Error('expected') });",
    [b]: "test('passes', () => assert.deepEqual([process.env.FROM_LEG, process.env.FROM_RUN, 'MISSING' in process.env], ['value', 'yes', false]));",
  }, {SOURCE: 'value', MISSING: 'old'});
  const result = run('one');
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.deepEqual(report().filter(record => record.status).map(record => [record.file, record.name, record.status]), [[a, 'fails', 'fail'], [b, 'passes', 'pass']]);
  const unknown = run('two');
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.stderr, /Unknown leg: two/);
});

test('a command leg gets the report variable, and its result reaches the report', t => {
  const {run, report} = leg(t, {command: 'node test/command.mjs 3'}, {
    'test/command.mjs': "assert.match(process.env.MINIPERF_TEST_REPORT, /one[.]ndjson$/); process.exitCode = Number(process.argv[2]); console.log('started');",
  });
  const result = run('one');
  assert.match(result.stdout, /started/);
  assert.equal(result.status, 1);
  assert.deepEqual(report(), [{leg: 'one', ok: false}]);
});

test('CI starts a stalled or failed installer again, with everything it started ended', t => {
  const dir = mkdtempSync(join(tmpdir(), 'toolbox-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const script = resolve('scripts/ci/limited.sh');
  const run = body => spawnSync('bash', ['-c', `set -euo pipefail\nsource '${script}'\ntool() { echo x >> tries; ${body}; }\nlimited tool`],
    {cwd: dir, env: {...process.env, TOOLBOX_LIMIT: '1'}, encoding: 'utf8', timeout: 60_000});
  const stalled = run('if [ ! -e pid ]; then sleep 300 & echo $! > pid; wait; fi; echo installed');
  assert.equal(stalled.status, 0, stalled.stdout + stalled.stderr);
  assert.match(stalled.stdout, /tool did not end in time[^]*Attempt 1 of tool failed[^]*installed/);
  assert.throws(() => process.kill(Number(readFileSync(join(dir, 'pid'), 'utf8')), 0), {code: 'ESRCH'});
  writeFileSync(join(dir, 'tries'), '');
  assert.equal(run('false; echo went on').status, 1);
  assert.equal(readFileSync(join(dir, 'tries'), 'utf8'), 'x\nx\nx\n');
});

test('the toolbox recovers from a broken partial download', {timeout: 60_000}, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'fetch-')), bytes = 'the whole archive';
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const server = createServer((req, res) => {
    const from = req.url === '/ranges' ? Number(/\d+/.exec(req.headers.range)?.[0] ?? 0) : 0;
    res.writeHead(from ? 206 : 200, from ? {'Content-Range': `bytes ${from}-${bytes.length - 1}/${bytes.length}`} : {});
    res.end(bytes.slice(from));
  }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const [fetch] = /^fetch\(\) \{$[^]*?^\}$/m.exec(readFileSync('scripts/ci/install-toolbox.sh', 'utf8'));
  const sha = createHash('sha256').update(bytes).digest('hex');
  for (const path of ['ranges', 'whole']) {
    writeFileSync(join(dir, path + '.part'), 'broken');
    const url = `http://127.0.0.1:${server.address().port}/${path}`;
    const shell = spawn('bash', ['-c', `source scripts/ci/cache/cached.sh\ndownloads='${dir}'\n${fetch.replace('--retry 3', '--retry 0')}\nfetch ${path} ${sha} ${url} || fetch ${path} ${sha} ${url}`]);
    assert.equal((await once(shell, 'exit'))[0], 0, path);
    assert.equal(readFileSync(join(dir, path), 'utf8'), bytes);
  }
});

test('a leg with the toolbox has a display', {skip: spawnSync('xvfb-run', ['--help']).error && 'xvfb-run is not installed'}, t => {
  const {run} = leg(t, {toolbox: true, runs: [{files: [a], env: {}, serial: false}]}, {[a]: "test('display', () => assert.ok(process.env.DISPLAY));"});
  const result = run('one');
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test('after a red round only the tests and legs that did not pass run again', () => {
  const groups = [{name: 'alone', command: 'x'}, {name: 'with-files', command: 'x', files: [a, b]}, shards];
  const after = (passed, tests = [a, b, c]) => plan({selection: picked(tests), config: config({groups}), durations: {}, passed});
  const first = after(undefined);
  assert.deepEqual(first.legs.map(leg => leg.name), ['alone', 'with-files', 'x64-01']);
  const second = after({files: [a, c], legs: ['alone']});
  assert.deepEqual(second.legs.map(leg => leg.name), ['with-files', 'x64-01']);
  assert.deepEqual([filesOf(second.legs.slice(1)), second.selected], [[b], [b]]);
  // A leg that was red without a red test runs again, and one that passed runs again for a test file that changed.
  assert.deepEqual(after({files: [a, b, c], legs: ['alone']}).legs.map(leg => leg.name), ['with-files']);
  assert.deepEqual(after({files: [b, c], legs: ['alone', 'with-files']}).legs.map(leg => leg.name), ['with-files', 'x64-01']);
  // The rest of a full run is not a full run.
  assert.equal(plan({selection: {...picked(names), full: true, reason: 'shared'}, config: config({groups}), durations: {}, passed: {files: [a], legs: []}}).full, false);
});
