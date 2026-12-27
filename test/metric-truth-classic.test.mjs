// tier: e2e
// ApacheBench, Siege, Tsung and Vegeta, compared with what a local server really received. Each case starts the packed command.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cases } from './metric-truth-cases.mjs';
import { check, checkRuleResults, checkSecrets } from './metric-truth-check.mjs';
import { run } from './metric-truth-run.mjs';

const tool = { ab: 'MINIPERF_AB_PATH', abFailed: 'MINIPERF_AB_PATH', siege: 'MINIPERF_SIEGE_PATH', vegeta: 'MINIPERF_VEGETA_PATH',
  tsung: 'MINIPERF_TSUNG_PATH', tsungCut: 'MINIPERF_TSUNG_PATH', tsungDropped: 'MINIPERF_TSUNG_PATH', tsungRefused: 'MINIPERF_TSUNG_PATH' };

// feature: executors/ab executors/siege executors/tsung executors/vegeta
for (const [name, variable] of Object.entries(tool))
  test(`${name}: every metric matches what the target served`, { timeout: 180_000, skip: !process.env[variable] && `Set ${variable}` }, async () => {
    const result = await run(cases[name]);
    check(cases[name], result);
    if (cases[name].quiet) {
      assert.ok(result.rules, 'the rule results file is saved next to the verdict file');
      checkRuleResults(result.rules, result.verdicts);
    }
  });

// feature: executors/ab executors/siege executors/tsung executors/vegeta executors/jmeter executors/locust
for (const [executor, variable] of Object.entries({ siege: 'MINIPERF_SIEGE_PATH', tsung: 'MINIPERF_TSUNG_PATH', ab: 'MINIPERF_AB_PATH',
  vegeta: 'MINIPERF_VEGETA_PATH', jmeter: 'MINIPERF_JMETER_PATH', locust: 'MINIPERF_LOCUST_PATH' }))
  test(`secretUrl-${executor}: a secret in an address stays in no saved file`, { timeout: 180_000, skip: !process.env[variable] && `Set ${variable}` },
    async () => checkSecrets(await run(cases['secretUrl-' + executor])));
