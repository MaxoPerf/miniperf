// Run from the built repository with: node examples/extensions/result-aggregator/result-aggregator.mjs
import assert from 'node:assert/strict';
import { CriteriaEvaluator, ResultAggregator } from '@maxoperf/miniperf';

const originMs = 1700000000000;
const fastWorker = new ResultAggregator();
const slowWorker = new ResultAggregator();

for (let index = 0; index < 19; index++) {
  fastWorker.add({
    timestampMs: originMs + index,
    scenarioId: 'fast', scenarioRef: 'checkout', executor: 'k6',
    label: 'GET /cart', sampleKind: 'transaction',
    outcome: 'passed', elapsedMs: 10, responseCode: '200',
  });
}
slowWorker.add({
  timestampMs: originMs + 1000,
  scenarioId: 'slow', scenarioRef: 'checkout', executor: 'jmeter',
  label: 'GET /cart', sampleKind: 'transaction',
  outcome: 'failed_error_code', elapsedMs: 1000, responseCode: '503',
  error: { code: '503', message: 'Service Unavailable' },
});

const run = new ResultAggregator();
run.merge(fastWorker);
run.merge(slowWorker);
const populations = ['all', 'passed', 'failed_error_code', 'failed_assertion'].map(outcome => {
  const view = run.snapshot({sampleKind: 'transaction', outcome});
  return {outcome, count: view.count, p95Ms: view.p95Ms, p99Ms: view.p99Ms, histogram: view.rtHist};
});

const criterion = 'fail>0, continue as failed';
const verdict = new CriteriaEvaluator([criterion]).finish(run);
assert.deepEqual(populations.map(row => [row.count, row.p95Ms, row.p99Ms]), [
  [20,10,1000], [19,10,10], [1,1000,1000], [0,null,null],
]);
assert.equal(verdict.failed, true);
assert.equal(verdict.shouldStop, false);
console.log(JSON.stringify({populations, criterion, failed: verdict.failed, stop: verdict.shouldStop}, null, 2));
