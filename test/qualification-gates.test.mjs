// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join, resolve} from 'node:path';
import {parse} from 'yaml';

const workflow = file => parse(readFileSync('.github/workflows/' + file + '.yml', 'utf8'));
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
  for (const writer of ['publish', 'stage']) {
    const {jobs} = workflow('cli-publish');
    const {prerequisite, qualify} = jobs;
    assert.ok(prerequisite.if.includes("github.ref == 'refs/heads/main'"));
    assert.deepEqual(prerequisite.permissions, {contents: 'read', actions: 'read'});
    const step = prerequisite.steps.find(s => s.id === 'checks');
    assert.equal(step.run, 'node scripts/ci/qualification-gates.mjs release');
    assert.equal(step.env.GH_TOKEN, '${{ github.token }}');
    assert.equal(qualify.needs, 'prerequisite');
    assert.ok(jobs[writer].needs.includes('qualify'));
    for (const field of ['repository', 'sha', 'run_id', 'run_attempt']) {
      assert.equal(prerequisite.outputs[field], '${{ steps.checks.outputs.' + field + ' }}');
      assert.equal(qualify.outputs[field], '${{ needs.prerequisite.outputs.' + field + ' }}');
      assert.equal(jobs[writer].env['APPROVED_' + field.toUpperCase()], '${{ needs.qualify.outputs.' + field + ' }}');
    }
  }
});

// Simulate the clock and two GitHub read endpoints. The CLI must build and authenticate each request.
function simulatedApi({names, workflows, repository, sha, fault}) {
  const seen = new Set();
  let elapsed = 0;
  Date.now = () => elapsed;
  globalThis.setTimeout = (resolve, ms) => {
    elapsed += ms;
    console.log('elapsed', elapsed);
    resolve();
  };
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
    const retry = fault === 'failed then green' || fault === 'failed retry';
    const attempt = id => workflows[id] === 'test' && retry && (elapsed || fault === 'failed retry') ? 3 : 2;
    const run = path.match(/^workflows\/(\d+)\/runs$/);
    if (run) {
      const id = Number(run[1]);
      if (query.get('event') !== 'push' || query.get('branch') !== 'main' || query.get('head_sha') !== sha)
        throw Error('wrong query');
      const current = {...success, workflow_id: id, path: '.github/workflows/' + workflows[id] + '.yml',
        id, run_number: 4, event: 'push', head_branch: 'main', repository: {full_name: repository},
        head_repository: {full_name: repository}};
      const older = {...current, id: id + 1, run_number: 3};
      current.run_attempt = attempt(id);
      if (workflows[id] === 'test') {
        if (fault === 'pending then green' && !elapsed) current.status = 'in_progress';
        if ((fault === 'failed then green' && !elapsed) || fault === 'failed retry') current.conclusion = 'failure';
      }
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
    const [, id, number] = path.match(/^runs\/(\d+)\/attempts\/(\d+)\/jobs$/);
    if (fault === 'late response') elapsed = 180 * 60000;
    if (Number(number) !== attempt(id)) throw Error('wrong attempt');
    if (page === 1) console.log('jobs', workflows[id], number);
    const jobs = names[id].map((name, i) => ({...success, name, run_id: Number(id), run_attempt: attempt(id), id: 100 + i}));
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

const workflowRef = file => repository + '/.github/workflows/' + file + '.yml@refs/heads/main';
const push = {GITHUB_EVENT_NAME: 'push', GITHUB_WORKFLOW_REF: workflowRef('cli-publish'), GITHUB_WORKFLOW_SHA: sha};
function gate(t) {
  const dir = temporary(t);
  const names = Object.fromEntries(Object.entries(workflows).map(([id, file]) => [id, jobNames(file)]));
  assert.equal(Object.values(names).flat().length, 26);
  const output = join(dir, 'output');
  return (fault, overrides = {}, mode = 'release') => {
    writeFileSync(output, '');
    const fixture = JSON.stringify({names, workflows, repository, sha, fault});
    const preload = 'data:text/javascript,' + encodeURIComponent('(' + simulatedApi + ')(' + fixture + ')');
    const result = run(['--import', preload, script, mode], mode === 'confirm' ? dir : '.', {
      GITHUB_REPOSITORY: repository, GITHUB_SHA: sha, GITHUB_RUN_ID: '51', GITHUB_RUN_ATTEMPT: '3',
      GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main', GH_TOKEN: 'secretPayload', GITHUB_OUTPUT: output,
      ...overrides,
    });
    assert.equal(readFileSync(output, 'utf8'), result.status !== 0 || mode === 'confirm' ? '' :
      'repository=' + repository + '\nsha=' + sha + '\nrun_id=51\nrun_attempt=3\n');
    return result;
  };
}

test('only all 26 successful push jobs on the latest exact main attempt authorize release', t => {
  const check = gate(t);
  const passed = check();
  assert.equal(passed.status, 0, passed.stderr);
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

test('automatic promotion waits for pending checks and the exact successful rerun of a failed suite', t => {
  // Bug: the push gate exited at the first failed attempt, stranding a later green rerun.
  // Fix: keep waiting within the original deadline and require all jobs on the new attempt.
  const check = gate(t);
  for (const [fault, number] of [['pending then green', 2], ['failed then green', 3]]) {
    const result = check(fault, push);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /elapsed 60000/);
    if (number === 3) assert.match(result.stdout, /::warning::test.yml attempt 2 failed.*re-run/i);
    assert.deepEqual(result.stdout.match(/jobs test \d+/g), ['jobs test ' + number]);
  }
  for (const fault of ['pending', 'failed run']) {
    const result = check(fault, push);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /timed out/i);
    assert.match(result.stdout, /elapsed 10800000\s*$/);
    assert.doesNotMatch(result.stdout, /jobs test/);
  }
  for (const ref of [workflowRef('image-publish'), workflowRef('cli-publish').replace('/main', '/other')])
    assert.equal(check('', {...push, GITHUB_WORKFLOW_REF: ref}).status, 1);
  assert.match(check('late response', push).stderr, /timed out/i);
  for (const fault of ['fork', 'stale', 'denied']) {
    const result = check(fault, push);
    assert.equal(result.status, 1);
    assert.doesNotMatch(result.stdout, /elapsed/);
  }
});

test('checkout-free writer confirmation checks the exact main workflow and rejects a superseding retry immediately', t => {
  // Bug: the writer could use an earlier approval after a failed retry during packaging.
  // Fix: confirm from the protected workflow revision and re-read all current attempts without waiting.
  const check = gate(t);
  const dispatch = {...push, GITHUB_EVENT_NAME: 'workflow_dispatch'};
  for (const env of [push, dispatch, {...dispatch, GITHUB_WORKFLOW_REF: workflowRef('image-publish')}]) {
    const result = check('', env, 'confirm');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.match(/jobs .* 2/g)?.length, 6);
    for (const fault of ['failed retry', 'pending', 'newer retry', 'stale']) {
      const denied = check(fault, env, 'confirm');
      assert.equal(denied.status, 1, fault);
      assert.doesNotMatch(denied.stdout, /elapsed/);
    }
  }
  for (const env of [{...push, GITHUB_WORKFLOW_SHA: 'b'.repeat(40)}, {...push, GITHUB_WORKFLOW_REF: workflowRef('image-publish')},
    {...dispatch, GITHUB_WORKFLOW_REF: workflowRef('test')}, {...dispatch, GITHUB_WORKFLOW_SHA: ''}])
    assert.equal(check('', env, 'confirm').status, 1);
});
