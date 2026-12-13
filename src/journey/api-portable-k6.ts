import { redactEvidenceText } from '../evidence.js';
import { redactResultText } from '../ldjson.js';
import { portableK6Header } from '../executors/load/k6-results.js';
import { k6CorrelationPlugin } from '../executors/load/k6-correlation-plugin.js';
import { apiNativePlan, type ApiNativePlan } from './api-native-plan.js';
import { checkContent } from './bundle.js';

function standalone({scenario, users, iterations, steps}: ApiNativePlan): string {
  const correlate = steps.some(s => s.extract || s.query);
  // The standalone plugin imports the same k6 primitives as a plain request.
  // Embed the complete reviewed source without rewriting or evaluating it.
  const prelude = correlate ? k6CorrelationPlugin() : `import http from 'k6/http';
import exec from 'k6/execution';
import { check, fail } from 'k6';
`;
  const send = correlate ? 'bindings.request(step.method, step.url, step.query' : 'http.request(step.method, step.url, null';
  const requests = steps.map(({ id, method, url, status, extract, query }) => ({ id, method, url, status, extract, query }));
  return `${portableK6Header}
// Run through MiniPerf with load.yaml or directly with k6 run main.js.
${correlate ? "import { Rate } from 'k6/metrics';\nconst extraction = new Rate('miniperf_extract');" : ''}
${prelude}
const scenario = ${JSON.stringify(scenario)};
const steps = ${JSON.stringify(requests, null, 2)};
const assigned = __ENV.MINIPERF_K6_SHARD_USERS;
const users = assigned === undefined ? ${users} : Number(assigned);
const budget = users * ${iterations};

export const options = {
  vus: users,
  iterations: budget,
  thresholds: {
    checks: ['rate==1'],
    iterations: ['count==' + budget],
  },
};

function verifySchedule() {
  const settings = exec.test.options;
  const shard = settings.scenarios.default;
  if ((assigned !== undefined && (!__ENV.MAXOPERF_RUN_ID || !__ENV.MAXOPERF_RUNNER_ID ||
      !__ENV.MAXOPERF_SCENARIO_MANIFEST || !/^[1-9][0-9]{0,4}$/.test(assigned))) ||
      !shard || Object.keys(settings.scenarios).length !== 1 ||
      shard.executor !== 'shared-iterations' || shard.vus !== users || users > ${users} ||
      shard.iterations !== budget || settings.executionSegment ||
      settings.executionSegmentSequence || settings.httpDebug || settings.hosts ||
      /^(1|t|true)$/i.test(__ENV.K6_NO_THRESHOLDS))
    exec.test.abort('Expected the portable MiniPerf YAML schedule and thresholds');
}

function request(step${correlate ? ', bindings' : ''}) {
  const tags = { name: step.id, miniperf_scenario: scenario };
  // Metadata travels with both JSON and CSV points without creating a
  // high-cardinality time series for every iteration.
  const metadata = exec.vu.metrics.metadata;
  metadata.miniperf_portable_v1 = step.extract
    ? 'extract:' + exec.scenario.iterationInTest + ':' + step.id : 'request';
  try {
    const response = ${send}, {
      redirects: 0,
      tags,
      responseCallback: http.expectedStatuses(step.status),
      responseType: step.extract ? 'text' : 'none',
    });
    if (!check(response, { [step.id + ' HTTP ' + step.status]: r => r.status === step.status }))
      fail('Unexpected HTTP status for ' + step.id);${correlate ? `
    if (step.extract) {
      let passed = false;
      try {
        bindings.extract(response, step.extract);
        passed = true;
      } finally {
        extraction.add(passed, tags);
      }
    }` : ''}
  } finally {
    delete metadata.miniperf_portable_v1;
  }
}

export default function () {
  if (exec.vu.iterationInScenario === 0) verifySchedule();${correlate ? '\n  const bindings = createCorrelation();' : ''}
  for (const step of steps) request(step${correlate ? ', bindings' : ''});
}
`;
}

/** Compile in memory. Publication, registration and execution are separate actions. */
export function compilePortableK6(yaml: string) {
  const plan = apiNativePlan(yaml);
  if (plan.steps.some(step => step.assertions.length))
    throw Error('Portable k6 load projects cannot run runtime AI assertions');
  const {scenario, users, iterations} = plan;
  if (scenario.trim() !== scenario || Object.hasOwn(Object.prototype, scenario) || scenario === 'prototype')
    throw Error('Choose a non-reserved portable scenario name without surrounding spaces');
  // These names become visible request tags and report labels in k6.
  for (const label of [scenario, ...plan.steps.map(step => step.id)]) {
    if (redactResultText(redactEvidenceText(label)) !== label)
      throw Error('Use public scenario names and step IDs in portable k6 projects');
  }
  const name = JSON.stringify(scenario);
  const wrapper = `# Run this project with MiniPerf. Keep main.js beside this file.
# k6 shares concurrency × iterations across users on each worker.
# The shared schedule does not guarantee equal iterations per user.
execution:
  - executor: k6
    scenario: ${name}
    loadSource: yaml
    concurrency: ${users}
    iterations: ${iterations}
scenarios:
  ${name}:
    script: main.js
`;
  const files: Record<string, string> = { 'load.yaml': wrapper, 'main.js': standalone(plan) };
  if (Buffer.byteLength(wrapper) + Buffer.byteLength(files['main.js']) > 16 * 1024 * 1024)
    throw Error('Portable k6 project exceeds the 16 MiB bundle limit');
  for (const [file, text] of Object.entries(files)) checkContent(text, file);
  const summary = {executor: 'k6', scenario, users, iterations, requests: plan.steps.length * users * iterations,
    runtimeCalls: 0, files: Object.keys(files)};
  return {files, steps: [], summary, plan};
}
