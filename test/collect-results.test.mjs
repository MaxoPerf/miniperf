// tier: integration
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {existsSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {collect} from '../scripts/ci/collect-results.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const A = 'test/a.test.mjs', B = 'test/b.test.mjs';
const ran = file => ({ran: file});
const record = (file, name, status = 'pass', extra = {}) => ({file, name, nesting: 0, status, reason: '', ms: 1000, ...extra});
const skipped = (file, name, reason = 'no k6') => record(file, name, 'skip', {reason, ms: 0});
const exception = (extra = {}) => ({file: A, test: 'works', reason: 'Needs a paid model', owner: 'someone', expires: '2027-03-31', ...extra});
const run = (legs, {selected = [A], full = true, names = Object.keys(legs), ...rest} = {}) => collect({
  reports: Object.fromEntries(Object.entries(legs).map(([leg, records]) => [leg, records.map(r => JSON.stringify(r) + '\n').join('')])),
  plan: {full, selected, legs: names.map(name => ({name, runner: name.startsWith('arm') ? 'arm' : 'x64'}))},
  exceptions: [], today: '2027-01-01', files: selected, mcpFiles: ['test/mcp.test.mjs'], mcpTools: () => assert.fail('not needed'), ...rest,
});
const check = async (result, problems, warnings = []) => {
  const {problems: p, warnings: w} = await result;
  assert.deepEqual([p, w], [problems, warnings]);
};

test('R1 a failed test fails, also in a file that was not selected', async () => {
  await check(run({x: [ran(A), record(A, 'works', 'fail')], y: [ran(A), record(A, 'works')]}), [`failed: ${A} > works (x)`]);
  await check(run({x: [ran(A), record(A, 'works'), record(B, 'other', 'fail')]}, {full: false}), [`failed: ${B} > other (x)`]);
});

test('R2 a test that only skips is named, in a partial run only for selected files', async () => {
  const legs = {x: [ran(A), skipped(A, 'k6 > runs'), record(A, 'jmeter > runs')], y: [ran(A), record(A, 'k6 > runs', 'todo')]};
  await check(run(legs), [`ran nowhere: ${A} > k6 > runs: no k6`]);
  await check(run({x: [ran(A), record(A, 'later', 'todo')]}), [`ran nowhere: ${A} > later: todo`]);
  const partial = {x: [ran(A), record(A, 'works'), ran(B), skipped(B, 'other')]};
  await check(run(partial, {full: false}), []);
  await check(run(partial, {selected: [A, B], full: false}), [`ran nowhere: ${B} > other: no k6`]);
  await check(run({x: [ran(A), skipped('dist/reader-conformance.js', 'reads')]}), ['ran nowhere: dist/reader-conformance.js > reads: no k6']);
});

test('R3 a valid exception allows the skip and is listed', async () => {
  for (const name of ['works', '*']) {
    const options = {exceptions: [exception({test: name})]};
    await check(run({x: [ran(A), skipped(A, 'works')]}, options), []);
    const {summary} = await run({x: [ran(A), skipped(A, 'works')]}, options);
    assert.ok(summary.includes(`- ${A} > ${name}: Needs a paid model (someone, until 2027-03-31)`), summary);
  }
  await check(run({x: [ran(A), skipped(A, 'works'), skipped(A, 'other')]}, {exceptions: [exception()]}), [`ran nowhere: ${A} > other: no k6`]);
});

test('R4 a skip in one leg and a pass in another is fine', async () => {
  await check(run({x: [ran(A), skipped(A, 'works')], y: [ran(A), record(A, 'works')]}), []);
});

test('a skip on the only machine of a kind is named, also when another kind passed', async () => {
  const legs = {x: [ran(A), record(A, 'works')], arm: [ran(A), skipped(A, 'works')]};
  const arm = exception({runner: 'arm'});
  await check(run(legs), [`ran nowhere on arm: ${A} > works: no k6`]);
  for (const test of ['works', '*']) await check(run(legs, {exceptions: [{...arm, test}]}), []);
  await check(run({...legs, arm2: [ran(A), record(A, 'works')]}, {exceptions: [arm]}), [`exception no longer needed: ${A} > works on arm`]);
  await check(run({x: legs.arm, arm: legs.arm}, {exceptions: [arm]}), [`ran nowhere: ${A} > works: no k6`]);
  await check(run(legs, {exceptions: [exception({runner: 7})]}), [`invalid exception: ${JSON.stringify(exception({runner: 7}))}`, `ran nowhere on arm: ${A} > works: no k6`]);
});

test('a skipped test that a helper defines is named', async () => {
  await check(run({x: [ran(A), skipped('test/helper.mjs', 'shared')]}, {full: false}), ['ran nowhere: test/helper.mjs > shared: no k6']);
});

test('R5 a selected file that no leg started has no report', async () => {
  const legs = {x: [ran(A), record(A, 'works')]};
  await check(run(legs, {selected: [A, B]}), [`no report: ${B}`]);
  await check(run(legs, {selected: [A, B], full: false}), [`no report: ${B}`]);
  await check(run(legs, {selected: [A, 'test/qualify-mcp.mjs']}), []);
  await check(run(legs, {selected: [A, B], exceptions: [exception({file: B, test: '*'})]}), []);
  await check(run({x: [ran(A), record('dist/reader-conformance.js', 'reads')]}), []);
});

test('R6 a planned leg without a report fails, an empty report does not', async () => {
  const legs = {x: [ran(A), record(A, 'works')], command: []};
  await check(run(legs), []);
  await check(run(legs, {names: ['x', 'command', 'gone']}), ['no report from gone']);
});

test('R7 and R9 an expired exception fails a full run and warns in a partial one', async () => {
  const legs = {x: [ran(A), skipped(A, 'works')]};
  const message = `exception expired: ${A} > works (2026-12-31)`;
  const exceptions = [exception({expires: '2026-12-31'})];
  await check(run(legs, {exceptions}), [message]);
  await check(run(legs, {exceptions, full: false}), [], [message]);
  await check(run(legs, {exceptions: [exception({expires: '2027-01-01'})]}), []);
});

test('R8 and R9 an exception nobody needs fails a full run and warns in a partial one', async () => {
  const legs = {x: [ran(A), record(A, 'works')]};
  const message = `exception no longer needed: ${A} > works`;
  await check(run(legs, {exceptions: [exception()]}), [message]);
  await check(run(legs, {exceptions: [exception()], full: false}), [], [message]);
  await check(run(legs, {exceptions: [exception({test: 'gone'})]}), [`exception no longer needed: ${A} > gone`]);
  // A partial run says nothing about a file it did not select.
  await check(run(legs, {exceptions: [exception({file: B})], full: false, files: [A, B]}), []);
  await check(run(legs, {exceptions: [exception({test: '*'})]}), [`exception no longer needed: ${A} > *`]);
  await check(run(legs, {exceptions: [exception({file: B, test: '*'})]}), [`exception no longer needed: ${B} > *`]);
});

test('R10 an incomplete exception fails every run', async () => {
  const legs = {x: [ran(A), skipped(A, 'works')]};
  for (const bad of [{file: ''}, {test: undefined}, {reason: ' '}, {owner: undefined}, {expires: 'soon'}, {expires: '2027-02-31'}])
    for (const full of [true, false]) {
      const {problems} = await run(legs, {full, exceptions: [exception(bad)]});
      assert.ok(problems.includes('invalid exception: ' + JSON.stringify(exception(bad))), problems.join('\n'));
    }
});

test('R11 a full run plans every test file of the repository', async () => {
  const legs = {x: [ran(A), record(A, 'works')]};
  const files = [A, B, 'test/helper.mjs', 'examples/x/y/verify.test.mjs'];
  await check(run(legs, {files}), [`file not planned: ${B}`, 'file not planned: examples/x/y/verify.test.mjs']);
  await check(run(legs, {files, full: false}), []);
});

test('R12 every MCP tool needs a successful call when all MCP test files were planned', async () => {
  const legs = {x: [ran(A), record(A, 'works'), {mcpTool: 'run_start'}], y: [ran(B), record(B, 'works'), {mcpTool: 'plan'}]};
  const options = {selected: [A, B], mcpFiles: [A, B]};
  await check(run(legs, {...options, mcpTools: async () => ['plan', 'run_start']}), []);
  await check(run(legs, {...options, mcpTools: async () => ['plan', 'run_stop']}), ['MCP tool without a successful client call: run_stop']);
  await check(run(legs, {...options, mcpFiles: [A, 'test/mcp.test.mjs']}), []);
});

test('R13 a selected file that defines no test anywhere fails', async () => {
  const empty = [ran(A), record(A, A, 'empty')];
  await check(run({x: empty, y: empty}), [`no tests in: ${A}`]);
  await check(run({x: empty, y: [ran(A), record(A, 'works')]}), []);
});

test('foreign records are ignored and an unreadable line fails', async () => {
  await check(run({x: [ran(A), record(A, 'works'), ran('../../tmp/f/case.test.mjs'), record('../../tmp/f/case.test.mjs', 'planted', 'fail'),
    record('C:/tmp/case.test.mjs', 'planted', 'skip'), record('scripts/helper.mjs', 'planted', 'fail')]}), []);
  const plan = {full: true, selected: [A], legs: [{name: 'x'}]};
  for (const line of ['{"file":"test/a.te', 'null', '{"file":"test/a.test.mjs","name":"works"}']) {
    const reports = {x: [ran(A), record(A, 'works')].map(r => JSON.stringify(r)).join('\n') + '\n' + line + '\n'};
    await check(collect({reports, plan, exceptions: [], today: '2027-01-01', files: [A], mcpFiles: [B]}), ['unreadable report line: x:3']);
  }
});

test('durations take the longest leg and count only passed top-level tests', async () => {
  const {durations, summary} = await run({
    x: [ran(A), record(A, 'p > c', 'pass', {nesting: 1, ms: 9000}), record(A, 'p', 'pass', {ms: 9100}), record(A, 'q', 'pass', {ms: 50000}), skipped(A, 's')],
    y: [ran(A), record(A, 'p', 'pass', {ms: 9100}), record(A, 's', 'pass', {ms: 100})],
  });
  assert.deepEqual(durations, {[A]: 59.1});
  assert.match(summary, /\| x \| 3 \| 0 \| 1 \| 0 \|/);
  assert.match(summary, /\| test\/a\.test\.mjs \| 59\.1 \|/);
});

// A small repository with the real scripts, so its test files count as repository tests.
function repository(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'mp-collect-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  for (const path of ['scripts/test-affected.mjs', 'scripts/test-files.mjs', 'scripts/ci/require-all-tests.mjs', 'scripts/ci/collect-results.mjs']) {
    mkdirSync(dirname(join(root, path)), {recursive: true});
    copyFileSync(join(repo, path), join(root, path));
  }
  mkdirSync(join(root, 'test'));
  mkdirSync(join(root, 'reports'));
  files = {'test/qualify-mcp.mjs': "import './mcp.test.mjs';\n", 'test/unrun-tests.json': '[]', ...files};
  for (const [path, text] of Object.entries(files)) writeFileSync(join(root, path), text);
  execFileSync('git', ['init', '-q'], {cwd: root});
  execFileSync('git', ['add', 'test'], {cwd: root});
  const node = (args, env = {}) => {
    env = {...process.env, ...env};
    delete env.NODE_TEST_CONTEXT;
    const child = spawnSync(process.execPath, args, {cwd: root, env, encoding: 'utf8', timeout: 30_000});
    assert.ifError(child.error);
    return child;
  };
  const leg = (name, tests, env) => node(['--test', '--test-reporter=./scripts/ci/require-all-tests.mjs', ...tests],
    {MINIPERF_TEST_REPORT: join(root, 'reports', name + '.ndjson'), ...env});
  const lines = name => readFileSync(join(root, 'reports', name + '.ndjson'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  return {root, node, leg, lines};
}

test('the reporter writes one record per test and does not fail on a skip', t => {
  const {leg, lines} = repository(t, {
    [A]: `import test, {describe, it} from 'node:test';
for (const engine of ['k6', 'jmeter']) test(engine, async t => { await t.test('runs', {skip: engine === 'jmeter' && 'no jmeter'}, () => {}); });
describe('suite', {concurrency: true}, () => {
  it('slow', () => new Promise(done => setTimeout(done, 50)));
  it('fast', () => {});
});
test.todo('later');
`,
    'test/helped.test.mjs': "import './helper.mjs';\n",
    'test/helper.mjs': "import test from 'node:test';\ntest('from the helper', () => {});\n",
    'test/empty.test.mjs': '',
    'test/broken.test.mjs': "import test from 'node:test';\ntest('wrong', () => { throw Error('mismatch'); });\n",
  });
  const good = leg('x', [A, 'test/helped.test.mjs', 'test/empty.test.mjs']);
  assert.equal(good.status, 0, good.stdout + good.stderr);
  assert.ok(good.stdout.includes('# skipped 1\n'), good.stdout);
  const records = lines('x');
  assert.deepEqual(records.filter(r => r.ran).map(r => r.ran).sort(), [A, 'test/empty.test.mjs', 'test/helped.test.mjs']);
  const tests = records.filter(r => !r.ran);
  for (const r of tests) assert.equal(typeof r.ms, 'number');
  const row = (file, name, nesting = 0, status = 'pass', reason = '') => ({file, name, nesting, status, reason});
  assert.deepEqual(tests.map(({ms, ...r}) => r).sort((a, b) => a.file < b.file ? -1 : a.file > b.file ? 1 : 0), [
    row(A, 'k6 > runs', 1), row(A, 'k6'), row(A, 'jmeter > runs', 1, 'skip', 'no jmeter'), row(A, 'jmeter'),
    row(A, 'suite > slow', 1), row(A, 'suite > fast', 1), row(A, 'suite'), row(A, 'later', 0, 'todo'),
    row('test/empty.test.mjs', 'test/empty.test.mjs', 0, 'empty'),
    row('test/helper.mjs', 'from the helper'),
  ]);
  assert.equal(leg('y', ['test/broken.test.mjs']).status, 1);
  assert.equal(lines('y').find(r => r.name === 'wrong').status, 'fail');
});

test('the reporter writes / for a Windows path', async t => {
  const {root} = repository(t, {});
  const {default: reporter} = await import(new URL('../scripts/ci/require-all-tests.mjs', import.meta.url));
  const report = join(root, 'windows.ndjson'), before = process.env.MINIPERF_TEST_REPORT;
  process.env.MINIPERF_TEST_REPORT = report;
  t.after(() => before === undefined ? delete process.env.MINIPERF_TEST_REPORT : process.env.MINIPERF_TEST_REPORT = before);
  const data = {name: 'works', nesting: 0, testNumber: 1, file: join(repo, 'test\\a.test.mjs'), details: {duration_ms: 1}};
  for await (const _ of reporter((async function* () { yield {type: 'test:start', data}; yield {type: 'test:pass', data}; })()));
  assert.equal(JSON.parse(readFileSync(report, 'utf8')).file, A);
});

test('two real runs are joined', t => {
  const {root, leg, node} = repository(t, {
    [A]: "import test from 'node:test';\ntest('works', {skip: !process.env.TOOL && 'no tool'}, () => {});\n",
  });
  writeFileSync(join(root, 'plan.json'), JSON.stringify({full: true, reason: '', selected: [A, 'test/qualify-mcp.mjs'], legs: [{name: 'x'}, {name: 'y'}]}));
  assert.equal(leg('x', [A]).status, 0);
  assert.equal(leg('y', [A], {TOOL: '1'}).status, 0);
  const joined = node(['scripts/ci/collect-results.mjs', 'reports', 'plan.json']);
  assert.equal(joined.status, 0, joined.stdout + joined.stderr);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(root, 'test-results/durations.json'), 'utf8'))), [A]);
  assert.equal(leg('strict', [A], {MINIPERF_NO_SKIPS: '1'}).status, 1);
  rmSync(join(root, 'reports/y.ndjson'));
  rmSync(join(root, 'test-results/durations.json'));
  const missing = node(['scripts/ci/collect-results.mjs', 'reports', 'plan.json']);
  assert.equal(missing.status, 1);
  assert.equal(missing.stderr, `no report from y\nran nowhere: ${A} > works: no tool\n`);
  assert.equal(existsSync(join(root, 'test-results/durations.json')), false, 'the next plan would use incomplete durations');
  assert.match(readFileSync(join(root, 'test-results/summary.md'), 'utf8'), /ran nowhere: test\/a\.test\.mjs/);
  // The command itself reads the exceptions, today's date and the list of MCP tools.
  writeFileSync(join(root, 'scripts/agent-tools.mjs'), "export const catalog = async () => ({names: ['run_plan']});\n");
  writeFileSync(join(root, 'test/qualify-mcp.mjs'), "import './a.test.mjs';\n");
  writeFileSync(join(root, 'test/unrun-tests.json'), JSON.stringify([exception({expires: '2020-01-01'})]));
  writeFileSync(join(root, 'plan.json'), JSON.stringify({full: true, reason: '', selected: [A, 'test/qualify-mcp.mjs'], legs: [{name: 'x'}]}));
  assert.equal(node(['scripts/ci/collect-results.mjs', 'reports', 'plan.json']).stderr,
    `exception expired: ${A} > works (2020-01-01)\nMCP tool without a successful client call: run_plan\n`);
});

test('the next round leaves out what passed, and nothing of a machine that broke', async () => {
  const legs = [{name: 'one', runner: 'x64', runs: [{files: [A, B]}]}, {name: 'two', runner: 'x64', runs: [{files: ['test/c.test.mjs']}]}, {name: 'tool', runner: 'x64'}, {name: 'broken', runner: 'x64'}];
  const {passed} = await run({
    one: [ran(A), record(A, 'works'), ran(B), record(B, 'works', 'fail'), {leg: 'one', ok: false}],
    two: [ran('test/c.test.mjs'), record('test/c.test.mjs', 'works'), {leg: 'two', ok: false}], // red for another reason
    tool: [{leg: 'tool', ok: true}], broken: [{leg: 'broken', ok: true}, {leg: 'broken', ok: false}],
  }, {plan: {full: false, selected: [A, B, 'test/c.test.mjs'], legs, passed: {files: ['test/d.test.mjs'], legs: ['old']}}});
  assert.deepEqual(passed, {files: ['test/d.test.mjs', A], legs: ['old', 'tool']});
});
