import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join, resolve} from 'node:path';
import {parse} from 'yaml';
import {incomplete} from '../scripts/ci/check-feature-evidence.mjs';

const workflow = file => parse(readFileSync('.github/workflows/' + file + '.yml', 'utf8'));
const labels = [
  'Shared engine and YAML', 'MiniPerf YAML keys (camelCase and kebab-case)', 'Schemas, fixtures and generated types',
  'CLI, JSON and exit codes', 'TUI and plain output', 'Library and extension SDK', 'Local MCP and assistant',
  'AI providers and installed agents, compile and runtime', 'Agent skill and examples',
  'Documentation, help and runnable examples', 'Adversarial simplicity review of syntax, YAML and examples',
  'Regression and integration tests', 'Managed workers and MaxoPerf integration',
  'MiniPerf unit tests', 'MiniPerf integration tests', 'MiniPerf local end-to-end tests',
  'MiniPerf native and package qualification, including skips', 'MaxoPerf use points and managed proof',
  'JMeter', 'k6 HTTP', 'k6 browser', 'Gatling', 'Locust', 'Selenium', 'Playwright',
];

test('the evidence job requires all 25 rows even if both template and PR drop the same label', () => {
  const template = readFileSync('.github/pull_request_template.md', 'utf8');
  const body = labels.map(label => '| ' + label + ' | changed | observed |').join('\n');
  const valid = (source, text) => {
    assert.deepEqual(incomplete(source, '').sort(), [...labels].sort());
    assert.deepEqual(incomplete(source, text), []);
  };
  valid(template, body);
  for (const label of labels) {
    const omit = text => text.split('\n').filter(line => !line.startsWith('| ' + label + ' |')).join('\n');
    assert.deepEqual(incomplete(template, omit(body)), [label]);
    assert.throws(() => valid(omit(template), omit(body)), assert.AssertionError);
  }
  const collapse = text => text.replace(/k6 (HTTP|browser)/g, 'k6');
  assert.throws(() => valid(collapse(template), collapse(body)), assert.AssertionError);
  assert.ok(workflow('feature-parity').jobs.evidence.steps.some(s => s.run === 'node scripts/ci/check-feature-evidence.mjs'));
});

const script = resolve('scripts/ci/qualification-gates.mjs');
function temporary(t) {
  const path = mkdtempSync(join(homedir(), '.mp-gate-'));
  t.after(() => rmSync(path, {recursive: true, force: true}));
  return path;
}
function run(args, cwd, env = {}) {
  const result = spawnSync(process.execPath, args, {cwd, env: {PATH: process.env.PATH, ...env}, timeout: 15000, encoding: 'utf8'});
  assert.ifError(result.error);
  assert.doesNotMatch(result.stdout + result.stderr, /secretPayload/);
  return result;
}

test('runner checks ownership, feature discovery and labels unconditionally and always publishes the matrix', () => {
  const {steps} = workflow('test').jobs.runner;
  const index = command => steps.findIndex(s => s.run?.includes(command) && !s.if);
  assert.equal(steps[0].with['fetch-depth'], 0);
  assert.ok(index('npm ci') >= 0 && index('npm run build') > index('npm ci'));
  for (const command of ['qualification-gates.mjs base', 'test-ownership.mjs', 'test/qualification-gates.test.mjs',
    'test/agent-parity.test.mjs', 'test/feature-matrix.test.mjs']) {
    assert.ok(index(command) > index('npm run build') && index(command) < index('npm run test:affected'), command);
  }
  const inventory = steps[index('test-ownership.mjs')];
  assert.deepEqual(inventory.env, {
    PR_BASE: '${{ github.event.pull_request.base.sha }}', PR_HEAD: '${{ github.event.pull_request.head.sha }}',
    BEFORE: '${{ github.event.before }}',
  });
  assert.match(inventory.run, /args=\(--base "\$base"\)/);
  assert.ok(inventory.run.includes('node scripts/ci/test-ownership.mjs "${args[@]}"'));
  const summary = steps.find(s => s.run?.includes('executor-matrix.mjs'));
  assert.equal(summary.if, 'always()');
  assert.match(summary.run, /node scripts\/ci\/executor-matrix.mjs >> "\$GITHUB_STEP_SUMMARY"/);
  const check = run(['scripts/ci/test-ownership.mjs'], '.');
  assert.equal(check.status, 0, check.stderr);
  for (const tier of ['unit', 'integration', 'local-e2e', 'qualification']) assert.ok(check.stdout.includes(tier + ':'));
});

