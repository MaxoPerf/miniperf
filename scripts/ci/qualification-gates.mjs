import {execFileSync} from 'node:child_process';
import {appendFileSync} from 'node:fs';

// Numeric id and name of ci.yml, and the job that fails unless the plan, every machine and every test passed.
const workflows = [[466232220, 'ci', ['ci-result']]];

const repository = 'MaxoPerf/miniperf';
const {GITHUB_SHA: sha, GITHUB_REF: ref, GITHUB_EVENT_NAME: event, GITHUB_RUN_ID: run, GITHUB_RUN_ATTEMPT: attempt,
  GITHUB_REPOSITORY, GITHUB_OUTPUT, GH_TOKEN} = process.env;
class Denied extends Error {}
class AwaitingChecks extends Denied {}
class Unreachable extends AwaitingChecks {}
function requireCheck(ok, message) {
  if (!ok) throw new Denied(message);
}
const commit = value => /^(?!0{40})[a-f0-9]{40}$/.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
const git = (...args) => execFileSync('git', args, {encoding: 'utf8', stdio: 'pipe', timeout: 10000}).trim();

// A request or answer that the network cuts off says nothing about the checks. Bad JSON does: the caller refuses it.
const unreachable = error => {
  if (error instanceof SyntaxError) throw error;
  throw new Unreachable('GitHub cannot be reached. Check the connection and retry.');
};

async function pages(path, key, signal) {
  const rows = [];
  let total;
  for (let page = 1; page <= 10; page++) {
    const url = new URL('https://api.github.com/repos/' + repository + '/actions/' + path);
    // GitHub answers 502 after 10 seconds, and 100 jobs of a repeated run take longer than that.
    url.searchParams.set('per_page', '30');
    url.searchParams.set('page', page);
    const response = await fetch(url, {headers: {Authorization: 'Bearer ' + GH_TOKEN}, redirect: 'error', signal}).catch(unreachable);
    requireCheck(![401, 403, 404].includes(response.status), 'Metadata access denied. Check actions: read and API limits.');
    if (response.status >= 500) throw new Unreachable('GitHub answered ' + response.status + '. Check GitHub status and retry.');
    requireCheck(response.ok, 'Cannot read Actions metadata. Check GitHub status and retry.');
    const data = await response.json().catch(unreachable);
    if (page === 1) total = data.total_count;
    requireCheck(Number.isSafeInteger(total) && total >= 0 && total === data.total_count && Array.isArray(data[key]),
      'Invalid Actions metadata. Check the API response format.');
    rows.push(...data[key]);
    if (rows.length === total) {
      requireCheck(rows.every(row => positive(row.id)) && new Set(rows.map(row => row.id)).size === rows.length,
        'Invalid or duplicate Actions IDs. Check the workflow and retry.');
      return rows;
    }
    if (!data[key].length || rows.length > total) break;
  }
  throw new Denied('Incomplete Actions metadata. Check pagination and retry.');
}

function success(result, name) {
  if (['queued','in_progress','pending','requested','waiting'].includes(result.status))
    throw new AwaitingChecks(name + ' pending. Wait for the push checks to finish.');
  requireCheck(result.status === 'completed', name + ' has an unknown state.');
  if (['failure', 'cancelled', 'timed_out', 'action_required'].includes(result.conclusion))
    throw new AwaitingChecks('::warning::' + name + ' attempt ' + result.run_attempt + ' failed. Fix and re-run all push jobs.');
  requireCheck(result.conclusion === 'success', name + ' failed or skipped. Fix and re-run all push jobs.');
}

async function latestPush([id, file], signal) {
  const path = 'workflows/' + id + '/runs?event=push&branch=main&head_sha=' + sha;
  const runs = await pages(path, 'workflow_runs', signal);
  if (!runs.length) throw new AwaitingChecks(file + '.yml has no main push for this commit. Publish only tested revisions.');
  requireCheck(runs.every(r => r.workflow_id === id && r.path === '.github/workflows/' + file + '.yml' &&
    r.repository?.full_name === repository && r.head_repository?.full_name === repository &&
    r.head_branch === 'main' && r.event === 'push' && r.head_sha === sha && positive(r.run_number) && positive(r.run_attempt)) &&
    new Set(runs.map(r => r.run_number)).size === runs.length, file + '.yml has unexpected run provenance. Check Actions.');
  const latest = runs.sort((a, b) => b.run_number - a.run_number)[0];
  success(latest, file + '.yml');
  return latest;
}

