import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const script = fileURLToPath(new URL('../scripts/ci/test-ownership.mjs', import.meta.url));
const inventory = 'scripts/ci/test-ownership.json';
const matrix = 'docs/feature-matrix.json';
const file = 'test/runner.test.mjs';
function check(root, ...args) {
  const run = spawnSync(process.execPath, [script, ...args], {cwd: root, encoding: 'utf8', timeout: 15000});
  assert.ifError(run.error);
  return run;
}

test('the repository classifies SDK, examples, mixed and qualification suites without counting helpers', () => {
  const result = check('.');
  assert.equal(result.status, 0, result.stderr);
  for (const tier of ['unit', 'integration', 'local-e2e', 'qualification'])
    assert.match(result.stdout, new RegExp(tier + ': [1-9]'));
  const {tests, overrides} = JSON.parse(readFileSync(inventory));
  const rows = new Map(tests.map(([path, ...tiers]) => [path, tiers]));
  assert.deepEqual(rows.get('test/hdr.test.mjs'), ['unit']);
  assert.ok(rows.get('packages/sdk/test/conformance.test.mjs').includes('integration'));
  assert.deepEqual(rows.get('examples/extensions/browser-provider/verify.test.mjs'), ['unit']);
  assert.deepEqual(rows.get('examples/browser-provider/verify.test.mjs'), ['unit']);
  assert.deepEqual(rows.get('examples/ai/inference-provider/qualify.mjs'), ['qualification']);
  assert.deepEqual(rows.get('site/check-docs-http.mjs'), ['local-e2e']);
  assert.ok(rows.get('test/journey-cli.test.mjs').includes('local-e2e'));
  for (const path of ['test/qualify-http-drivers.mjs', 'scripts/qualify-native.mjs', 'scripts/ci/qualify-standalone.py'])
    assert.ok(rows.get(path).includes('qualification'));
  assert.ok(!rows.has('test/mcp-client.mjs'));
  assert.deepEqual(rows.get('test/api-native-actions.test.mjs').slice(0, 2), ['unit', 'qualification']);
  assert.equal(new Map(overrides).get('aiKeys/allow'), 'qualification');
});

function fixture(t) {
  const root = mkdtempSync(join(homedir(), '.mp-ownership-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const git = (...args) => execFileSync('git', ['-C', root, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], {encoding: 'utf8'}).trim();
  const write = (path, data) => {
    mkdirSync(dirname(join(root, path)), {recursive: true});
    writeFileSync(join(root, path), typeof data === 'string' ? data : JSON.stringify(data));
  };
  const commit = () => {
    git('add', '.');
    git('commit', '-qm', 'fixture');
    return git('rev-parse', 'HEAD');
  };
  const reject = (name, ...args) => {
    const run = check(root, ...args);
    assert.equal(run.status, 1, run.stdout);
    assert.ok(run.stderr.includes(name), run.stderr);
    assert.doesNotMatch(run.stderr, /sensitivePayload/);
  };
  git('init', '-q');
  const tests = [[file, 'unit', 'integration'], ['test/other.test.mjs', 'unit']];
  const overrides = [['commands/run', 'integration']];
  const features = {run: {test: file}, plan: {test: 'test/other.test.mjs'}};
  const save = () => {
    write(matrix, {areas: {commands: {owner: 'cli', features}}});
    write(inventory, {tests, overrides});
  };
  write(file, "// feature: commands/run\ntest('run', () => {});");
  write('test/other.test.mjs', "// feature: commands/plan\ntest('plan', () => {});");
  save();
  return {root, git, write, tests, overrides, features, save, reject, commit};
}

test('rejects missing, stale, duplicate, malformed and undiscoverable entries', t => {
  const {root, commit, tests, write, reject} = fixture(t);
  commit();
  const ok = check(root);
  assert.equal(ok.status, 0, ok.stderr);
  for (const [rows, path] of [
    [tests.slice(1), file],
    [[...tests, ['test/stale.test.mjs', 'unit']], 'test/stale.test.mjs'],
    [[...tests, tests[0]], file],
    [[[file, 'sensitivePayload'], tests[1]], file],
    [[[file, 'unit', 'unit'], tests[1]], file],
  ]) {
    write(inventory, {tests: rows, overrides: []});
    reject(path);
  }
  for (const overrides of [
    [['commands/run', 'qualification']],
    [['commands/run', 'unit'], ['commands/run', 'integration']],
    [['commands/unregistered', 'unit']],
  ]) {
    write(inventory, {tests, overrides});
    reject('override');
  }
  write(inventory, '{sensitivePayload');
  reject(inventory);
  const nested = 'test/subdir/unseen.test.mjs';
  write(nested, '');
  write(inventory, {tests: [...tests, [nested, 'unit']], overrides: []});
  commit();
  reject(nested);
});

test('the exact base protects the feature, its marked test and its tier, even if a mixed file keeps both tiers', t => {
  const {root, git, tests, overrides, features, save, reject, commit} = fixture(t);
  const base = commit();
  const ok = check(root, '--base', base);
  assert.equal(ok.status, 0, ok.stderr);
  const unrelated = git('commit-tree', 'HEAD^{tree}', '-m', 'unrelated');
  for (const value of ['HEAD', '0'.repeat(40), 'f'.repeat(40), unrelated]) reject('base', '--base', value);
  tests[0].splice(1, 1);
  save();
  reject(file, '--base', base);
  tests[0].splice(1, 0, 'unit');
  overrides.pop();
  save();
  reject(file, '--base', base);
  tests[0].pop();
  save();
  reject(file, '--base', base);
  features.run.test = 'test/other.test.mjs';
  tests[0].push('integration');
  save();
  reject(file, '--base', base);
  delete features.run;
  tests.shift();
  git('rm', '-q', file);
  save();
  commit();
  reject(file, '--base', base);
});

test('adoption with no previous inventory still preserves marked capabilities', t => {
  const {root, features, overrides, save, reject, commit} = fixture(t);
  rmSync(join(root, inventory));
  const base = commit();
  save();
  const ok = check(root, '--base', base);
  assert.equal(ok.status, 0, ok.stderr);
  delete features.run;
  overrides.pop();
  save();
  reject(file, '--base', base);
});
