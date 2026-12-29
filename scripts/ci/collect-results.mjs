#!/usr/bin/env node
// Joins the test reports of all CI machines and fails when a test ran on none of them, or only skipped on one kind of machine.
//   node scripts/ci/collect-results.mjs <reports dir> <plan.json>
import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import {basename, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {isTest} from '../test-affected.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const STATUSES = ['pass', 'fail', 'skip', 'todo', 'empty'];
// Tests can start the reporter on temporary fixtures. Only repository tests, and tests defined in a helper or the build, count.
const own = file => isTest(file) || /^(?:test|(?:packages\/sdk\/)?dist)\//.test(file);
const isDate = text => /^\d{4}-\d\d-\d\d$/.test(text) && !Number.isNaN(Date.parse(text)) && new Date(text).toISOString().startsWith(text);
const group = (map, key, value) => (map.get(key) ?? map.set(key, []).get(key)).push(value);

/**
 * `reports` maps a leg to the text of its report. `files` are the files of the repository, `mcpFiles` the tests
 * that together call every MCP tool, and `mcpTools` returns the names of those tools.
 */
export async function collect({reports, plan, exceptions, today, files, mcpFiles, mcpTools}) {
  const problems = new Set(), warnings = new Set();
  const ran = new Map(), called = new Set(), legs = new Map(), seconds = new Map(), ok = new Map(), failed = new Map(), nowhereFiles = new Set();
  // Two tests with the same parents and name in one file count as one.
  const tests = new Map(), runners = new Map(plan.legs.map(leg => [leg.name, leg.runner]));
  for (const [leg, text] of Object.entries(reports)) {
    const counts = {pass: 0, fail: 0, skip: 0, todo: 0, empty: 0}, times = new Map();
    legs.set(leg, counts);
    for (const [index, line] of text.split('\n').entries()) {
      if (!line) continue;
      let record;
      try { record = JSON.parse(line); } catch { /* reported below */ }
      if (record?.mcpTool) called.add(record.mcpTool);
      else if (record?.ran) group(ran, record.ran, leg);
      else if (typeof record?.leg === 'string') ok.set(leg, record.ok);
      else if (!record?.file || !STATUSES.includes(record.status)) problems.add(`unreadable report line: ${leg}:${index + 1}`);
      else if (own(record.file)) {
        const {file, name, nesting, status, ms} = record, id = `${file} > ${name}`;
        counts[status]++;
        group(tests, id, {...record, runner: runners.get(leg)});
        if (status === 'fail') { problems.add(`failed: ${id} (${leg})`); group(failed, leg, file); }
        // The time of a parent contains its children.
        if (status === 'pass' && nesting === 0) times.set(file, (times.get(file) ?? 0) + ms / 1000);
      }
    }
    for (const [file, time] of times) seconds.set(file, Math.max(time, seconds.get(file) ?? 0));
  }
  for (const {name} of plan.legs) if (!legs.has(name)) problems.add(`no report from ${name}`);

  const selected = new Set(plan.selected), judged = file => plan.full || selected.has(file) || !isTest(file);
  const records = [...tests.values()].flat();
  const allowed = new Set(), listed = [];
  for (const entry of exceptions) {
    const {file, test, runner, reason, owner, expires} = entry ?? {}, id = `${file} > ${test}`;
    if (![file, test, reason, owner, runner ?? 'any'].every(text => typeof text === 'string' && text.trim()) || !isDate(expires)) {
      problems.add(`invalid exception: ${JSON.stringify(entry)}`);
      continue;
    }
    const shown = runner ? `${id} on ${runner}` : id;
    allowed.add(shown);
    listed.push(`${shown}: ${reason} (${owner}, until ${expires})`);
    const outdated = plan.full ? problems : warnings;
    if (expires < today) outdated.add(`exception expired: ${shown} (${expires})`);
    const covered = (test === '*' ? records.filter(r => r.file === file) : tests.get(id) ?? []).filter(r => !runner || r.runner === runner);
    const gone = test === '*' ? !files.includes(file) : !covered.length && judged(file);
    if (gone || covered.some(r => r.status === 'pass')) outdated.add(`exception no longer needed: ${shown}`);
  }

  // A pass on x64 proves nothing about ARM, so a test has to pass on every kind of machine that started it.
  const skips = record => record.status === 'skip' || record.status === 'todo';
  for (const [id, results] of tests) {
    const [{file}] = results;
    if (!judged(file) || allowed.has(id) || allowed.has(`${file} > *`)) continue;
    const nowhere = results.every(skips);
    for (const runner of new Set(results.map(r => r.runner))) {
      const here = results.filter(r => r.runner === runner);
      if (here.every(skips) && !allowed.has(`${id} on ${runner}`) && !allowed.has(`${file} > * on ${runner}`))
      {
        problems.add(`ran nowhere${nowhere ? '' : ` on ${runner}`}: ${id}: ${here[0].reason || here[0].status}`);
        nowhereFiles.add(file);
      }
    }
  }
  for (const file of selected) {
    const runs = ran.get(file)?.length ?? 0;
    // CI does not run qualify-mcp.mjs, because the MCP check below replaces it.
    if (!runs && file !== 'test/qualify-mcp.mjs' && !allowed.has(`${file} > *`)) problems.add(`no report: ${file}`);
    if (runs && tests.get(`${file} > ${file}`)?.filter(r => r.status === 'empty').length === runs) problems.add(`no tests in: ${file}`);
  }
  if (plan.full) for (const file of files) if (isTest(file) && !selected.has(file)) problems.add(`file not planned: ${file}`);
  if (mcpFiles.every(file => selected.has(file)))
    for (const name of await mcpTools()) if (!called.has(name)) problems.add(`MCP tool without a successful client call: ${name}`);

  // The next round of a red pull request leaves these out. A machine that is red without a failed test proves nothing.
  const holds = file => leg => ok.get(leg.name) || (failed.has(leg.name) && ran.get(file)?.includes(leg.name));
  const red = new Set([...failed.values()].flat());
  const passed = {
    files: [...new Set([...plan.passed?.files ?? [], ...plan.selected.filter(file => !red.has(file) && !nowhereFiles.has(file)
      && plan.legs.filter(leg => (leg.files ?? leg.runs?.flatMap(run => run.files) ?? []).includes(file)).every(holds(file)))])],
    legs: [...new Set([...plan.passed?.legs ?? [], ...plan.legs.filter(leg => !leg.runs && ok.get(leg.name)).map(leg => leg.name)])],
  };

  const slowest = [...seconds].sort((a, b) => b[1] - a[1]).slice(0, 20);
  const section = (title, items) => items.length ? ['', `## ${title}`, '', ...items.map(item => `- ${oneLine(item)}`)] : [];
  const summary = ['# Test results', '', '| Leg | Passed | Failed | Skipped | Todo |', '| --- | --- | --- | --- | --- |',
    ...[...legs].map(([leg, n]) => `| ${leg} | ${n.pass} | ${n.fail} | ${n.skip} | ${n.todo} |`),
    ...section('Problems', [...problems]), ...section('Warnings', [...warnings]), ...section('Exceptions', listed),
    '', '## Slowest files', '', '| File | Seconds |', '| --- | --- |',
    ...slowest.map(([file, time]) => `| ${file} | ${time.toFixed(1)} |`), ''].join('\n');
  return {passed, problems: [...problems], warnings: [...warnings], summary,
    durations: Object.fromEntries([...seconds].map(([file, time]) => [file, Math.round(time * 1000) / 1000]))};
}

const oneLine = text => text.replace(/\s+/g, ' ');

async function main([reportsDir, planFile]) {
  const read = path => readFileSync(path, 'utf8'), json = path => JSON.parse(read(path));
  const plan = json(planFile);
  const found = existsSync(reportsDir) ? readdirSync(reportsDir, {recursive: true}) : [];
  const reports = {};
  for (const {name} of plan.legs) {
    const path = found.find(file => basename(file) === `${name}.ndjson`);
    if (path) reports[name] = read(join(reportsDir, path));
  }
  const {passed, problems, warnings, summary, durations} = await collect({
    reports, plan, exceptions: json(join(ROOT, 'test/unrun-tests.json')), today: new Date().toISOString().slice(0, 10),
    files: execFileSync('git', ['ls-files', '-z'], {cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28}).split('\0'),
    mcpFiles: [...read(join(ROOT, 'test/qualify-mcp.mjs')).matchAll(/^import '\.\/(.+\.test\.mjs)';$/gm)].map(m => `test/${m[1]}`),
    mcpTools: async () => (await (await import('../agent-tools.mjs')).catalog()).names,
  });
  mkdirSync(join(ROOT, 'test-results'), {recursive: true});
  // A canceled run knows only some durations. The next plan then uses those of an earlier run.
  if (!problems.some(problem => problem.startsWith('no report')))
    writeFileSync(join(ROOT, 'test-results/durations.json'), JSON.stringify(durations, null, 2) + '\n');
  writeFileSync(join(ROOT, 'test-results/passed.json'), JSON.stringify({commit: process.env.GITHUB_SHA, ...passed}));
  writeFileSync(join(ROOT, 'test-results/summary.md'), summary);
  for (const warning of warnings) console.log(`::warning title=Test results::${oneLine(warning)}`);
  for (const problem of problems) console.error(oneLine(problem));
  if (problems.length) process.exitCode = 1;
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