test('the matrix reports open outcomes and rejects even the first attempted promotion', t => {
  const dir = temporary(t);
  copyFileSync('scripts/ci/executor-matrix.mjs', join(dir, 'executor-matrix.mjs'));
  const check = required => {
    writeFileSync(join(dir, 'executor-requirements.json'), JSON.stringify({schema: 1, advertised: [], required}));
    return run(['executor-matrix.mjs'], dir);
  };
  assert.match(check([]).stdout, /0 verified, 49 open/);
  const promoted = check([{cell: 'JM1', case: 'secretPayload'}]);
  assert.equal(promoted.status, 1);
  assert.match(promoted.stderr, /empty pin and promotion lists/);
});

test('baseline uses the exact prospective merge parents or the push before SHA, never an affected-tests base', t => {
  const dir = temporary(t);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=t@example.invalid', ...args],
    {cwd: dir, encoding: 'utf8'}).trim();
  git('init', '-q');
  const tree = git('mktree');
  const commit = (name, ...parents) => git('commit-tree', tree, '-m', name, ...parents.flatMap(p => ['-p', p]));
  const fork = commit('fork'), base = commit('base', fork), head = commit('head', fork), merge = commit('merge', base, head);
  git('update-ref', 'HEAD', merge);
  const check = (event, changes = {}) => run([script, 'base'], dir, {
    GITHUB_EVENT_NAME: event, GITHUB_SHA: merge, GITHUB_REF: 'refs/heads/main',
    PR_BASE: base, PR_HEAD: head, BEFORE: fork, MINIPERF_TEST_BASE: head, ...changes,
  });
  assert.equal(check('pull_request').stdout.trim(), base);
  assert.equal(check('push').stdout.trim(), fork);
  for (const change of [{PR_BASE: fork}, {PR_HEAD: base}, {GITHUB_SHA: head}, {PR_BASE: ''}])
    assert.equal(check('pull_request', change).status, 1);
  for (const BEFORE of ['0'.repeat(40), 'f'.repeat(40), commit('other'), merge, ''])
    assert.equal(check('push', {BEFORE}).status, 1);
  for (const event of ['schedule', 'workflow_dispatch', 'push']) {
    const current = check(event, {BEFORE: '', GITHUB_REF: event === 'push' ? 'refs/tags/v1' : 'refs/heads/main'});
    assert.equal(current.status, 0, current.stderr);
    assert.equal(current.stdout, '');
  }
});

const repository = 'MaxoPerf/miniperf';
const sha = execFileSync('git', ['rev-parse', 'HEAD'], {encoding: 'utf8'}).trim();
const workflows = {
  449179366: 'test', 449184069: 'native', 449218116: 'native-load',
  455853987: 'install-qualification', 449778121: 'desktop', 449848277: 'native-server-agent',
};

// Derive the independent expected fixture from actual matrices and GitHub's 100-character names.
function jobNames(file) {
  return Object.entries(workflow(file).jobs).flatMap(([name, job]) => {
    const matrix = job.strategy?.matrix;
    if (!matrix) return [name];
    if (!matrix.include) return Object.values(matrix)[0].map(os => name + ' (' + os + ')');
    return matrix.include.map(row => {
      if (row.platform) return 'Packaged native engines (' + row.platform + '-' + row.arch + ')';
      return (name + ' (' + Object.values(row).join(', ') + ')').slice(0, 97) + '...';
    });
  });
}

test('manual release prerequisite is read-only, main-only and passes its original authorization through qualification', () => {
  for (const [file, writer] of [['image-publish', 'publish'], ['cli-publish', 'stage']]) {
    const {jobs} = workflow(file);
    const {prerequisite, qualify} = jobs;
    assert.equal(prerequisite.if, "github.ref == 'refs/heads/main'");
    assert.deepEqual(prerequisite.permissions, {contents: 'read', actions: 'read'});
    const step = prerequisite.steps.find(s => s.id === 'checks');
    assert.equal(step.run, 'node scripts/ci/qualification-gates.mjs release');
    assert.equal(step.env.GH_TOKEN, '${{ github.token }}');
    assert.equal(qualify.needs, 'prerequisite');
    assert.equal(jobs[writer].needs, 'qualify');
    for (const field of ['repository', 'sha', 'run_id', 'run_attempt']) {
      assert.equal(prerequisite.outputs[field], '${{ steps.checks.outputs.' + field + ' }}');
      assert.equal(qualify.outputs[field], '${{ needs.prerequisite.outputs.' + field + ' }}');
      assert.equal(jobs[writer].env['APPROVED_' + field.toUpperCase()], '${{ needs.qualify.outputs.' + field + ' }}');
    }
  }
});

