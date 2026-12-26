#!/usr/bin/env node
// Decides which CI machine runs which affected test file, and runs it there. Start it in the repository root.
//   node scripts/ci/plan-tests.mjs plan        writes plan.json, the job output "matrix" and the job summary
//   node scripts/ci/plan-tests.mjs run <leg>   runs one leg of plan.json and records its tests
import {spawnSync} from 'node:child_process';
import {appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {selection as affected} from '../test-affected.mjs';

const read = path => JSON.parse(readFileSync(path, 'utf8'));
const seconds = (durations, file) => durations[file] || 10;

/** `config` is test-plan.json. Longest file first, each into the shard with the least work. */
export function plan({selection, config, durations}) {
  const {shardSeconds, groups, environments, serial, commandOnly} = config;
  const twice = groups.find((group, i) => groups.findIndex(other => other.name === group.name) < i);
  if (twice) throw new Error(`test-plan.json has two groups named ${twice.name}`);
  const listed = [...groups.filter(group => group.files !== '*'), ...environments].flatMap(entry => entry.files ?? []);
  for (const file of [...listed, ...serial, ...commandOnly])
    if (!selection.all.includes(file)) throw new Error(`test-plan.json names an unknown test file: ${file}`);

  // A run of a file: once with its own environment, and once more for each extra one.
  const runsOf = file => {
    const own = environments.filter(entry => entry.files.includes(file));
    const env = Object.assign({}, ...own.filter(entry => !entry.extra).map(entry => entry.env));
    return [env, ...own.filter(entry => entry.extra).map(entry => ({...env, ...entry.env}))]
      .map(env => ({file, env, serial: serial.includes(file), seconds: seconds(durations, file)}));
  };
  const legs = groups.flatMap(group => {
    // The install matrix picks its rows from the changed paths (test/install-matrix/rows.mjs). A full run runs every row.
    if (group.installSystem) {
      const env = {...group.env, MINIPERF_INSTALL_CHANGED: selection.full ? 'all' : ['-', ...(selection.counts?.keys() ?? [])].join(',')};
      // A slow machine shares a full run: part 1 runs the install test files, the other parts split the rows.
      const parts = selection.full && group.parts || 1;
      return parts === 1 ? [{...group, env}] : Array.from({length: parts}, (_, i) => ({...group, name: `${group.name}-${i + 1}`, env: {...env, MINIPERF_INSTALL_PART: `${i + 1}/${parts}`}}));
    }
    if (group.command) return !group.files || group.files.some(file => selection.tests.includes(file)) ? [group] : [];
    const {files, maxShards, ...machine} = group;
    const items = selection.tests.filter(file => files === '*' ? !commandOnly.includes(file) : files.includes(file))
      .flatMap(runsOf).sort((a, b) => b.seconds - a.seconds || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
    const total = items.reduce((sum, item) => sum + item.seconds, 0);
    const shards = Array.from({length: Math.min(maxShards, Math.ceil(total / shardSeconds))}, () => ({seconds: 0, items: []}));
    for (const item of items) {
      const least = shards.reduce((a, b) => b.seconds < a.seconds ? b : a);
      least.items.push(item);
      least.seconds += item.seconds;
    }
    return shards.map(({items}, i) => {
      const runs = new Map();
      for (const {file, env, serial} of items) {
        const key = JSON.stringify([env, serial && file]);
        if (!runs.has(key)) runs.set(key, {files: [], env, serial});
        runs.get(key).files.push(file);
      }
      return {...machine, name: `${group.name}-${String(i + 1).padStart(2, '0')}`, runs: [...runs.values()].sort((a, b) => a.serial - b.serial)};
    });
  });
  return {full: selection.full, reason: selection.full ? selection.reason : `changes since ${selection.base}`, selected: selection.tests, legs};
}

function summary({full, reason, selected, legs}, {all, why}, durations) {
  const table = (head, rows) => rows.length ? ['', `| ${head.join(' | ')} |`, `|${' --- |'.repeat(head.length)}`, ...rows.map(row => `| ${row.join(' | ')} |`)] : [];
  return ['## Test plan', '', `${full ? 'Full run' : 'Affected tests only'}: ${selected.length} of ${all.length} files, ${reason}.`,
    ...table(['Leg', 'Machine', 'Test files', 'Expected test seconds'], legs.map(leg => {
      const files = leg.runs?.flatMap(run => run.files);
      return [leg.name, leg.runner, files?.length ?? leg.command, files ? Math.round(files.reduce((sum, file) => sum + seconds(durations, file), 0)) : ''];
    })),
    ...table(['File over 480 s', 'Seconds'], Object.entries(durations).filter(([, time]) => time > 480).map(([file, time]) => [file, Math.round(time)])),
    ...table(['Test file', 'Why'], full ? [] : selected.map(file => [file, why.get(file)])), ''].join('\n');
}

function writePlan(env) {
  const path = 'test-results/durations.json';
  const durations = existsSync(path) ? read(path) : {};
  const selection = affected();
  const result = plan({selection, config: read(new URL('test-plan.json', import.meta.url)), durations});
  writeFileSync('plan.json', JSON.stringify(result));
  const text = summary(result, selection, durations);
  console.log(text);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, text);
  const include = result.legs.map(({name, runner, node, java, python, toolbox, container, prepare}) => ({name, runner, node, java, python, toolbox, container, prepare}));
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `matrix=${JSON.stringify({include})}\n`);
}

function run(name) {
  const leg = read('plan.json').legs.find(leg => leg.name === name);
  if (!leg) throw new Error(`Unknown leg: ${name}`);
  const report = join(process.env.RUNNER_TEMP, 'reports', `${name}.ndjson`);
  mkdirSync(dirname(report), {recursive: true});
  writeFileSync(report, '');
  const start = ([command, ...args], own) => {
    const env = {...process.env, MINIPERF_TEST_REPORT: report};
    for (const [key, value] of Object.entries({...leg.env, ...own})) {
      // "$NAME" copies a variable of this machine. Without it the test skips, and the result names that test.
      const actual = value.startsWith('$') ? process.env[value.slice(1)] : value;
      if (actual === undefined) delete env[key];
      else env[key] = actual;
    }
    const {status, error} = spawnSync(command, args, {stdio: 'inherit', env});
    if (error) console.error(error.message);
    if (status !== 0) process.exitCode = 1;
  };
  if (leg.command) return start(leg.command.split(' '));
  for (const {files, env} of leg.runs) {
    console.log(`Running ${files.length} test file(s) with ${JSON.stringify(env)}`);
    // Tests with a visible browser exist only when there is a display. The timeout also limits a whole file.
    start([...(leg.toolbox ? ['xvfb-run', '-a'] : []), process.execPath, '--test', '--test-concurrency=2', '--test-timeout=1200000',
      '--test-reporter=./scripts/ci/require-all-tests.mjs', ...files], env);
  }
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === fileURLToPath(import.meta.url)) {
  const [mode, leg] = process.argv.slice(2);
  if (mode === 'plan') writePlan(process.env);
  else if (mode === 'run') run(leg);
  else throw new Error('Use: plan-tests.mjs plan, or plan-tests.mjs run <leg>');
}
