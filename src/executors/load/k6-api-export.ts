import {validateNativePayload} from '../../journey/api-native-payload.js';
import {apiNativeControls,apiNativeLabels,publicNativeControl,type apiNativePlan} from '../../journey/api-native-plan.js';
import {k6CorrelationPlugin} from './k6-correlation-plugin.js';
import {k6RuntimePlugin} from './k6-runtime-plugin.js';

// Build both kinds of k6 export from the same public request fields.
// Keep authored data in JSON literals and provider instructions in the host.
export function k6RequestSource(steps:ReturnType<typeof apiNativePlan>['steps']) {
  const requests=steps.map(step=>{
    const payload=validateNativePayload(step);
    const {id,method,url,status,extract,query,data}=step;
    return {id,method,url,status,extract,query,data,...payload,...(step.ttl&&{ttl:step.ttl}),
      ...(step.when&&{when:step.when}),...(step.retry&&{retry:step.retry}),...(step.cleanup&&{cleanup:true}),...(step.upload&&{upload:step.upload})};
  });
  const uploads=requests.some(step=>step.upload);
  const correlate=requests.some((step,i)=>step.extract||step.query||
    steps[i].assertions.some(check=>check.action==='read'));
  const headers=requests.some(step=>step.headers!==undefined);
  const bodyOf=uploads?'bodyOf(step)':'step.body ?? null';
  const body=requests.some(step=>step.body!==undefined)||uploads;
  return {
    requests,correlate,uploads,
    payload:headers||body,
    send:correlate?'bindings.request(step.method, step.url, step.query':
      'http.request(step.method, step.url, '+(body?bodyOf:'null'),
    headerOption:headers?'\n      ...(step.headers && { headers: step.headers }),':'',
    bodyArgument:correlate&&body?', '+bodyOf:'',
  };
}

// Pair an extraction verdict with its HTTP observation in both exports.
export const k6Rate = "import { Rate } from 'k6/metrics';\nconst extraction = new Rate('miniperf_extract');";
export const k6Extract = `    if (step.extract) {
      let passed = false;
      try {
        bindings.extract(response, step.extract, step.ttl);
        passed = true;
      } finally {
        extraction.add(passed, tags);
      }
    }`;

