#!/usr/bin/env node
// Runs only the test files a change can affect. Anything it cannot attribute runs the full suite.
//   node scripts/test-affected.mjs [--base <ref>] [--list]   select, then run (npm run test:affected)
//   node scripts/test-affected.mjs run [VAR=value ...] <command ... test files>   drop unaffected files from a CI lane
//   node scripts/test-affected.mjs has <test file>   prints "no" only when that file is not affected
//   node scripts/test-affected.mjs resolve   PR CI: pick this lane's base (its last success, else the PR base)
import {execFileSync, spawnSync} from 'node:child_process';
import {appendFileSync, existsSync, readFileSync, realpathSync} from 'node:fs';
import {dirname, join, posix, resolve as absolute} from 'node:path';
import {fileURLToPath} from 'node:url';

export const FULL_MARKER = '[ci full-tests]';
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
export const isTest = file => /^(?:test\/(?:[^/]+\.test\.mjs|qualify-[^/]+\.mjs)|packages\/sdk\/test\/[^/]+\.test\.mjs|examples\/[^/]+\/[^/]+\/verify\.test\.mjs)$/.test(file);
// Inputs every suite depends on, and test helpers.
const shared = file => /^(?:(?:packages\/[^/]+\/)?(?:package|tsconfig[^/]*)\.json|package-lock\.json|scripts\/test-affected\.mjs|scripts\/ci\/(?:(?:require-all-tests|plan-tests|collect-results)\.mjs|test-plan\.json|install-[^/]+|legs\/.+)|\.github\/(?:workflows|actions)\/.*)$/.test(file)
  || (/^test\/[^/]+\.[cm]?js$/.test(file) && !isTest(file));

