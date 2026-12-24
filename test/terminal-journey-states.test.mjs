// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {ResultAggregator} from '../dist/results.js';
import {renderTerminal} from '../dist/terminal/index.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const driver = fileURLToPath(new URL('./fixtures/terminal-scope-pty.py', import.meta.url));

test('06-prototype: keyboard-only filter, label detail, error and exchange survive a resize at 80x24 and 160x48', {skip:process.platform === 'win32', timeout:90000}, () => {
  // Saved artifacts of a recorded browser run; inspect never rewrites them or contacts the target.
  const saved = fileURLToPath(new URL('./fixtures/inspect-manifest', import.meta.url));
  const plain = spawnSync(process.execPath, [cli, 'inspect', saved, '--plain', '--filter=failed_assertion'], {encoding:'utf8'});
  assert.equal(plain.status, 0, plain.stderr);
  assert.doesNotMatch(plain.stdout, /\x1b\[/);
  // The frames below must report the same single failed checkout and its p95 as this transcript.
  assert.match(plain.stdout, /failed_assertion transactions 1, known failures 1, avg \d+ ms\n[\s\S]*checkout \(playwright\): 1 transaction, avg \d+ ms, known failures/);

  for (const [from, to] of [[[80, 24], [160, 48]], [[160, 48], [80, 24]]]) {
    const actions = [
      {expect:['SAVED', '▶ catalog', '? help']},
      {key:'j', expect:['▶ checkout']},
      {key:'f', expect:['Passed']},
      {key:'f', expect:['Failed — by error code']},
      {key:'f', expect:['Failed — by assertion', '▶ checkout', '533']},
      {key:'\r', expect:['scenarios › checkout ›']},
      {key:'e', expect:['503', 'Related sample']},
      // The key bar wraps only at 80 columns, so it proves the frame was redrawn at the new size.
      {resize:to, expect:['503', 'Related sample', 'checkout', to[0] === 80 ? 'second\na explain' : 'second  a explain']},
      {key:'\x1b', expect:['scenarios › checkout ›']},
      {key:'\x1b', expect:['▶ checkout', 'Failed — by assertion']},
    ];
    const session = spawnSync('python3', [driver, process.execPath, cli, 'inspect', saved, '--show-evidence'],
      {input:JSON.stringify({size:from, actions}), encoding:'utf8', timeout:30000, env:{...process.env, NO_COLOR:'1'}});
    assert.equal(session.status, 0, session.stderr);
    const frames = JSON.parse(session.stdout);
    for (const [i, frame] of frames.entries()) {
      const [columns, rows] = i >= 7 ? to : from;
      const lines = frame.split('\n');
      assert.ok(lines.length <= rows, i + ': ' + lines.length + ' rows\n' + frame);
      for (const line of lines) assert.ok([...line].length <= columns, i + ' from ' + from + ': ' + line);
    }
  }
});

test('06-states: a silent running source is marked stale and legacy blended history stays unavailable', () => {
  const aggregator = new ResultAggregator();
  aggregator.add({timestampMs:1000, scenarioId:'cart', scenarioRef:'cart', executor:'http', label:'cart', sampleKind:'transaction', outcome:'passed', elapsedMs:10});
  const running = {aggregator, status:'running', filter:'all'};
  assert.doesNotMatch(renderTerminal({...running, now:5000}, 120, 30), /STALE/);
  assert.match(renderTerminal({...running, now:9000}, 120, 30), /RUNNING · STALE/);
  assert.doesNotMatch(renderTerminal({...running, status:'saved', now:9000}, 120, 30), /STALE/);

  const legacy = new ResultAggregator();
  legacy.addHistoricalRows([{schema_version:1, source_kind:'kpi', scenario_id:'a', scenario_ref:'cart', executor:'fixture',
    timestamp:42, label:'cart', count:2, sum_rt_ms:0, sumsq_rt_ms:0, min_rt_ms:0, max_rt_ms:0, rt_hist:{0:2}}]);
  const frame = renderTerminal({aggregator:legacy, status:'saved', filter:'passed'}, 120, 30);
  assert.match(frame, /Outcome breakdown is unavailable for this selection/);
  assert.match(frame, /samples unavailable/);
});