export function k6ApiExport(plan:ReturnType<typeof apiNativePlan>,timeoutMs:number):Record<string,string>{
  const {users,iterations,scenario,control}=plan;
  if(!Number.isSafeInteger(users)||users<1||!Number.isSafeInteger(iterations)||iterations<1||
     !Number.isSafeInteger(users*iterations)||(!plan.steps.length&&!apiNativeLabels(plan).length))
    throw Error('Invalid k6 execution budget');

  const {requests,correlate,uploads,payload,send,headerOption,bodyArgument}=k6RequestSource(plan.steps);
  const retries=requests.some(step=>step.retry),cleanups=requests.some(step=>step.cleanup),whens=requests.some(step=>step.when);
  // Plans without act, type or read keep the plain list of assertion IDs.
  const acts=plan.steps.some(step=>step.assertions.some(check=>check.action));
  const think=plan.steps.some(step=>step.thinkTimeMs);
  const ids=plan.steps.flatMap(step=>step.assertions.map(check=>check.id));
  const grants=plan.steps.filter(step=>step.authorize).map(step=>step.id);
  if(grants.length&&(uploads||retries||cleanups||whens||
      plan.steps.some(step=>step.authorize&&(step.query||step.data||step.body!==undefined))))
    throw Error('Request authorization requires a single literal request');
  const steps=requests.map((request,index)=>({
    ...request,...(plan.steps[index].authorize&&{authorize:true}),...(plan.steps[index].thinkTimeMs&&{thinkTime:plan.steps[index].thinkTimeMs}),
    ...(acts&&{origin:new URL(request.url).origin}),
    checks:plan.steps[index].assertions.map(({id,action,save,headers,body})=>
      acts?{id,action,save,headers,body}:id),
  }));
  const bridge=ids.length>0||grants.length>0||!!control;
  const afterStatus=[
    ...(correlate?[k6Extract.trimStart()]:[]),
    ...(acts?[`runChecks(step, response${correlate?', bindings':''}${control?', deadline':''});`]:
      ids.length?[control?'for (const id of step.checks) evaluate(id, response, exec.vu.iterationInScenario, scenario, undefined, deadline);':'for (const id of step.checks) evaluate(id, response, exec.vu.iterationInScenario, scenario);']:[]),
    ...(think?[control?'if (step.thinkTime) sleep(Math.min(step.thinkTime, remaining()) / 1000);':'if (step.thinkTime) sleep(step.thinkTime / 1000);']:[]),
    ...(control?['return response;']:[]),
  ].map(line=>'\n    '+line).join('');
  const guard=bridge?`
  const port = __ENV.MINIPERF_RUNTIME_PORT;
  if (${grants.length?"__ENV.MINIPERF_RUNTIME_PROTOCOL !== '"+(control?'3':'2')+"' || ":''}!/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535 ||
      !/^[A-Za-z0-9_-]{32,128}$/.test(__ENV.MINIPERF_RUNTIME_TOKEN) ||
      settings.httpDebug || settings.hosts)
    exec.test.abort('Missing or unsafe MiniPerf runtime bridge settings');`:payload?`
  if (settings.httpDebug || settings.hosts)
    exec.test.abort('Unsafe k6 request payload settings');`:'';
  const follow=acts?`
// Run the runtime steps in order. act and type replace the response they read.
function runChecks(step, response${correlate?', bindings':''}${control?', deadline':''}) {
  let origin = step.origin;
  for (const { id, action, save, headers = {}, body } of step.checks) {
    const reply = evaluate(id, response, exec.vu.iterationInScenario, scenario, action${control?', deadline':''});
    if (action === 'read') bindings.bind(save, reply.value, origin);
    else if (action) {
      const previous = origin;
      origin = /^https?:\\/\\/[^/?#]+/.exec(reply.url)[0];
      // Project headers never cross origins.
      const sent = origin === previous ? headers :
        body === undefined ? {} : { 'content-type': headers['content-type'] };
      ${control?"if (deadline <= Date.now()) throw Error('MiniPerf control timed out');\n      ":''}response = http.request(reply.method, reply.url, body ?? null, {
        redirects: 0,${plan.isolateCookies?' jar: new http.CookieJar(),':''}${control?" timeout: Math.min(60000, deadline - Date.now()) + 'ms',":''} headers: sent,
        tags: { name: id, miniperf_scenario: scenario },
        responseCallback: http.expectedStatuses({ min: 100, max: 399 }),
        responseType: 'text',
      });
      // One failed check covers status and size, so a last follow-up cannot pass unnoticed.
      if (!check(response, { [id + ' HTTP below 400']: r => r.status >= 100 && r.status < 400 &&
          (!r.body || fits(r.body, 32768)) }))
        fail('Unexpected HTTP response for ' + id);
    }
  }
}
`:'';
  const data=plan.datasets;
  const ramp=plan.rampUpMs;
  // Neither authored waits nor slow requests may hit k6's default ten minute limit.
  // Allow its 60 s request timeout for every request, within the host's 24 day cap.
  // A bounded control covers its own body and refreshes. One-shot visits have four exchanges.
  const controlMs=control?Array.from(apiNativeControls(control)).reduce((sum,node)=>
    sum+(node.timeoutMs??4*timeoutMs),timeoutMs):0;
  const limit=Math.min(2147483,600+Math.ceil(((ramp??0)+iterations*plan.steps.reduce((sum,step)=>
    sum+(step.thinkTimeMs??0)+(step.authorize?timeoutMs:0)+60000*(1+step.assertions.filter(check=>check.allow).length),controlMs))/1000));
  const {index,count}=plan.shard??{index:0,count:1};
  const dataset=data?`
const datasets = ${JSON.stringify(data)};

// The global user (or user iteration) owns one row across every worker.
function withData(url, data) {
  const user = ${index} + (exec.vu.idInTest - 1) * ${count};
  const pairs = Object.keys(data).map(key => {
    const [name, column] = data[key].split('.');
    const { perIteration, rows } = datasets[name];
    const row = perIteration ? user * ${iterations} + exec.vu.iterationInScenario : user;
    return encodeURIComponent(key) + '=' + encodeURIComponent(rows[row % rows.length][column]);
  });
  return url + (url.includes('?') ? '&' : '?') + pairs.join('&');
}
`:'';
  const request=data?send.replace('step.url','step.data ? withData(step.url, step.data) : step.url'):send;
  const main=`// Run with: k6 run main.js
import http from 'k6/http';${uploads?"\nimport { b64decode as miniperfDecode } from 'k6/encoding';":''}
import exec from 'k6/execution';
import { check, fail${ramp||think||retries?', sleep':''} } from 'k6';
${bridge?"import { evaluate, runtimeThresholds"+(grants.length?', authorize':'')+(control?', runControls':'')+(acts?', fits':'')+" } from './runtime.js';\n":''}${correlate?"import { createCorrelation } from './correlation.js';\n"+k6Rate:''}
const scenario = ${JSON.stringify(scenario)};
// k6 restricts scenario names to ASCII letters, digits, underscores and dashes.
const nativeName = /^[A-Za-z0-9_-]+$/.test(scenario) ? scenario : 'miniperf';
export const options = {
  scenarios: {
    [nativeName]: { executor: 'per-vu-iterations', vus: ${users}, iterations: ${iterations}, maxDuration: '${limit}s' },
  },
  thresholds: {
    iterations: ['count==${users*iterations}'],
    checks: ['rate==1'],${bridge?'\n    ...runtimeThresholds,':''}
  },
};

const steps = ${JSON.stringify(steps,null,2)};${control?`
const byId = new Map(steps.map(step => [step.id, step]));
const control = ${JSON.stringify(publicNativeControl(control))};`:''}
${uploads?`
function bodyOf(step) {
  return step.upload ? { [step.upload.field]: http.file(step.upload.base64 === undefined ? step.upload.content : miniperfDecode(step.upload.base64, 'std'), step.upload.filename, step.upload.contentType) } :
    (step.body ?? null);
}
`:''}${dataset}${follow}

function verifySettings() {
  const settings = exec.test.options;
  const active = settings.scenarios[nativeName];
  if (!active || active.executor !== 'per-vu-iterations' || active.vus !== ${users} ||
      active.iterations !== ${iterations} || Object.keys(settings.scenarios).length !== 1 ||
      /^(1|t|true)$/i.test(__ENV.K6_NO_THRESHOLDS))
    exec.test.abort('Expected the exported MiniPerf schedule and thresholds');${guard}
}

export default function () {
  if (exec.vu.iterationInScenario === 0) verifySettings();${ramp?`
  if (exec.vu.iterationInScenario === 0) sleep(${ramp/1000} * (exec.vu.idInTest - 1) / ${users});`:''}${correlate?'\n  const bindings = createCorrelation();':''}
${control?`  const user = ${index+1} + (exec.vu.idInTest - 1) * ${count};
  runControls(control, user, exec.vu.iterationInScenario + 1, (node, deadline${correlate?', bindings':''}) => {
    const remaining = () => {
      const ms = deadline - Date.now();
      if (ms <= 0) throw Error('MiniPerf control timed out');
      return ms;
    };
    if (node.refresh) {
      const { method, url, headers } = node.refresh;
      const response = http.request(method, url, null, {
        redirects: 0,${plan.isolateCookies?' jar: new http.CookieJar(),':''} headers: headers || {},
        timeout: Math.min(60000, remaining()) + 'ms', responseType: 'text',
        tags: { name: node.id, miniperf_scenario: scenario },
        responseCallback: http.expectedStatuses({ min: 100, max: 399 }),
      });
      if (!check(response, { [node.id + ' HTTP below 400']: r => r.status >= 100 && r.status < 400 }))
        fail('Unexpected HTTP refresh status');
      return response;
    }
    const step = byId.get(node.stepId);`:(cleanups?'  let failure;\n':'')+'  for (const step of steps) {'}${cleanups?`
    if (failure && !step.cleanup) continue;`:''}${whens?`
    if (step.when && bindings.is(step.when.var, step.when.equals) === !!step.when.negate) continue;`:''}${cleanups?`
    try {`:''}
    ${grants.length?'if (step.authorize) authorize(step, exec.vu.iterationInScenario, scenario);\n    ':''}const tags = { name: step.id, miniperf_scenario: scenario };${correlate?`
    const metadata = exec.vu.metrics.metadata;
    if (step.extract) metadata.miniperf_portable_v1 = 'extract:' + exec.scenario.iterationInTest + ':' + step.id;
    try {` : ''}
    ${retries?'const send = () =>':'const response ='} ${request}, {
      redirects: 0,${plan.isolateCookies?' jar: new http.CookieJar(),':''}${control?" timeout: Math.min(60000, remaining()) + 'ms',":''}${headerOption}
      tags,
      responseCallback: http.expectedStatuses(${retries?'step.status, ...(step.retry ? step.retry.statuses : [])':'step.status'}),
      responseType: ${control?"'text'":"step.checks.length || step.extract ? 'text' : 'none'"},
    }${bodyArgument});${retries?`
    let response = send();
    // Journey retry: attempts counts every send. Only the listed statuses repeat.
    for (let attempt = 1; step.retry && attempt < step.retry.attempts && step.retry.statuses.includes(response.status); attempt++) {
      sleep(step.retry.delayMs / 1000);
      response = send();
        }`:''}
    if (!check(response, { [step.id + ' HTTP ' + step.status]: r => r.status === step.status }))
      fail('Unexpected HTTP status for ' + step.id);${afterStatus}${correlate?`
    } finally {
      delete metadata.miniperf_portable_v1;
    }` : ''}${cleanups?`
    } catch (error) {
      // Later cleanup steps still run. The first failure ends the iteration afterwards.
      failure = failure ?? error;
    }`:''}
  }${control?(correlate?', bindings);':');'):cleanups?'\n  if (failure) throw failure;':''}
}
`;
  return {'main.js':main,...(correlate?{'correlation.js':k6CorrelationPlugin()}:{}),...(bridge?{'runtime.js':k6RuntimePlugin(ids,timeoutMs,!!control,grants)}:{})};
}
