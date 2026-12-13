import type {apiNativePlan} from '../../journey/api-native-plan.js';
import {k6CorrelationPlugin} from './k6-correlation-plugin.js';
import {k6RuntimePlugin} from './k6-runtime-plugin.js';

export function k6ApiExport(plan:ReturnType<typeof apiNativePlan>,timeoutMs:number):Record<string,string>{
  const {users,iterations,scenario}=plan;
  if(!Number.isSafeInteger(users)||users<1||!Number.isSafeInteger(iterations)||iterations<1||
     !Number.isSafeInteger(users*iterations)||!plan.steps.length)
    throw Error('Invalid k6 execution budget');

  // The host retains all instructions. Keep user-supplied literals in data positions.
  const steps=plan.steps.map(({id,method,url,status,extract,query,assertions})=>({
    id,method,url,status,extract,query,checks:assertions.map(check=>check.id),
  }));
  const ids=steps.flatMap(step=>step.checks);
  const bridge=ids.length>0;
  const correlate=steps.some(step=>step.extract||step.query);
  const send=correlate?'bindings.request(step.method, step.url, step.query':'http.request(step.method, step.url, null';
  const afterStatus=[
    ...(correlate?['if (step.extract) bindings.extract(response, step.extract);']:[]),
    ...(bridge?['for (const id of step.checks) evaluate(id, response, exec.vu.iterationInScenario, scenario);']:[]),
  ].map(line=>'\n    '+line).join('');
  const guard=bridge?`
  const port = __ENV.MINIPERF_RUNTIME_PORT;
  if (!/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535 ||
      !/^[A-Za-z0-9_-]{32,128}$/.test(__ENV.MINIPERF_RUNTIME_TOKEN) ||
      settings.httpDebug || settings.hosts)
    exec.test.abort('Missing or unsafe MiniPerf runtime bridge settings');`:'';
  const main=`// Run with: k6 run main.js
import http from 'k6/http';
import exec from 'k6/execution';
import { check, fail } from 'k6';
${bridge?"import { evaluate, runtimeThresholds } from './runtime.js';\n":''}${correlate?"import { createCorrelation } from './correlation.js';\n":''}
const scenario = ${JSON.stringify(scenario)};
// k6 restricts scenario names to ASCII letters, digits, underscores and dashes.
const nativeName = /^[A-Za-z0-9_-]+$/.test(scenario) ? scenario : 'miniperf';
export const options = {
  scenarios: {
    [nativeName]: { executor: 'per-vu-iterations', vus: ${users}, iterations: ${iterations} },
  },
  thresholds: {
    iterations: ['count==${users*iterations}'],
    checks: ['rate==1'],${bridge?'\n    ...runtimeThresholds,':''}
  },
};

const steps = ${JSON.stringify(steps,null,2)};

function verifySettings() {
  const settings = exec.test.options;
  const active = settings.scenarios[nativeName];
  if (!active || active.executor !== 'per-vu-iterations' || active.vus !== ${users} ||
      active.iterations !== ${iterations} || Object.keys(settings.scenarios).length !== 1 ||
      /^(1|t|true)$/i.test(__ENV.K6_NO_THRESHOLDS))
    exec.test.abort('Expected the exported MiniPerf schedule and thresholds');${guard}
}

export default function () {
  if (exec.vu.iterationInScenario === 0) verifySettings();${correlate?'\n  const bindings = createCorrelation();':''}
  for (const step of steps) {
    const response = ${send}, {
      redirects: 0,
      tags: { name: step.id, miniperf_scenario: scenario },
      responseCallback: http.expectedStatuses(step.status),
      responseType: step.checks.length || step.extract ? 'text' : 'none',
    });
    if (!check(response, { [step.id + ' HTTP ' + step.status]: r => r.status === step.status }))
      fail('Unexpected HTTP status for ' + step.id);${afterStatus}
  }
}
`;
  return {'main.js':main,...(correlate?{'correlation.js':k6CorrelationPlugin()}:{}),...(bridge?{'runtime.js':k6RuntimePlugin(ids,timeoutMs)}:{})};
}
