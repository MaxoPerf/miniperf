// tier: integration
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
  const qualification=read('scripts/ci/qualify-controls.mjs');
  for(const name of ['qualify-control-effects.mjs','qualify-control-shop.mjs','control-parity.test.mjs','control-native-extensions.test.mjs'])
    assert.ok(qualification.includes("'test/"+name+"'"),name);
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

test('native regression suites use matching installed engines and reject skips', () => {
  const commands = (file,job) => parse(readFileSync('.github/workflows/'+file+'.yml','utf8'))
    .jobs[job].steps.flatMap(step => step.run?.split('\n') ?? []);
  const primary = commands('native','selected-native');
  const python = commands('native-load','python');
  const jvm = commands('native-load','jvm');
  const check = (lines,file,filter) => assert.ok(lines.some(line => line.includes('require-all-tests.mjs') &&
    line.includes('test/control-'+file+'.test.mjs') && (filter ? line.includes(filter) : !line.includes('--test-name-pattern'))),file);
  check(primary,'native-script',"'^k6 '");
  check(primary,'native-run',"'^(k6|jmeter) '");
  check(primary,'native-jmeter');
  check(primary,'runtime-serve');
  check(python,'native-script',"'^locust '");
  check(python,'native-run',"'^locust '");
  check(jvm,'native-gatling');
  check(jvm,'native-run',"'^gatling '");
  const compatibility = parse(readFileSync('.github/workflows/native-control-versions.yml','utf8'));
  assert.ok(compatibility.on.pull_request.paths.includes('test/control-native-extensions.test.mjs'));
});