// Simulate only the two GitHub read endpoints. The production CLI still has to build and authenticate each request.
function simulatedApi({names, workflows, repository, sha, fault}) {
  const seen = new Set();
  globalThis.fetch = async (input, options) => {
    const url = new URL(input);
    const prefix = '/repos/' + repository + '/actions/';
    const path = url.pathname.slice(prefix.length);
    const query = url.searchParams;
    if (url.origin !== 'https://api.github.com' || !url.pathname.startsWith(prefix) ||
        options.headers.Authorization !== 'Bearer secretPayload' || !options.signal || options.method)
      throw Error('unexpected request');
    if (fault === 'denied') return new Response('secretPayload', {status: 403});
    if (fault === 'offline') throw Error('secretPayload');
    if (fault === 'invalid') return new Response('secretPayload');
    const page = Number(query.get('page'));
    const list = (key, rows) => Response.json({total_count: rows.length, [key]: rows.slice(page - 1, page)});
    const success = {status: 'completed', conclusion: 'success', head_sha: sha, run_attempt: 2};
    const run = path.match(/^workflows\/(\d+)\/runs$/);
    if (run) {
      const id = Number(run[1]);
      if (query.get('event') !== 'push' || query.get('branch') !== 'main' || query.get('head_sha') !== sha)
        throw Error('wrong query');
      const current = {...success, workflow_id: id, path: '.github/workflows/' + workflows[id] + '.yml',
        id, run_number: 4, event: 'push', head_branch: 'main', repository: {full_name: repository},
        head_repository: {full_name: repository}};
      const older = {...current, id: id + 1, run_number: 3};
      if (fault === 'missing run') return list('workflow_runs', []);
      if (fault === 'newer retry' && seen.has(url.href)) current.run_attempt++;
      seen.add(url.href);
      if (fault === 'workflow') current.workflow_id++;
      if (fault === 'fork') current.head_repository.full_name = 'other/repo';
      if (fault === 'sha') current.head_sha = 'f'.repeat(40);
      if (fault === 'branch') current.head_branch = 'other';
      if (fault === 'event') current.event = 'pull_request';
      if (fault === 'pending') current.status = 'in_progress';
      if (fault === 'failed run') current.conclusion = 'failure';
      return list('workflow_runs', [older, current]);
    }
    const [, id] = path.match(/^runs\/(\d+)\/attempts\/2\/jobs$/);
    const jobs = names[id].map((name, i) => ({...success, name, run_id: Number(id), id: 100 + i}));
    if (fault === 'stale') jobs[0].run_attempt--;
    if (fault === 'other run') jobs[0].run_id++;
    if (fault === 'other commit') jobs[0].head_sha = 'b'.repeat(40);
    if (fault === 'skipped') jobs[0].conclusion = 'skipped';
    if (fault === 'failed job') jobs[0].conclusion = 'failure';
    if (fault === 'missing job') jobs.pop();
    if (fault === 'duplicate') jobs.push({...jobs[0], id: 999});
    if (fault === 'truncated') return Response.json({total_count: 2, jobs: []});
    return list('jobs', jobs);
  };
}

test('only all 26 successful push jobs on the latest exact main attempt authorize release', t => {
  const dir = temporary(t);
  const names = Object.fromEntries(Object.entries(workflows).map(([id, file]) => [id, jobNames(file)]));
  assert.equal(Object.values(names).flat().length, 26);
  const output = join(dir, 'output');
  const check = (fault, overrides = {}) => {
    writeFileSync(output, '');
    const fixture = JSON.stringify({names, workflows, repository, sha, fault});
    const preload = 'data:text/javascript,' + encodeURIComponent('(' + simulatedApi + ')(' + fixture + ')');
    const result = run(['--import', preload, script, 'release'], '.', {
      GITHUB_REPOSITORY: repository, GITHUB_SHA: sha, GITHUB_RUN_ID: '51', GITHUB_RUN_ATTEMPT: '3',
      GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main', GH_TOKEN: 'secretPayload', GITHUB_OUTPUT: output,
      ...overrides,
    });
    if (result.status !== 0) assert.equal(readFileSync(output, 'utf8'), '');
    return result;
  };
  const passed = check();
  assert.equal(passed.status, 0, passed.stderr);
  assert.equal(readFileSync(output, 'utf8'), 'repository=' + repository + '\nsha=' + sha + '\nrun_id=51\nrun_attempt=3\n');
  for (const fault of ['workflow', 'fork', 'sha', 'branch', 'event', 'stale', 'other run', 'other commit', 'skipped',
    'newer retry', 'missing job', 'duplicate', 'missing run', 'failed run', 'truncated', 'invalid', 'offline']) {
    assert.equal(check(fault).status, 1, fault);
  }
  for (const [fault, guidance] of [['denied', /denied.*actions: read/i], ['pending', /pending.*wait/i],
    ['failed job', /failed.*re-run/i]]) {
    const result = check(fault);
    assert.equal(result.status, 1);
    assert.match(result.stderr, guidance);
  }
  for (const env of [{GITHUB_REPOSITORY: 'fork/miniperf'}, {GITHUB_REF: 'refs/tags/v1'}, {GITHUB_SHA: '0'.repeat(40)},
    {GITHUB_EVENT_NAME: 'pull_request'}, {GITHUB_RUN_ATTEMPT: ''}]) assert.equal(check('', env).status, 1);
});