async function checkWorkflow(workflow, latest, signal) {
  const [, file, required] = workflow;
  const jobs = await pages('runs/' + latest.id + '/attempts/' + latest.run_attempt + '/jobs', 'jobs', signal);
  for (const name of required) {
    const matches = jobs.filter(job => job.name === name);
    requireCheck(matches.length === 1, name + ' missing or duplicated. Re-run all push jobs.');
    const [job] = matches;
    requireCheck(job.run_id === latest.id && job.run_attempt === latest.run_attempt && job.head_sha === sha,
      name + ' has stale provenance. Re-run all push jobs.');
    success(job, name);
  }
  // An attempt-specific job list can stay green while a newer run or retry starts.
  const current = await latestPush(workflow, signal);
  if (current.id !== latest.id || current.run_attempt !== latest.run_attempt)
    throw new AwaitingChecks(file + '.yml changed during verification. Wait for the new push checks and retry.');
}

async function release() {
  const workflow = file => process.env.GITHUB_WORKFLOW_REF === repository + '/.github/workflows/' + file + '.yml@refs/heads/main';
  const auto = event === 'push' && workflow('cli-publish');
  const manual = event === 'workflow_dispatch';
  requireCheck(GITHUB_REPOSITORY === repository && (auto || manual) && ref === 'refs/heads/main' &&
    /^[1-9]\d*$/.test(run) && /^[1-9]\d*$/.test(attempt) && GH_TOKEN, 'Use a main release with actions: read.');
  // Writers download this script at the event SHA and have no checkout.
  if (mode === 'confirm') {
    requireCheck(process.env.GITHUB_WORKFLOW_SHA === sha && (workflow('cli-publish') || (manual && workflow('image-publish'))),
      'Confirm from the main publishing workflow at the event revision.');
  }
  // Only the automatic prerequisite can wait for reruns. Manual releases and writers wait only while GitHub gives no answer.
  const wait = auto && mode === 'release';
  const deadline = Date.now() + (wait ? 180 : 5) * 60000;
  const timeout = 'Timed out waiting for ' + (wait ? 'main CI' : 'GitHub') + '. Re-run all release jobs after qualification.';
  let previous;
  for (;;) {
    const remaining = deadline - Date.now();
    requireCheck(remaining > 0, timeout);
    const signal = AbortSignal.timeout(Math.min(remaining, 60000));
    const suites = await Promise.allSettled(workflows.map(w => latestPush(w, signal)));
    const results = suites.every(r => r.status === 'fulfilled')
      ? await Promise.allSettled(workflows.map((w, i) => checkWorkflow(w, suites[i].value, signal)))
      : suites;
    requireCheck(Date.now() < deadline, timeout);
    const errors = results.filter(r => r.status === 'rejected').map(r => r.reason);
    if (!errors.length) break;
    const fatal = errors.find(error => !(error instanceof (wait ? AwaitingChecks : Unreachable)));
    if (fatal) throw fatal;
    const message = errors.map(error => error.message).join('\n');
    if (message !== previous) console.log(message);
    previous = message;
    await new Promise(resolve => setTimeout(resolve, Math.min(60000, deadline - Date.now())));
  }
  if (mode === 'confirm') return;
  appendFileSync(GITHUB_OUTPUT, 'repository=' + repository + '\nsha=' + sha + '\nrun_id=' + run + '\nrun_attempt=' + attempt + '\n');
}

const mode = process.argv[2];
try {
  requireCheck(commit(sha) && (mode === 'confirm' || git('rev-parse', 'HEAD') === sha), 'Checkout differs from the event revision.');
  if (mode === 'release' || mode === 'confirm') await release();
  else throw new Denied('Expected release or confirm.');
} catch (error) {
  const fallback = 'Cannot verify Actions metadata. Check the connection and response format, then retry.';
  console.error(error instanceof Denied ? error.message : fallback);
  process.exitCode = 1;
}
