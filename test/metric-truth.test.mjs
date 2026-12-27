// tier: e2e
// Every result metric of every executor, compared with what a local server really received. Each case starts the packed command.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cases } from './metric-truth-cases.mjs';
import { check, checkRuleResults, checkSecrets } from './metric-truth-check.mjs';
import { run } from './metric-truth-run.mjs';

const env = process.env;
// What a case needs on the machine. Copy each list from the skip of the existing e2e test of that executor.
const needs = {
  apiritif: ['MINIPERF_TEST_APIRITIF_PYTEST'], apiritifScript: ['MINIPERF_TEST_APIRITIF_PYTEST'], secretApiritif: ['MINIPERF_TEST_APIRITIF_PYTEST'],
  jmeter: ['MINIPERF_JMETER_PATH'],
  k6: ['MINIPERF_K6_PATH'], k6Throws: ['MINIPERF_K6_PATH'], k6Broken: ['MINIPERF_K6_PATH'], k6NoRequest: ['MINIPERF_K6_PATH'], secretK6: ['MINIPERF_K6_PATH'],
  gatling: ['MINIPERF_GATLING_PATH', 'MINIPERF_GATLING_PROJECT'], gatlingScript: ['MINIPERF_GATLING_PATH', 'MINIPERF_GATLING_PROJECT', 'MINIPERF_GATLING_SCALA_MAVEN_REPOSITORY'],
  locust: ['MINIPERF_LOCUST_PATH'], molotov: ['MINIPERF_MOLOTOV_PATH'], external: [],
  grinder: ['MINIPERF_GRINDER_HOME', 'MINIPERF_GRINDER_JAVA'],
  junit: ['MINIPERF_TEST_JAVA', 'MINIPERF_TEST_JUNIT_JAR'], testng: ['MINIPERF_TEST_JAVA', 'MINIPERF_TEST_TESTNG_CP'],
  mocha: ['MINIPERF_TEST_MOCHA'], secretMocha: ['MINIPERF_TEST_MOCHA'], robot: ['MINIPERF_TEST_ROBOT'],
  pytest: ['MINIPERF_TEST_PYTEST'], secretPytest: ['MINIPERF_TEST_PYTEST'], newman: ['MINIPERF_TEST_NEWMAN'],
  wdio: ['MINIPERF_TEST_WDIO', 'MINIPERF_TEST_CHROME', 'MINIPERF_TEST_CHROMEDRIVER'],
  nunit: ['MINIPERF_TEST_DOTNET'], xunit: ['MINIPERF_TEST_DOTNET'],
  selenium: ['MINIPERF_TEST_SELENIUM_PYTEST', 'MINIPERF_TEST_CHROME', 'MINIPERF_TEST_CHROMEDRIVER'],
  seleniumScript: ['MINIPERF_TEST_SELENIUM_PYTEST', 'MINIPERF_TEST_CHROME', 'MINIPERF_TEST_CHROMEDRIVER'],
  secretSelenium: ['MINIPERF_TEST_SELENIUM_PYTEST', 'MINIPERF_TEST_CHROME', 'MINIPERF_TEST_CHROMEDRIVER'],
  playwright: ['MINIPERF_TEST_PLAYWRIGHT'],
};
const skip = (name) => { const absent = needs[name].filter((key) => !env[key]); return absent.length > 0 && `Set ${absent.join(', ')}`; };

async function prove(name) {
  const result = await run(cases[name]);
  if (cases[name].secrets) return checkSecrets(result);
  check(cases[name], result);
  if (cases[name].quiet) {
    assert.ok(result.rules, 'the rule results file is saved next to the verdict file');
    checkRuleResults(result.rules, result.verdicts);
  }
}

// feature: executors/apiritif executors/jmeter executors/k6 executors/gatling executors/locust executors/molotov executors/grinder executors/external
for (const name of ['apiritif', 'apiritifScript', 'jmeter', 'k6', 'k6Throws', 'k6Broken', 'k6NoRequest', 'gatling', 'gatlingScript', 'locust', 'molotov', 'external', 'grinder'])
  test(`${name}: every metric matches what the target served`, { timeout: 180_000, skip: skip(name) }, () => prove(name));

// feature: executors/junit executors/testng executors/mocha executors/robot executors/pytest executors/newman executors/wdio executors/nunit executors/xunit
for (const name of ['junit', 'testng', 'mocha', 'robot', 'pytest', 'newman', 'wdio', 'nunit', 'xunit'])
  test(`${name}: every metric matches what the target served`, { timeout: 180_000, skip: skip(name) }, () => prove(name));

// feature: executors/selenium executors/playwright
for (const name of ['selenium', 'seleniumScript', 'playwright'])
  test(`${name}: every metric matches what the target served`, { timeout: 180_000, skip: skip(name) }, () => prove(name));

// feature: executors/apiritif executors/k6 executors/pytest executors/mocha executors/selenium
for (const name of ['secretApiritif', 'secretK6', 'secretPytest', 'secretMocha', 'secretSelenium'])
  test(`${name}: a secret reaches no file, label or error message in any spelling`, { timeout: 180_000, skip: skip(name) }, () => prove(name));

test('without the platform profile the URL path of an error message stays hidden', { timeout: 180_000, skip: skip('apiritif') }, async () => {
  const messages = (result) => result.errors.map((row) => row.responseMessage).join('\n');
  const plain = await run(cases.apiritif, { profile: false });
  assert.match(messages(plain), /\/\*{8}/);
  assert.doesNotMatch(messages(plain), /\/missing/);
  assert.match(messages(await run(cases.apiritif)), /\/missing/);
});

for (const [executor, variable] of Object.entries({ jmeter: 'MINIPERF_JMETER_PATH', locust: 'MINIPERF_LOCUST_PATH' }))
  test(`secretUrl-${executor}: a secret in an address stays in no saved file`, { timeout: 180_000, skip: !env[variable] && `Set ${variable}` },
    async () => checkSecrets(await run(cases['secretUrl-' + executor])));
