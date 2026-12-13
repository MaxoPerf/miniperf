import { redactEvidenceText } from '../evidence.js';
import { redactResultText } from '../ldjson.js';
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
  return `// Run through MiniPerf with load.yaml or directly with k6 run main.js.
import { Counter } from 'k6/metrics';
${prelude}
const scenario = ${JSON.stringify(scenario)};
const steps = ${JSON.stringify(requests, null, 2)};
const accounted = new Counter('miniperf_budget_accounted');

export const options = {
  vus: ${users},
  iterations: ${users * iterations},
  thresholds: {
    checks: ['rate==1'],
    miniperf_budget_accounted: ['count==${users * iterations}'],
  },
};

function verifySchedule() {
  const settings = exec.test.options;
  const shard = settings.scenarios.default;
  if (!shard || Object.keys(settings.scenarios).length !== 1 ||
      shard.executor !== 'shared-iterations' || shard.vus < 1 || shard.vus > ${users} ||
      shard.iterations !== shard.vus * ${iterations} || settings.executionSegment ||
      settings.executionSegmentSequence || settings.httpDebug || settings.hosts ||
      /^(1|t|true)$/i.test(__ENV.K6_NO_THRESHOLDS))
    exec.test.abort('Expected the portable MiniPerf YAML schedule and thresholds');
  return shard.iterations;
}

export default function () {
  const budget = verifySchedule();${correlate ? '\n  const bindings = createCorrelation();' : ''}
  for (const step of steps) {
    const response = ${send}, {
      redirects: 0,
      tags: { name: step.id, miniperf_scenario: scenario },
      responseCallback: http.expectedStatuses(step.status),
      responseType: step.extract ? 'text' : 'none',
    });
    if (!check(response, { [step.id + ' HTTP ' + step.status]: r => r.status === step.status }))
      fail('Unexpected HTTP status for ' + step.id);${correlate ? '\n    if (step.extract) bindings.extract(response, step.extract);' : ''}
  }
  // Each worker checks a fixed global threshold. Account for work assigned
  // elsewhere once, then count only fully completed local iterations.
  accounted.add(exec.scenario.iterationInTest === 0 ? ${users * iterations} - budget + 1 : 1);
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
