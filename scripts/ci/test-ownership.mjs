// Inventory only. test/feature-matrix.test.mjs independently discovers the
// feature set and verifies each marker. A tier here never certifies a run.
import {execFileSync} from 'node:child_process';
import {lstatSync, readFileSync} from 'node:fs';
import {isTest} from '../test-affected.mjs';

const inventory = 'scripts/ci/test-ownership.json';
const matrix = 'docs/feature-matrix.json';
const tiers = ['unit', 'integration', 'local-e2e', 'qualification'];
const qualification = /^(?:scripts\/(?:ci\/)?qualify-[^/]+|examples\/(?:[^/]+\/)?[^/]+\/qualify|test\/qualify-[^/]+)\.(?:mjs|sh|py)$/;
const additional = /^(?:scripts\/ci\/(?:agent-provider|codex-journey|docs-commands|handoff-check|desktop-(?:bundle|functional|workloads)|journey-peers|(?:tool|vision|wait)-journey)\.(?:mjs|py|sh)|site\/(?:test_\w+\.py|check-(?:library|docs-http|docs-pack)\.mjs|check_(?:library|seo)\.py|audit_clips\.py))$/;
// Keep legacy entry points in the inventory. The affected runner executes only the canonical tests.
const legacyExample = /^examples\/[^/]+\/verify\.test\.mjs$/;
const entry = path => isTest(path) || legacyExample.test(path) || qualification.test(path) || additional.test(path);
const git = (...args) => execFileSync('git', args, {encoding: 'utf8', stdio: 'pipe', maxBuffer: 8 << 20});
const fail = message => { throw new Error(message); };

function read(path, base) {
  try {
    return JSON.parse(base ? git('show', base + ':' + path) : readFileSync(path, 'utf8'));
  } catch {
    fail('missing or malformed ' + (base ? 'base ' : '') + path);
  }
}

function ownership(base) {
  const paths = new Set((base ? git('ls-tree', '-rz', '--name-only', base) : git('ls-files', '-z')).split('\0'));
  const adoption = base && !paths.has(inventory);
  const data = adoption ? {tests: [], overrides: []} : read(inventory, base);
  if (!Array.isArray(data?.tests) || !Array.isArray(data.overrides) || Object.keys(data).length !== 2)
    fail('invalid ' + inventory);
  const tests = new Map();
  for (const row of data.tests) {
    if (!Array.isArray(row) || typeof row[0] !== 'string') fail('invalid row in ' + inventory);
    const [path, ...labels] = row;
    if (tests.has(path)) fail('duplicate classification for ' + path);
    if (!labels.length || new Set(labels).size !== labels.length || labels.some(tier => !tiers.includes(tier)))
      fail('invalid tiers for ' + path);
    if (qualification.test(path) && !labels.includes('qualification')) fail('missing qualification tier for ' + path);
    tests.set(path, labels);
  }
  // A local inventory edit can enroll a new test before it is staged.
  if (!base) for (const path of git('ls-files', '--others', '--exclude-standard', '-z').split('\0'))
    if (tests.has(path)) paths.add(path);
  for (const path of paths) {
    if (!entry(path)) {
      if (/\.test\.[cm]?[jt]sx?$|^(?:test|packages\/sdk\/test)\/.*(?:\.spec\.[cm]?[jt]sx?|\bqualify-[^/]+\.mjs)$/.test(path))
        fail('outside the test discovery globs: ' + path);
      continue;
    }
    if (!base && !lstatSync(path, {throwIfNoEntry: false})?.isFile()) fail('missing test file ' + path);
    if (adoption) tests.set(path, []);
    if (!tests.has(path)) fail('missing classification for ' + path);
  }
  for (const path of tests.keys()) if (!paths.has(path) || !entry(path)) fail('stale classification for ' + path);

  // The first tier is the default for marked cases. In a mixed suite, name
  // exceptions individually so unrelated native cases cannot confer coverage.
  const features = new Map();
  const areas = read(matrix, base)?.areas;
  for (const [area, group] of Object.entries(areas ?? {})) {
    for (const [name, feature] of Object.entries(group?.features ?? {})) {
      const id = area + '/' + name;
      const path = feature?.test;
      if (!tests.has(path) || !isTest(path)) fail(matrix + ': no classified test for ' + id);
      features.set(id, {path, tier: tests.get(path)[0]});
    }
  }
  if (!features.size) fail('no capabilities in ' + matrix);
  const seen = new Set();
  for (const row of data.overrides) {
    if (!Array.isArray(row) || row.length !== 2) fail('invalid override in ' + inventory);
    const [id, tier] = row;
    const feature = features.get(id);
    if (!feature || seen.has(id) || !tests.get(feature.path).includes(tier)) fail('invalid override for ' + id);
    feature.tier = tier;
    seen.add(id);
  }
  return {tests, features};
}

function main(args) {
  const [flag, base] = args;
  if (args.length) {
    if (args.length !== 2 || flag !== '--base' || !/^[0-9a-f]{40}$/.test(base)) fail('expected --base <commit SHA>');
    try {
      if (git('cat-file', '-t', base).trim() !== 'commit') fail('invalid base');
      git('merge-base', '--is-ancestor', base, 'HEAD');
    } catch {
      fail('base must resolve to a commit in the history of HEAD');
    }
  }
  const {tests, features} = ownership();
  if (base) {
    const previous = ownership(base);
    for (const [id, {path, tier}] of previous.features) {
      const current = features.get(id);
      if (current?.path !== path || (tier && current.tier !== tier))
        fail('lost ' + id + ' in ' + path + (tier ? ' (' + tier + ')' : ''));
    }
    for (const [path, required] of previous.tests)
      if (!tests.has(path) || required.some(tier => !tests.get(path).includes(tier))) fail('lost test or tier in ' + path);
  }
  console.log('MiniPerf ownership inventory (' + tests.size + ' entry points, ' + features.size + ' marked features)');
  for (const tier of tiers) {
    const files = [...tests.values()].filter(labels => labels.includes(tier)).length;
    const marked = [...features.values()].filter(feature => feature.tier === tier).length;
    console.log(tier + ': ' + files + ' entry points, ' + marked + ' marked features');
  }
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error('Test ownership: ' + error.message.replace(/[\r\n]/g, ' '));
  process.exitCode = 1;
}
