// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {candidates, verifyResults} from '../scripts/ci/control-versions.mjs';

test('CI covers two distinct pins per control target, including both k6 paths, through the installed package', () => {
  const read = path => readFileSync(path,'utf8');
  const {groups} = JSON.parse(read('scripts/ci/test-plan.json'));
  const drivers = ['gatling','jmeter','k6','k6-browser','locust','playwright','selenium'];
  const second = groups.filter(group => group.name.startsWith('control-version-'));
  assert.deepEqual(second.map(group => group.command).toSorted(), drivers.map(name => 'bash scripts/ci/legs/control-version.sh '+name));
  for (const {name,files} of second) assert.ok(files.includes('test/control-native-extensions.test.mjs'),name);
  const first = groups.filter(group => group.env?.MINIPERF_CONTROL_DRIVERS);
  const on = runner => first.filter(group => group.runner === runner).flatMap(group => group.env.MINIPERF_CONTROL_DRIVERS.split(',')).toSorted();
  assert.deepEqual(on('ubuntu-24.04'),drivers);
  assert.deepEqual(on('ubuntu-24.04-arm'),['gatling','jmeter','k6','locust']);
  for (const {name,command} of first)
    assert.match(command.startsWith('bash ') ? read(command.slice(5)) : command,/^node scripts\/ci\/qualify-controls\.mjs$/m,name);
  const qualification=read('scripts/ci/qualify-controls.mjs');
  for(const name of ['qualify-control-effects.mjs','qualify-control-shop.mjs','qualify-mode-parity-standalone.mjs','control-parity.test.mjs','control-native-extensions.test.mjs'])
    assert.ok(qualification.includes("'test/"+name+"'"),name);
  for(const part of ['await packCli(','--test-reporter=./scripts/ci/require-all-tests.mjs']) assert.ok(qualification.includes(part),part);
  const toolbox = read('scripts/ci/install-toolbox.sh');
  const primary = {
    k6: /k6-v([0-9.]+)-linux/.exec(toolbox)[1],
    jmeter: /apache-jmeter-([0-9.]+)\.tgz/.exec(toolbox)[1],
    selenium: /chrome-for-testing-public\/([0-9.]+)\/linux64/.exec(toolbox)[1],
    gatling: /gatling-charts-highcharts-bundle-([0-9.]+)\.zip/.exec(read('scripts/ci/install-jvm-load.sh'))[1],
    locust: /^locust==([0-9.]+)/m.exec(read('scripts/ci/load-python.txt'))[1],
    playwright: JSON.parse(read('package.json')).dependencies['playwright-core'],
  };
  primary['k6-browser'] = primary.k6;
  for (const name of drivers) {
    for (const value of [primary[name],candidates[name]]) assert.match(value, /^\d+\.\d+\.\d+(?:\.\d+)?$/);
    assert.notEqual(candidates[name],primary[name]);
  }
});

test('passing a different driver, one proof, a skipped test or an empty selection cannot qualify a pin', () => {
  const first = 'checks frozen decisions against observed shop effects';
  const second = 'executes independently exported files and launches the frozen journey with opposite decisions';
  const extension = 'preserves reviewed hooks, source edits and ramp';
  function tap(driver,titles) {
    return titles.map((title,i) => 'ok '+(i+1)+' - '+driver+' '+title).join('\n') +
      '\n# pass '+titles.length+'\n# fail 0\n# skipped 0\n# todo 0\n';
  }
  for (const driver of Object.keys(candidates)) {
    const titles = ['k6','jmeter','gatling','locust'].includes(driver) ? [first,second,extension] : [first,second];
    const all = tap(driver,titles);
    verifyResults(driver,all);
    for (const output of ['', tap('other',titles), ...titles.map((_,i) => tap(driver,titles.filter((_,j) => i!==j))),
      all.replace('# pass '+titles.length,'# pass 0'), all.replace('fail 0','fail 1'),
      all.replace('skipped 0','skipped 1'), all.replace('todo 0','todo 1')]) {
      assert.throws(() => verifyResults(driver,output));
    }
  }
});
