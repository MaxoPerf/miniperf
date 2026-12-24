// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {copyFileSync, globSync, readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {dirname, join} from 'node:path';
import {lastProof, receiptName, select, selection} from '../scripts/test-affected.mjs';

const script = new URL('../scripts/test-affected.mjs', import.meta.url);
function repository(t) {
  const root = mkdtempSync(join(tmpdir(), 'mp-affected-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const git = (...args) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {encoding: 'utf8'}).trim();
  const write = (path, text = '') => { mkdirSync(dirname(join(root, path)), {recursive: true}); writeFileSync(join(root, path), text); };
  const commit = message => { git('add', '-A'); git('commit', '-qm', message); return git('rev-parse', 'HEAD'); };
  git('init', '-q');
  mkdirSync(join(root, 'scripts'));
  copyFileSync(script, join(root, 'scripts/test-affected.mjs'));
  copyFileSync(new URL('test-files.mjs', script), join(root, 'scripts/test-files.mjs'));
  write('src/a.ts', "import './b.js';\n");
  write('src/b.ts');
  write('src/cli.ts', "await import('./c.js');\n");
  write('src/c.ts');
  write('examples/x/run.yaml', 'script: server.mjs\n');
  write('examples/x/server.mjs');
  write('test/helper.mjs');
  write('test/fixtures/data.csv', 'a\n');
  write('test/import.test.mjs', "import '../dist/a.js';\n");
  write('test/example.test.mjs', "join(root, 'examples', 'x', 'run.yaml'); read('test/fixtures/data.csv');\n");
  write('test/spawn.test.mjs', "spawn(node, [join(root, 'dist', 'cli.js')]);\n");
  for (const path of ['package.json', 'package-lock.json', 'tsconfig.json', 'LICENSE', '.github/workflows/test.yml']) write(path, '{}');
  return {root, git, write, commit, base: commit('base')};
}
const picked = (root, ...changed) => {
  const result = select({root, changed});
  return result.full ? 'full' : result.tests.map(path => path.slice(5, -9));
};

test('selects through imports, spawned entries and non-import references', t => {
  const {root} = repository(t);
  assert.deepEqual(picked(root, 'src/b.ts'), ['import']);
  assert.deepEqual(picked(root, 'src/c.ts'), ['spawn']);
  assert.deepEqual(picked(root, 'examples/x/server.mjs'), ['example']);
  assert.deepEqual(picked(root, 'test/fixtures/data.csv'), ['example']);
  assert.deepEqual(picked(root, 'test/import.test.mjs'), ['import']);
  assert.deepEqual(picked(root), []);
});

test('runs the full suite for shared, unattributed and deleted files', t => {
  const {root} = repository(t);
  for (const file of ['package.json', 'package-lock.json', 'tsconfig.json', 'test/helper.mjs', 'scripts/test-affected.mjs', '.github/workflows/test.yml', 'LICENSE'])
    assert.equal(picked(root, file), 'full', file);
  assert.equal(select({root, changed: ['src/gone.ts'], deleted: ['src/gone.ts']}).full, true);
  assert.deepEqual(select({root, changed: ['test/gone.test.mjs'], deleted: ['test/gone.test.mjs']}).tests, []);
});

test('runs the full suite without a usable base or with the marker', t => {
  const {root, write, commit, base} = repository(t);
  const reason = options => { const r = selection({root, env: {}, ...options}); return r.full ? r.reason : r.tests.length; };
  assert.equal(reason({}), 'no base commit');
  assert.match(reason({base: 'nowhere'}), /missing or unrelated/);
  assert.match(reason({env: {MINIPERF_TEST_BASE: 'f'.repeat(40)}}), /missing or unrelated/);
  assert.equal(reason({base}), 0);
  write('src/b.ts', '// edit\n');
  assert.equal(reason({base}), 1);
  commit('retry [ci full-tests]');
  assert.match(reason({base}), /full-tests/);
});

test('a lane with nothing affected passes and says so', t => {
  const {root, write, base} = repository(t);
  write('src/b.ts', '// edit\n');
  const env = {...process.env, MINIPERF_TEST_BASE: base};
  delete env.MINIPERF_TEST_FULL;
  const run = (...args) => spawnSync(process.execPath, ['scripts/test-affected.mjs', ...args], {cwd: root, env, encoding: 'utf8'});
  const lane = run('run', 'X=1', 'node', '--test', 'test/spawn.test.mjs');
  assert.equal(lane.status, 0, lane.stderr);
  assert.match(lane.stdout, /Nothing affected in this lane/);
  assert.equal(run('has', 'test/spawn.test.mjs').stdout.trim(), 'no');
  assert.equal(run('has', 'test/import.test.mjs').stdout.trim(), 'yes');
});

const head = 'a'.repeat(40), tested = 'b'.repeat(40);
const job = (lane, conclusion = 'success', extra = {}) =>
  ({conclusion, run_attempt: 1, steps: [{name: receiptName(lane, tested), conclusion: 'success'}], ...extra});
const earlier = (id, jobs, extra = {}) => ({id, run_number: id, head_sha: `head${id}`, head_repository: {full_name: 'o/r'}, jobs, ...extra});
const proof = (runs, options = {}) => lastProof({runs, lane: 'python:0', head, currentRun: 99, currentAttempt: 1, repository: 'o/r',
  jobsFor: async id => runs.find(r => r.id === id).jobs, isAncestor: () => true, has: () => true, ...options});

test('a lane is proven only by its own newest success on an ancestor', async () => {
  assert.deepEqual(await proof([earlier(1, [job('python:0')]), earlier(2, [job('python:0', 'failure')])]), {base: tested, head: 'head1', run: 1});
  assert.equal((await proof([earlier(1, [job('python:0')]), earlier(2, [job('python:0')])])).run, 2);
  assert.equal(await proof([]), null);
  for (const conclusion of ['failure', 'cancelled', 'skipped', null]) assert.equal(await proof([earlier(1, [job('python:0', conclusion)])]), null, String(conclusion));
  assert.equal(await proof([earlier(1, [job('python:0')])], {isAncestor: () => false}), null, 'non-ancestor');
  assert.equal(await proof([earlier(1, [job('python-old:0'), job('python:1')])]), null, 'renamed lane');
  assert.equal(await proof([earlier(1, [job('python:0', 'success', {steps: []})])]), null, 'no receipt');
  assert.equal(await proof([earlier(1, [job('python:0')])], {has: () => false}), null, 'tested commit unavailable');
  assert.equal(await proof([earlier(1, [job('python:0')], {head_repository: {full_name: 'fork/r'}})]), null);
  assert.equal(await proof([earlier(99, [job('python:0')])]), null, 'the running attempt');
  assert.equal((await proof([earlier(99, [job('python:0')])], {currentAttempt: 2})).run, 99);
});

test('the default run leaves the qualification scripts to their own lanes', async () => {
  const {npmSuite} = await import('../scripts/test-affected.mjs');
  assert.deepEqual(npmSuite(['test/qualify-http-drivers.mjs', 'test/a.test.mjs']), ['test/a.test.mjs']);
});

test('a nested fixture selects its own verifier even with a computed filename', t => {
  const {root, write} = repository(t);
  const fixture = 'examples/api/books/data/books.csv';
  const verifier = 'examples/api/books/verify.test.mjs';
  write(fixture);
  write(verifier);
  write('examples/api/orders/verify.test.mjs');
  const result = select({root, changed: [fixture]});
  assert.equal(result.full, false);
  assert.deepEqual(result.tests, [verifier]);
});

// Bug: moving projects removed the published verifier commands and a scan of survivors stayed green.
// Fix: compare both layouts with the pre-move inventory and only schedule the topic folders.
test('legacy inputs and verifier commands still match their canonical projects', () => {
  execFileSync(process.execPath, ['scripts/ci/sync-example-inputs.mjs']);
});

test('the compatibility check fails if a published path disappears from Git', t => {
  const {root} = repository(t);
  const check = spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/ci/sync-example-inputs.mjs', import.meta.url))],
    {cwd: root, encoding: 'utf8'});
  assert.equal(check.status, 1);
  assert.match(check.stderr, /Missing compatibility input: examples\/apachebench\/build.sh/);
});

test('full discovery includes every original example verifier exactly once', () => {
  const {moves} = JSON.parse(readFileSync('site/navigation.json', 'utf8'));
  const inputs = readFileSync('test/fixtures/legacy-example-inputs.txt', 'utf8').trim().split(/\r?\n/);
  const shipped = execFileSync('git', ['ls-files', '-z', 'examples'], {encoding: 'utf8'}).split('\0')
    .filter(path => Object.hasOwn(moves, path.split('/').slice(0, 2).join('/')));
  assert.deepEqual(shipped, inputs);
  const original = inputs.filter(path => path.endsWith('/verify.test.mjs'));
  assert.equal(original.length, 17);
  const paths = pattern => globSync(pattern).map(file => file.replaceAll('\\', '/')).sort();
  assert.deepEqual(paths('examples/*/verify.test.mjs'), original);
  const actual = selection({env: {}}).tests.filter(path => path.startsWith('examples/'));
  const expected = original.map(path => moves[dirname(path)] + '/verify.test.mjs');
  assert.equal(new Set(expected).size, original.length);
  for (const file of expected) assert.ok(actual.includes(file), file);
  const {scripts} = JSON.parse(readFileSync('package.json', 'utf8'));
  for (const command of [scripts.test, scripts['test:qualification']]) {
    const [pattern] = command.match(/examples\/[^' ]+verify\.test\.mjs/);
    assert.deepEqual(paths(pattern), actual);
  }
  assert.deepEqual(actual, paths('examples/*/*/verify.test.mjs'));
});
