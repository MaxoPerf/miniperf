// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'native-summary-'));
  t.after(() => rmSync(cwd, {recursive: true, force: true}));
  return {
    save: project => writeFileSync(join(cwd, 'project.yaml'), JSON.stringify(project)),
    run: (...args) => execFileSync(process.execPath, [resolve('dist/cli.js'), ...args], {cwd, encoding: 'utf8'})
  };
}

test('frozen native export describes a single runtime decision', t => {
  const {save, run} = fixture(t);
  save({
    execution: [{scenario: 'shop', executor: 'browser', driver: 'playwright'}],
    scenarios: {shop: {steps: [{go: 'https://example.test'}, {if: {ai: 'Ready?'}, then: []}]}}
  });
  run('compile', 'project.yaml');
  const output = run('compile', 'project.yaml', '--frozen', '--executor', 'playwright', '--output', 'export');
  assert.match(output, /up to 1 runtime decision$/m);
});

for (const grouped of [false, true]) {
  test((grouped ? 'grouped' : 'single') + ' native plan uses the runtime decision count', t => {
    const {save, run} = fixture(t);
    const request = {id: 'lookup', request: {url: 'https://example.test', status: 200}};
    for (const [count, wording] of [[0, '0 runtime decisions'], [1, '1 runtime decision'], [2, '2 runtime decisions']]) {
      const steps = [request];
      for (let i = 0; i < count; i++) steps.push({id: 'check' + i, mode: 'runtime', ai: 'Is the item available?'});
      const execution = [{executor: 'http', scenario: 'stock'}];
      const scenarios = {stock: {steps}};
      if (grouped) {
        execution.push({executor: 'http', scenario: 'catalog'});
        scenarios.catalog = {steps: [request]};
      }
      save({version: 1, execution, scenarios});
      const output = run('plan', 'project.yaml', '--executor', 'k6');
      assert.ok(output.split('\n').some(line => line.endsWith('up to ' + wording)), output);
    }
  });
}