const git = (root, ...args) => execFileSync('git', ['-c', `safe.directory=${root}`, '-C', root, ...args],
  {encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe']});
const lines = text => text.split('\0').filter(Boolean);

// ---- import and reference graph ---------------------------------------------------------------------------------
const CODE = /\.(?:[cm]?[jt]sx?)$/;
const DATA = /\.(?:ya?ml|md)$|^(?:examples|test\/fixtures)\/.*\.json$/;
const source = path => path.replace(/^((?:packages\/sdk\/)?)dist(?=\/|$)/, '$1src');
const typed = path => [path, path.replace(/\.d\.ts$|\.js$/, '.ts'), path.replace(/\.cjs$/, '.cts'), path.replace(/\.mjs$/, '.mts')];

export function graph(root) {
  const files = new Set(lines(git(root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard')).filter(f => existsSync(join(root, f))));
  const dirs = new Map();
  for (const file of files) for (let dir = posix.dirname(file); dir !== '.'; dir = posix.dirname(dir)) {
    if (!dirs.has(dir)) dirs.set(dir, []);
    dirs.get(dir).push(file);
  }
  const exported = {};
  if (files.has('package.json')) {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    for (const [key, value] of Object.entries(pkg.exports ?? {})) exported[pkg.name + key.slice(1)] = value.import;
    exported['@maxoperf/miniperf-sdk'] = './packages/sdk/dist/index.js';
  }
  const cache = new Map();
  return function references(file) {
    if (cache.has(file)) return cache.get(file);
    const found = new Set();
    cache.set(file, found);
    if (!CODE.test(file) && !DATA.test(file)) return found;
    // Verifiers also load project fixtures by computed name or copy entire subdirectories.
    if (file.startsWith('examples/') && isTest(file))
      for (const input of dirs.get(posix.dirname(file))) found.add(input);
    const text = readFileSync(join(root, file), 'utf8');
    const script = !file.startsWith('src/') && !file.startsWith('packages/sdk/src/');
    const add = (token, joined) => {
      if (Object.hasOwn(exported, token)) token = exported[token] ?? token;
      if (!/[^./]/.test(token)) return; // './' and '../' alone are string checks, not inputs
      for (const base of [posix.dirname(file), '.']) {
        const path = source(posix.normalize(posix.join(base, token)).replace(/\/$/, ''));
        if (path === '.' || path.startsWith('..')) continue;
        const hit = typed(path).find(p => files.has(p));
        if (hit) found.add(hit);
        // A directory is an input only when written as one: a path, a join(), or a top folder named by a script.
        else if (dirs.has(path) && path !== 'test' && !path.startsWith('.') && (joined || token.includes('/') || (script && !path.includes('/'))))
          for (const inside of dirs.get(path)) found.add(inside);
      }
    };
    if (file.endsWith('.md')) {
      for (const [token] of text.matchAll(/\bexamples\/[\w.@/-]+/g)) add(token);
      return found;
    }
    // Path-like words cover imports, spawned scripts and most fixtures whatever the quoting.
    for (const [token] of text.matchAll(/(?:\.{1,2}\/|@)?[\w.-]+(?:\/[\w.@-]*)+|\.{1,2}\/[\w.@-]+/g)) add(token.replace(/\.+$/, ''));
    if (CODE.test(file)) {
      for (const [token] of text.matchAll(/@maxoperf\/miniperf(?:-sdk)?(?:\/[\w-]+)?/g)) add(token);
      // join(root, 'dist', 'cli.js') and single quoted file or folder names.
      // A name inside a join() is only that path: join(root, 'dist', 'cli.js') must not read all of dist.
      const rest = text.replace(/(['"])[\w.@/-]*\1(?:\s*,\s*(['"])[\w.@/-]*\2)+/g, run => {
        add([...run.matchAll(/(['"])([\w.@/-]*)\1/g)].map(m => m[2]).join('/'), true);
        return '';
      });
      for (const [, , token] of rest.matchAll(/(['"`])([\w.@-]+)\1/g)) add(token);
    } else for (const [token] of text.matchAll(/[\w.-]+\.[a-z0-9]{1,5}\b/gi)) add(token);
    return found;
  };
}

// ---- selection --------------------------------------------------------------------------------------------------
/** `changed`: repo paths, with the deleted ones listed again in `deleted`. */
export function select({root = ROOT, changed, deleted = []}) {
  const references = graph(root);
  const all = lines(git(root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard')).filter(f => isTest(f) && existsSync(join(root, f))).sort();
  const reach = new Map(), always = new Set();
  for (const test of all) {
    // A test that lists the tree (git ls-files, readdir of the root or test/) can be affected by anything.
    if (/ls-files|readdir\w*\(\s*['"`](?:\.|test)['"`]/.test(readFileSync(join(root, test), 'utf8'))) always.add(test);
    const seen = new Set([test]);
    for (const file of seen) for (const next of references(file)) if (!isTest(next)) seen.add(next);
    for (const file of seen) (reach.get(file) ?? reach.set(file, []).get(file)).push(test);
  }
  const full = [], why = new Map(), counts = new Map();
  for (const file of changed) {
    if (shared(file)) full.push(`${file} is a shared input`);
    else if (isTest(file)) {
      counts.set(file, deleted.includes(file) ? 0 : 1);
      if (!deleted.includes(file)) why.set(file, 'changed');
    } else if (deleted.includes(file)) full.push(`${file} was deleted`);
    else if (!reach.has(file)) full.push(`${file} cannot be attributed to any test`);
    else {
      counts.set(file, reach.get(file).length);
      for (const test of reach.get(file)) if (!why.has(test)) why.set(test, `reaches ${file}`);
    }
  }
  if (changed.length) for (const test of always) if (!why.has(test)) why.set(test, 'reads the whole tree');
  if (full.length) return {full: true, reason: full.join('; '), tests: all, all, counts};
  return {full: false, tests: all.filter(t => why.has(t)), why, all, counts};
}

export function selection({root = ROOT, base, env = process.env} = {}) {
  const everything = reason => {
    const result = select({root, changed: []});
    return {...result, full: true, reason, tests: result.all};
  };
  if (env.MINIPERF_TEST_FULL) return everything(env.MINIPERF_TEST_FULL);
  // CI hands an exact commit (the tree this lane last passed, or the PR base). A local --base is a branch: use its fork point.
  const exact = !base && env.MINIPERF_TEST_BASE;
  const ref = base || env.MINIPERF_TEST_BASE;
  if (!ref) return everything('no base commit');
  let from, output, untracked, messages;
  try {
    from = exact ? git(root, 'rev-parse', '--verify', `${ref}^{commit}`).trim() : git(root, 'merge-base', ref, 'HEAD').trim();
    output = lines(git(root, 'diff', '--name-status', '--no-renames', '-z', from));
    untracked = lines(git(root, 'ls-files', '-z', '--others', '--exclude-standard'));
    messages = exact ? '' : git(root, 'log', '--format=%B', `${from}..HEAD`);
  } catch {
    return everything(`base ${ref} is missing or unrelated`);
  }
  if (messages.includes(FULL_MARKER)) return everything(`a commit message has ${FULL_MARKER}`);
  const changed = [], deleted = [];
  for (let i = 0; i < output.length; i += 2) {
    changed.push(output[i + 1]);
    if (output[i] === 'D') deleted.push(output[i + 1]);
  }
  // CI steps write scratch files into the checkout; only a local run treats untracked files as edits.
  if (!exact) changed.push(...untracked);
  return {...select({root, changed, deleted}), base: from};
}

/** `npm test` does not run the qualification scripts; each needs its own driver environment and lane. */
export const npmSuite = tests => tests.filter(test => !/^test\/qualify-/.test(test));

/** For CI scripts that keep their own suite lists. */
export function affected() {
  const result = selection();
  console.log(describe(result));
  return file => !result.all.includes(file) || result.tests.includes(file);
}

export function describe(result) {
  const out = [result.full ? `Affected tests: FULL suite (${result.tests.length} files): ${result.reason}`
    : `Affected tests: ${result.tests.length} of ${result.all.length} files since ${result.base?.slice(0, 10)}`];
  for (const [file, n] of result.counts) out.push(`  changed ${file}: ${n} test file(s)`);
  if (!result.full) for (const test of result.tests) out.push(`  run ${test}  (${result.why.get(test)})`);
  return out.join('\n');
}

// ---- CI checkpoint ----------------------------------------------------------------------------------------------
export const receiptName = (lane, sha) => `affected-tests [${lane}] @${sha}`;

/**
 * The newest earlier run of this PR whose job carried this lane's receipt and succeeded, on a head that is still an
 * ancestor. `base` is the merge commit that run tested, so the diff also covers base-branch changes since then.
 */
export async function lastProof({runs, jobsFor, lane, head, currentRun, currentAttempt, repository, isAncestor, has}) {
  const prefix = receiptName(lane, '');
  const ordered = runs.filter(r => r.head_repository?.full_name === repository).sort((a, b) => b.run_number - a.run_number);
  for (const run of ordered.slice(0, 20)) {
    if (!isAncestor(run.head_sha, head)) continue;
    for (const job of await jobsFor(run.id)) {
      if (job.conclusion !== 'success' || (run.id === currentRun && job.run_attempt >= currentAttempt)) continue;
      const step = job.steps?.find(s => s.conclusion === 'success' && s.name.startsWith(prefix));
      const sha = step?.name.slice(prefix.length);
      if (sha && /^[0-9a-f]{40}$/.test(sha) && has(sha)) return {base: sha, head: run.head_sha, run: run.id};
    }
  }
  return null;
}

async function resolveBase(env = process.env, root = ROOT) {
  if (env.GITHUB_EVENT_NAME !== 'pull_request') return console.log('Affected tests: not a pull request, full suite');
  const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')).pull_request;
  const set = (name, value) => appendFileSync(env.GITHUB_ENV, `${name}=${value}\n`);
  if (event.body?.includes(FULL_MARKER)) return set('MINIPERF_TEST_FULL', `the PR body has ${FULL_MARKER}`);
  const succeeds = (...args) => { try { git(root, ...args); return true; } catch { return false; } };
  // HEAD is GitHub's merge commit; its first parent is the base branch it was tested against.
  let base = succeeds('rev-parse', '--verify', 'HEAD^2') ? git(root, 'rev-parse', 'HEAD^1').trim() : event.base.sha;
  let head = event.base.sha, note = 'no earlier success of this lane, using the PR base';
  try {
    const api = async path => {
      const response = await fetch(`${env.GITHUB_API_URL}/repos/${env.GITHUB_REPOSITORY}${path}`,
        {headers: {authorization: `Bearer ${env.GH_TOKEN}`, accept: 'application/vnd.github+json'}, signal: AbortSignal.timeout(15_000)});
      if (!response.ok) throw new Error(`GitHub API ${response.status}`);
      return response.json();
    };
    const workflow = posix.basename(env.GITHUB_WORKFLOW_REF.split('@')[0]);
    const {workflow_runs: runs} = await api(`/actions/workflows/${workflow}/runs?event=pull_request&per_page=100&branch=${encodeURIComponent(event.head.ref)}`);
    const proof = await lastProof({
      runs, lane: env.MINIPERF_LANE, head: event.head.sha, repository: event.head.repo.full_name,
      currentRun: Number(env.GITHUB_RUN_ID), currentAttempt: Number(env.GITHUB_RUN_ATTEMPT),
      jobsFor: async id => {
        const jobs = [];
        for (let page = 1; ; page++) {
          const next = (await api(`/actions/runs/${id}/jobs?filter=all&per_page=100&page=${page}`)).jobs;
          jobs.push(...next);
          if (next.length < 100) return jobs;
        }
      },
      isAncestor: (sha, of) => succeeds('merge-base', '--is-ancestor', sha, of),
      has: sha => succeeds('cat-file', '-e', `${sha}^{commit}`) || succeeds('fetch', '--no-tags', 'origin', sha),
    });
    if (proof) [base, head, note] = [proof.base, proof.head, `lane last passed in run ${proof.run} at ${proof.head.slice(0, 10)}`];
  } catch (error) {
    console.log(`::warning title=Affected tests::cannot read earlier runs (${error.message}), using the PR base`);
  }
  try {
    if (git(root, 'log', '--format=%B', `${head}..${event.head.sha}`).includes(FULL_MARKER))
      return set('MINIPERF_TEST_FULL', `a commit message has ${FULL_MARKER}`);
  } catch {
    return set('MINIPERF_TEST_FULL', 'the PR commits are missing from the checkout');
  }
  console.log(`Affected tests [${env.MINIPERF_LANE}]: base ${base} (${note})`);
  set('MINIPERF_TEST_BASE', base);
}

// ---- command line -----------------------------------------------------------------------------------------------
const exec = (command, args, env) => {
  const result = spawnSync(command === 'node' ? process.execPath : command, args, {stdio: 'inherit', env});
  if (result.error) console.error(result.error.message);
  process.exitCode = result.status ?? 1;
};

async function main([mode, ...rest]) {
  if (mode === 'resolve') return resolveBase();
  if (mode === 'has') {
    const result = selection();
    console.error(describe(result));
    return console.log(result.tests.includes(rest[0]) || !result.all.includes(rest[0]) ? 'yes' : 'no');
  }
  if (rest[0] === '--') rest.shift();
  if (mode === 'run') {
    const env = {...process.env};
    while (/^[A-Z_][A-Z0-9_]*=/.test(rest[0])) {
      const [name, ...value] = rest.shift().split('=');
      env[name] = value.join('=');
    }
    const result = selection();
    const known = rest.filter(a => result.all.includes(a));
    if (!known.length) throw new Error('No known test file in the command');
    console.log(describe(result));
    const kept = known.filter(a => result.tests.includes(a));
    if (!kept.length) return console.log(`Nothing affected in this lane (${known.length} file(s)): passing without running tests.`);
    console.log(`Lane runs ${kept.length} of ${known.length} file(s).`);
    return exec(rest[0], rest.slice(1).filter(a => !known.includes(a) || kept.includes(a)), env);
  }
  const args = [mode, ...rest].filter(Boolean);
  const at = args.indexOf('--base');
  const result = selection({base: at < 0 ? undefined : args[at + 1]});
  console.log(describe(result));
  if (args.includes('--list')) return;
  const tests = npmSuite(result.tests);
  if (!tests.length) return console.log('Nothing affected: no tests run.');
  exec('node', ['--test', '--test-concurrency=4', ...tests], {MINIPERF_ALLOW_UNSIGNED_PLUGINS: '1', ...process.env});
}

if (process.argv[1] && realpathSync(absolute(process.argv[1])) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
