// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const driver = fileURLToPath(new URL('./fixtures/terminal-scope-pty.py', import.meta.url));
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const dist = name => JSON.stringify(new URL(`../dist/${name}`, import.meta.url).href);
const skip = process.platform === 'win32';

// A host process around the shipped terminal: one measured sample and three local runners.
const host = `
import {ResultAggregator} from ${dist('results.js')};
import {attachTerminal} from ${dist('terminal/index.js')};
import {ActiveControlRegistry} from ${dist('controls/registry.js')};
const aggregator = new ResultAggregator();
if (!process.env.NO_SAMPLES) aggregator.add({timestampMs:Date.now(), scenarioId:'cart', scenarioRef:'cart', executor:'http', label:'cart', sampleKind:'transaction', outcome:'passed', elapsedMs:10});
const registry = new ActiveControlRegistry({runId:'run', sessionId:'session'});
for (const [id, status, reason] of [['one','applied'], ['two','partial','one worker draining'], ['three','rejected','capacity limited']])
  registry.registerNative(id, {runnerId:id, scenarioId:'cart'}, {capabilities:[{kind:'concurrency', unit:'virtual-users'}],
    snapshot:async () => ({vus:1}), apply:async command => ({status, reason, observed:{vus:command.target}})});
const view = attachTerminal({aggregator, controls:{targets:() => registry.targets(), refreshRevisions:() => registry.refreshRevisions(),
  refreshSnapshots:() => registry.refreshSnapshots(), command:registry.command.bind(registry)},
  onStop:() => { view.dispose(); process.exit(0); }});
if (!process.env.NO_SAMPLES) view.refresh();
setInterval(() => {}, 1000);
`;

function drive(args, spec, extra = {}) {
  const env = {...process.env, NO_COLOR:'1', TERM:'xterm-256color', ...extra};
  delete env.CI;
  const run = spawnSync('python3', [driver, process.execPath, ...args], {input:JSON.stringify(spec), encoding:'utf8', timeout:40000, env});
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}
const stop = {key:'q', expect:['Stop the running test?']};

for (const size of [[80, 24], [160, 48]]) {
  test(`06-states PTY: partial and rejected control receipts at ${size.join('x')}`, {skip, timeout:60000}, () => {
    const frames = drive(['--input-type=module', '-e', host], {size, exitKeys:'y', actions:[
      {expect:['RUNNING', 'cart']},
      {key:'c', expect:['Requested concurrency']},
      {key:'a', expect:['All runners']},
      {key:'3', expect:['Fleet target: 3']},
      {key:'\r', expect:['3 planned']},
      // One write: repeated confirms reach the pending sheet. Unchanged frames are never redrawn,
      // so waiting between them can consume the receipts before they are asked for.
      {key:'yyy', expect:['1 of 3 applied', 'one: applied', 'two: partial', 'one worker draining', 'three: rejected', 'capacity limited']},
      {key:'\x1b', expect:['RUNNING', 'cart']},
      stop,
    ]});
    for (const frame of frames) for (const line of frame.split('\n')) assert.ok([...line].length <= size[0], line);
  });
}

test('06-states PTY: a silent running source turns stale', {skip, timeout:60000}, () => {
  const [first] = drive(['--input-type=module', '-e', host], {size:[120, 30], exitKeys:'y', actions:[
    {expect:['RUNNING', 'cart']},
    {expect:['RUNNING · STALE']},
    stop,
  ]});
  assert.doesNotMatch(first, /STALE/);
});

test('06-states PTY: startup waits for samples', {skip, timeout:60000}, () => {
  drive(['--input-type=module', '-e', host], {size:[120, 30], exitKeys:'y', actions:[
    {expect:['STARTING', 'Waiting for samples.']},
    stop,
  ]}, {NO_SAMPLES:'1'});
});

test('06-states PTY: an outcome filter with no rows says so', {skip, timeout:60000}, () => {
  drive(['--input-type=module', '-e', host], {size:[120, 30], exitKeys:'y', actions:[
    {expect:['RUNNING', 'cart']},
    {key:'f', expect:['Passed']},
    {key:'f', expect:['Failed']},
    {key:'f', expect:['No assertion-classified transactions.']},
    stop,
  ]});
});

test('06-states PTY: legacy blended history without a histogram stays unavailable', {skip, timeout:60000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'mini-legacy-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  await writeFile(join(root, 'maxoperf-kpis.ldjson'), JSON.stringify({schema_version:1, source_kind:'kpi', scenario_id:'a', scenario_ref:'cart',
    executor:'fixture', timestamp:42, label:'cart', count:2, sum_rt_ms:0, sumsq_rt_ms:0, min_rt_ms:0, max_rt_ms:0, rt_hist:{0:2}}) + '\n');
  drive([cli, 'inspect', root], {size:[120, 30], actions:[
    {expect:['SAVED', 'cart']},
    {key:'f', expect:['Passed', 'Outcome breakdown is unavailable for this selection', 'samples unavailable']},
  ]});
});
