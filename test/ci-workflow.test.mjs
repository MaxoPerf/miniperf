// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import {parse} from 'yaml';

const read = path => readFileSync(path, 'utf8');
const source = read('.github/workflows/ci.yml'), workflow = parse(source), {jobs} = workflow;
const {groups} = JSON.parse(read('scripts/ci/test-plan.json'));
const legs = readdirSync('scripts/ci/legs').map(name => 'scripts/ci/legs/' + name);
// The scripts of scripts/ci/legs that a group starts, also through another one.
const scriptsOf = text => legs.filter(path => text.includes(path)).flatMap(path => [path, ...scriptsOf(read(path).replaceAll(path, ''))]);
const started = group => scriptsOf(`${group.command} ${group.prepare}`);

test('one workflow has one test job between the plan and the result', () => {
  assert.deepEqual(Object.keys(jobs), ['plan', 'toolbox', 'test', 'ci-result']);
  assert.deepEqual([jobs.test.needs, jobs['ci-result'].needs], [['plan', 'toolbox'], ['plan', 'test']]);
  assert.deepEqual([jobs.test.strategy['fail-fast'], jobs.test.strategy.matrix], [false, '${{ fromJSON(needs.plan.outputs.matrix) }}']);
});

test('the result is never skipped and records its commit only after every check', () => {
  const result = jobs['ci-result'], receipt = result.steps.at(-1), checked = result.steps.find(step => step.env?.PLAN);
  assert.equal(result.if, 'always()');
  assert.deepEqual(checked.env, {PLAN: '${{ needs.plan.result }}', TEST: '${{ needs.test.result }}'});
  assert.match(checked.run, /test "\$PLAN \$TEST" = "success success"/);
  assert.ok(result.steps.some(step => step.run?.includes('node scripts/ci/collect-results.mjs reports plan.json')));
  // Without a condition of their own, both run only when all steps before them passed.
  assert.deepEqual([checked.if, receipt.if], [undefined, undefined]);
  assert.equal(receipt.name, 'affected-tests [ci-result] @${{ github.sha }}');
  // Only the checkout may fail: the next step then checks out the same commit without the action, and must pass.
  for (const {steps, ...job} of Object.values(jobs)) {
    assert.ok(!job['continue-on-error']);
    steps.forEach((step, i) => {
      if (!step['continue-on-error']) return;
      const {run, if: condition, 'continue-on-error': hidden} = steps[i + 1];
      assert.deepEqual([step.uses, condition, hidden], ['actions/checkout@v4', `steps.${step.id}.outcome == 'failure'`, undefined]);
      assert.match(run, /git checkout -q --force "\$GITHUB_SHA"/);
    });
  }
});

test('a rerun replaces the artifacts of an earlier attempt', () => {
  const uploads = Object.values(jobs).flatMap(job => job.steps).filter(step => step.uses?.startsWith('actions/upload-artifact@'));
  assert.deepEqual(uploads.map(step => [step.with.name, step.with.overwrite]),
    [['plan', true], ['dist', true], ['report-${{ matrix.name }}', true], ['test-results', true]]);
});

test('no name pattern selects tests in the workflow or on Linux', () => {
  assert.ok(!source.includes('test-name-pattern'));
  for (const group of groups.filter(group => group.command && group.runner.startsWith('ubuntu')))
    for (const text of [group.command, ...started(group).map(read)]) assert.ok(!text.includes('test-name-pattern'), group.name);
});

test('every leg script is started by a leg and records its tests', () => {
  assert.deepEqual([...new Set(groups.filter(group => group.command).flatMap(started))].sort(), legs);
  for (const path of legs) {
    const count = pattern => read(path).match(pattern)?.length ?? 0;
    assert.equal(count(/--test(?=[' ])/g), count(/--test-reporter=\.\/scripts\/ci\/require-all-tests\.mjs/g), path);
  }
});

test('the selection starts from the last commit where the result passed', () => {
  const {steps} = jobs.plan, resolve = steps.findIndex(step => step.run === 'node scripts/test-affected.mjs resolve');
  assert.ok(resolve >= 0 && resolve < steps.findIndex(step => step.run === 'node scripts/ci/plan-tests.mjs plan'));
  const lane = steps[resolve].env.MINIPERF_LANE;
  assert.equal(lane, 'ci-result');
  assert.ok(jobs['ci-result'].steps.at(-1).name.startsWith(`affected-tests [${lane}] @`));
});

test('each machine gets the runtimes of its leg and the commit before the change', () => {
  const setup = action => jobs.test.steps.find(step => step.uses?.startsWith(action));
  assert.equal(setup('actions/setup-node@').with['node-version'], '${{ matrix.node }}');
  assert.deepEqual([setup('actions/setup-java@').if, setup('actions/setup-java@').with['java-version']], ['matrix.java', '${{ matrix.java }}']);
  assert.deepEqual([setup('actions/setup-python@').if, setup('actions/setup-python@').with['python-version']], ['matrix.python', '${{ matrix.python }}']);
  assert.equal(setup('./.github/actions/toolbox').if, 'matrix.toolbox');
  const prepare = jobs.test.steps.find(step => step.env?.PREPARE);
  assert.deepEqual([prepare.if, prepare.env.PREPARE], ['matrix.prepare', '${{ matrix.prepare }}']);
  assert.match(prepare.run, /limited\.sh[^]*bash "\$PREPARE"[^]*^limited prepare$/m);
  assert.deepEqual([jobs.test['runs-on'], jobs.test.container], ['${{ matrix.runner }}', '${{ matrix.container }}']);
  assert.equal(jobs.test.env.BEFORE, '${{ github.event.pull_request.base.sha || github.event.before }}');
});

test('pull request code gets no write access or stored token, no secret but the one that reads our download cache, and no expression is part of a script', () => {
  assert.deepEqual(workflow.permissions, {actions: 'read', contents: 'read'});
  assert.ok(!('pull_request_target' in workflow.on));
  assert.equal(source.match(/\bsecrets\b/g).length, source.match(/^ {10}password: \$\{\{ secrets\.CI_CACHE_PASSWORD \}\}$/gm).length);
  for (const job of Object.values(jobs)) {
    assert.equal(job.permissions, undefined);
    for (const step of job.steps) {
      if (step.with?.password) assert.equal(step.uses, './.github/actions/download-cache');
      if (step.uses?.startsWith('actions/checkout@')) assert.equal(step.with['persist-credentials'], false);
      assert.ok(!step.run?.includes('${{'), step.run);
    }
  }
});
