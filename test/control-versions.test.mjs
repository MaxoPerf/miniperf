import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'yaml';
import {candidates, verifyResults} from '../scripts/ci/control-versions.mjs';

test('native control workflow covers two distinct pins per target, including both k6 paths', () => {
  const read = path => readFileSync(path,'utf8');
  const {jobs} = parse(read('.github/workflows/native-control-versions.yml'));
  const {driver} = jobs.controls.strategy.matrix;
  assert.deepEqual(driver.toSorted(), ['gatling','jmeter','k6','k6-browser','locust','playwright','selenium']);
  const native = read('.github/workflows/native.yml');
  const jobsWithPrimary = [native,read('.github/workflows/native-load.yml')].flatMap(source =>
    Object.values(parse(source).jobs).flatMap(job => job.steps.filter(step =>
      step.run?.includes('node scripts/ci/qualify-controls.mjs')).flatMap(step => step.env.MINIPERF_CONTROL_DRIVERS.split(','))));
  assert.deepEqual(jobsWithPrimary.toSorted(),driver.toSorted());
  const primary = {
    k6: /k6-v([0-9.]+)-linux/.exec(native)[1],
    jmeter: /apache-jmeter-([0-9.]+)\.tgz/.exec(native)[1],
    selenium: /chrome-for-testing-public\/([0-9.]+)\/linux64\/chromedriver/.exec(native)[1],
    gatling: /gatling-charts-highcharts-bundle-([0-9.]+)\.zip/.exec(read('scripts/ci/install-jvm-load.sh'))[1],
    locust: /^locust==([0-9.]+)/m.exec(read('scripts/ci/load-python.txt'))[1],
    playwright: JSON.parse(read('package.json')).dependencies['playwright-core'],
  };
  primary['k6-browser'] = primary.k6;
  for (const name of driver) {
    for (const value of [primary[name],candidates[name]]) assert.match(value, /^\d+\.\d+\.\d+(?:\.\d+)?$/);
    assert.notEqual(candidates[name],primary[name]);
  }
});

test('passing a different driver, one proof, a skipped test or an empty selection cannot qualify a pin', () => {
  const both = 'ok 1 - k6 checks frozen decisions against observed shop effects\n' +
    'ok 2 - k6 executes independently exported files and launches the frozen journey with opposite decisions\n' +
    '# pass 2\n# fail 0\n# skipped 0\n# todo 0\n';
  verifyResults('k6', both);
  for (const output of ['', both.replaceAll('k6 ', 'k6-browser '), both.slice(both.indexOf('ok 2')),
    both.replace('pass 2','pass 3'), both.replace('fail 0','fail 1'),
    both.replace('skipped 0','skipped 1'), both.replace('todo 0','todo 1')]) {
    assert.throws(() => verifyResults('k6', output));
  }
});
