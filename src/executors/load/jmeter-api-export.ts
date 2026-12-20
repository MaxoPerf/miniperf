import { validNativeLabel, responseSelector, apiCorrelationKey, apiCorrelationSegment, apiCorrelationVariable, type NativeControlItem, type apiNativePlan } from '../../journey/api-native-plan.js';
import { multipartUpload, validateNativePayload } from '../../journey/api-native-payload.js';
import { bool, element, prop } from './jmeter-elements.js';
import { jmeterCorrelationPlugin } from './correlation-plugins.js';
import { jmeterRuntimePlugin } from './jmeter-runtime-plugin.js';

type Plan = ReturnType<typeof apiNativePlan>;

function indent(lines: string[]) {
  return lines.length ? '\n' + lines.join('\n').replace(/^/gm, '  ') + '\n' : '';
}
function tree(type: string, gui: string, name: string, properties: string[], children: string[] = []) {
  return element(type, gui, name, indent(properties), indent(children)).replace('><hashTree>', '>\n<hashTree>');
}

function group(users: number, iterations: number, onError: string, ramp = 0) {
  return [
    prop('ThreadGroup.on_sample_error', onError),
    '<elementProp name="ThreadGroup.main_controller" elementType="LoopController">' +
      indent([bool('LoopController.continue_forever', false), prop('LoopController.loops', iterations)]) +
      '</elementProp>',
    prop('ThreadGroup.num_threads', users),
    prop('ThreadGroup.ramp_time', ramp),
  ];
}

// Resolve the sibling file from the JMX directory. A relative filename would
// execute a different script if the caller launched JMeter from another cwd.
const pluginDir = '${__groovy(org.apache.jmeter.services.FileServer.getFileServer().getBaseDir())}/';
function preflight() {
  const script = `def port = System.getenv('MINIPERF_RUNTIME_PORT')
def token = System.getenv('MINIPERF_RUNTIME_TOKEN')
def base = org.apache.jmeter.services.FileServer.getFileServer().getBaseDir()
if ((port ==~ /[1-9][0-9]{0,4}/) && port.toInteger() <= 65535 &&
    (token ==~ /[A-Za-z0-9_-]{32,128}/) && new File(base, 'runtime.groovy').isFile()) {
    SampleResult.setIgnore()
} else {
    SampleResult.setSuccessful(false)
    SampleResult.setResponseMessage('Missing MiniPerf runtime configuration or plugin')
    SampleResult.setStopTestNow(true)
    // JMeter stops on another thread, so the main thread groups can start first. Clear its run flag here.
    ctx.getEngine().@running = false
}`;
  return tree('SetupThreadGroup', 'SetupThreadGroupGui', 'MiniPerf setup', group(1, 1, 'stoptestnow'), [
    tree('JSR223Sampler', 'TestBeanGUI', 'Check MiniPerf runtime', [
      prop('scriptLanguage', 'groovy'),
      prop('script', script),
      prop('cacheKey', 'true'),
    ]),
  ]);
}

function argumentsFor(body: string | undefined) {
  if (body === undefined)
    return ['<elementProp name="HTTPsampler.Arguments" elementType="Arguments"><collectionProp name="Arguments.arguments"/></elementProp>'];
  // Preserve CR/LF exactly through both JMX pretty printing and XML newline normalization.
  const value = prop('Argument.value', body).replace(/[\r\n\u2028\u2029]/g, c => '&#' + c.charCodeAt(0) + ';');
  const raw = '<elementProp name="" elementType="HTTPArgument">' +
    bool('HTTPArgument.always_encode', false) + value + prop('Argument.metadata', '=') + '</elementProp>';
  return [
    '<elementProp name="HTTPsampler.Arguments" elementType="Arguments"><collectionProp name="Arguments.arguments">' +
      raw + '</collectionProp></elementProp>',
    bool('HTTPSampler.postBodyRaw', true),
    prop('HTTPSampler.contentEncoding', 'UTF-8'),
  ];
}

// One preprocessor per bound sampler. The global user (or user iteration) owns
// one row across every worker. Values reach the path already percent-encoded.
function dataScript(plan: Plan, data: Record<string, string>) {
  const { index, count } = plan.shard ?? { index: 0, count: 1 };
  const refs = Object.values(data).map((ref, i) => [i, ...ref.split('.')]);
  return `import groovy.transform.Field
import com.fasterxml.jackson.databind.ObjectMapper
@Field static final Map cache = new java.util.concurrent.ConcurrentHashMap()
def base = org.apache.jmeter.services.FileServer.getFileServer().getBaseDir()
def datasets = cache.computeIfAbsent(base) { new ObjectMapper().readValue(new File(base, 'datasets.json'), Map) }
int user = ${index} + ctx.getThreadNum() * ${count}
${refs.map(([i, name, column]) => `def d${i} = datasets['${name}']
int r${i} = d${i}.perIteration ? user * ${plan.iterations} + vars.getIteration() - 1 : user
vars.put('mp_data_${i}', URLEncoder.encode(d${i}.rows[r${i} % d${i}.rows.size()]['${column}'], 'UTF-8').replace('+', '%20'))`).join('\n')}
`;
}

type Check = Plan['steps'][number]['assertions'][number];

/** The first list reads the authored response. Each later one reads a follow-up. */
function segments(checks: Check[]) {
  const result: [Check[], ...{ step: Check; checks: Check[] }[]] = [[]];
  let current = result[0];
  for (const check of checks) {
    current.push(check);
    if (check.allow) result.push({ step: check, checks: current = [] });
  }
  return result;
}

// Project headers never cross origins.
const followHeaders = `import org.apache.jmeter.protocol.http.control.Header
import org.apache.jmeter.protocol.http.control.HeaderManager
def step = new groovy.json.JsonSlurper().parseText(Parameters)
boolean same = vars.get('mp_next_same') == 'true'
def manager = new HeaderManager()
manager.setName('Reviewed headers')
step.headers.each { name, value ->
    if (same || step.body && name == 'content-type') manager.add(new Header(name, value))
}
sampler.removeProperty('HTTPSampler.header_manager')
sampler.setHeaderManager(manager)
`;
const responseLimit = `if ((SampleResult.getResponseData()?.length ?: 0) > 32768) {
    AssertionResult.setFailure(true)
    AssertionResult.setFailureMessage('Response exceeds 32 KiB')
}
`;

const whenScript = `def p = new groovy.json.JsonSlurper().parseText(Parameters)
// The correlation plugin keeps values percent-encoded under its own prefix.
String held = vars.get('mp_query_value_' + p.var)
String value = held == null ? null : java.net.URLDecoder.decode(held, 'UTF-8')
vars.put('mp_when_' + p.id, ((value == p.equals) != (p.negate == true)).toString())
SampleResult.setIgnore()
`;
const retryScript = `def p = new groovy.json.JsonSlurper().parseText(Parameters)
int attempt = (vars.get('mp_attempt_' + p.id) ?: '0').toInteger() + 1
vars.put('mp_attempt_' + p.id, attempt.toString())
int code = prev.getResponseCode().isInteger() ? prev.getResponseCode().toInteger() : 0
if (code != p.status && p.statuses.contains(code) && attempt < p.attempts) {
    vars.put('mp_retry_' + p.id, 'again')
    prev.setSuccessful(true)
    Thread.sleep(p.delayMs)
} else {
    vars.put('mp_retry_' + p.id, 'done')
    if (code == p.status) prev.setSuccessful(true)
    else {
        AssertionResult.setFailure(true)
        AssertionResult.setFailureMessage('Expected HTTP ' + p.status + ' but received ' + code)
    }
}
`;

function codeAssertion(name: string, pattern: string, type: number) {
  return tree('ResponseAssertion', 'AssertionGui', name, [
    // The historical misspelling is part of the JMX format.
    '<collectionProp name="Asserion.test_strings">' + prop('0', pattern) + '</collectionProp>',
    prop('Assertion.test_field', 'Assertion.response_code'),
    bool('Assertion.assume_success', true), // Explicit 4xx and 5xx expectations can pass.
    '<intProp name="Assertion.test_type">' + type + '</intProp>',
  ]);
}

function httpSampler(id: string, request: Record<'domain'|'port'|'protocol'|'path'|'method', string> & { body?: string },
  children: string[], controlled: boolean) {
  const timeout = controlled ? '${mp_timeout}' : 30000;
  return (controlled ? control('guard') + '\n' : '') + tree(
    'HTTPSamplerProxy',
    'HttpTestSampleGui',
    id,
    [
      ...argumentsFor(request.body),
      prop('HTTPSampler.domain', request.domain),
      prop('HTTPSampler.port', request.port),
      prop('HTTPSampler.protocol', request.protocol),
      prop('HTTPSampler.path', request.path),
      prop('HTTPSampler.method', request.method),
      bool('HTTPSampler.follow_redirects', false),
      bool('HTTPSampler.auto_redirects', false),
      bool('HTTPSampler.use_keepalive', true),
      prop('HTTPSampler.connect_timeout', timeout),
      prop('HTTPSampler.response_timeout', timeout),
    ],
    controlled ? [...children, control('verify')] : children,
  );
}

function sampler(step: Plan['steps'][number], origins: Map<string, string>, plan: Plan, cleanups: boolean, refresh = false) {
  const { id, method, url, status, assertions, query, extract } = step;
  let { headers, body } = validateNativePayload(step);
  if (step.upload) {
    const part = multipartUpload(step.upload);
    headers = { ...headers, 'content-type': part.contentType };
    body = part.body;
  }
  const fields = Object.entries(headers ?? {}).map(([name, value]) =>
    '<elementProp name="" elementType="Header">' + prop('Header.name', name) +
      prop('Header.value', value) + '</elementProp>');
  // Keep the merged headers local to this sampler, including for correlated requests.
  const managers = fields.length ? [tree('HeaderManager', 'HeaderPanel', 'Headers', [
    '<collectionProp name="HeaderManager.headers">' + indent(fields) + '</collectionProp>',
  ])] : [];
  if (
    typeof id !== 'string' ||
    (!/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/.test(id) && !(refresh && validNativeLabel(id))) ||
    !['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method) ||
    !Number.isInteger(status) ||
    status < 100 ||
    status > 599
  )
    throw Error('Invalid JMeter API request');
  // XML escaping alone does not prevent JMeter from evaluating functions.
  if (
    typeof url !== 'string' ||
    !/^https?:\/\/[^/]/i.test(url) ||
    /[\s\\#\x00-\x1f\x7f]/.test(url) ||
    url.includes('${') ||
    /^https?:\/\/[^/?]*@/i.test(url) ||
    !URL.canParse(url)
  )
    throw Error('Expected a literal JMeter HTTP(S) URL');
  const target = new URL(url);
  // WHATWG URL parsing percent-decodes the host before JMX serialization.
  if (target.href.includes('${')) throw Error('JMeter URL cannot contain expressions');
  let path = target.href.slice(target.origin.length);
  if (query !== undefined) {
    const used = new Set([...target.searchParams.keys()].map(name => name.toLowerCase()));
    const pairs = Object.entries(query).map(([name, variable]) => {
      if (!apiCorrelationKey(name) || used.has(name.toLowerCase()) || origins.get(variable) !== target.origin)
        throw Error('Invalid JMeter query binding');
      used.add(name.toLowerCase());
      // The assertion supplies an already percent-encoded value. Do not
      // reserialize literal query parameters through URLSearchParams.
      return name + '=${mp_query_value_' + variable + '}';
    });
    if (!pairs.length) throw Error('Empty JMeter query');
    path += (target.search ? '&' : path.endsWith('?') ? '' : '?') + pairs.join('&');
  }
  if (step.data !== undefined) {
    const pairs = Object.keys(step.data).map((name, i) => encodeURIComponent(name) + '=${mp_data_' + i + '}');
    path += (path.includes('?') ? (path.endsWith('?') ? '' : '&') : '?') + pairs.join('&');
    managers.push(tree('JSR223PreProcessor', 'TestBeanGUI', 'Select dataset row', [
      prop('scriptLanguage', 'groovy'),
      prop('script', dataScript(plan, step.data)),
      prop('cacheKey', ''),
    ]));
  }
  const correlation: string[] = [];
  if (extract !== undefined) {
    const entries = Object.entries(extract);
    if (!entries.length) throw Error('Empty JMeter extraction');
    for (const [name, keys] of entries) {
      const valid = Array.isArray(keys)
        ? keys.length >= 1 && keys.length <= 16 && Array.from(keys).every(apiCorrelationSegment)
        : !!responseSelector(keys,status);
      if (!apiCorrelationVariable(name) || origins.has(name) || !valid)
        throw Error('Invalid JMeter extraction');
      origins.set(name, target.origin);
    }
    correlation.push(tree('JSR223Assertion', 'TestBeanGUI', entries.some(([,v])=>!Array.isArray(v)) ? 'Extract response values' : 'Extract JSON values', [
      prop('scriptLanguage', 'groovy'),
      prop('parameters', JSON.stringify(Object.fromEntries(entries))),
      prop('filename', pluginDir + 'correlation.groovy'),
      prop('cacheKey', 'true'),
    ]));
  }
  // A retried step passes its retryable statuses until the last attempt. The state lives in vars, per user.
  const { retry } = step;
  const check = refresh ? codeAssertion('Refresh succeeded', '[1-3][0-9]{2}', 1) : retry
    ? tree('JSR223Assertion', 'TestBeanGUI', 'Expected HTTP ' + status + ' within ' + retry.attempts + ' attempts', [
        prop('scriptLanguage', 'groovy'),
        prop('parameters', JSON.stringify({ id, status, ...retry })),
        prop('script', retryScript),
        prop('cacheKey', ''),
      ])
    : codeAssertion('Expected HTTP ' + status, String(status), 8); // Exact equality.
  // Runtime steps run in order. act and type send the next request, which the later steps read.
  const [first, ...followUps] = segments(assertions);
  let current = target.origin;
  const live = (checks: Check[]) => checks.map((assertion) => {
    if (assertion.allow) current = assertion.allow.origins.length === 1 ? assertion.allow.origins[0] : '';
    if (assertion.save !== undefined) origins.set(assertion.save, current);
    return tree('JSR223Assertion', 'TestBeanGUI', assertion.id, [
      prop('scriptLanguage', 'groovy'),
      prop('parameters', assertion.id),
      prop('filename', pluginDir + 'runtime.groovy'),
      prop('cacheKey', 'true'),
    ]);
  });
  const main = httpSampler(id, {
    domain: target.hostname, port: target.port, protocol: target.protocol.slice(0, -1), path, method, body,
  }, [...managers, check, ...correlation, ...live(first),
    // Listeners run after assertions, so this sees the final verdict of the sample.
    ...(cleanups ? [script('JSR223Listener', 'Remember a failure of ' + id, "if (!prev.isSuccessful()) vars.put('mp_failed', 'true')")] : [])], !!plan.control);
  const samplers = [main, ...followUps.map(({ step: follow, checks }) => httpSampler(follow.id, {
    // A complete URL in the path replaces the empty server fields.
    domain: '', port: '', protocol: '', path: '${mp_next_url}', method: '${mp_next_method}', body: follow.body,
  }, [
    tree('JSR223PreProcessor', 'TestBeanGUI', 'Set reviewed headers', [
      prop('scriptLanguage', 'groovy'),
      prop('parameters', JSON.stringify({ headers: follow.headers ?? {}, body: follow.body !== undefined })),
      prop('script', followHeaders),
      prop('cacheKey', ''),
    ]),
    codeAssertion('HTTP below 400', '[1-3][0-9]{2}', 1), // Regular expression match.
    tree('JSR223Assertion', 'TestBeanGUI', 'Response within 32 KiB', [
      prop('scriptLanguage', 'groovy'),
      prop('script', responseLimit),
      prop('cacheKey', ''),
    ]),
    ...live(checks),
  ], !!plan.control))];
  // A pause action runs after the last sampler and records no sample. A failed
  // request starts the next iteration, so it skips the pause as other engines do.
  if (step.thinkTimeMs) {
    const pause = plan.control ? control('pause', { ms: step.thinkTimeMs }) : tree('TestAction', 'TestActionGui', 'Think time after ' + id, [
      '<intProp name="ActionProcessor.action">1</intProp>',
      '<intProp name="ActionProcessor.target">0</intProp>',
      prop('ActionProcessor.duration', step.thinkTimeMs),
    ]);
    samplers.push(cleanups && !step.cleanup ? unlessFailed('Pause unless failed after ' + id, pause) : pause);
  }
  let result = samplers.join('\n');
  if (step.authorize) {
    if (step.query || step.data || step.body !== undefined || retry || step.when || step.upload || cleanups)
      throw Error('JMeter request authorization requires a single literal request');
    // Consume a positive grant in the same user. A missing or broken plugin cannot enable the sampler.
    return control('authorize', { request: { stepId: id, method, url, status, followRedirects: false } }) + '\n' +
      tree('IfController', 'IfControllerPanel', 'Authorized ' + id, [
        prop('IfController.condition', "${__groovy(vars.remove('mp_authorized') == '" + id + "')}"),
        bool('IfController.evaluateAll', false),
        bool('IfController.useExpression', true),
      ], [result]);
  }
  if (retry) result = [
    tree('JSR223Sampler', 'TestBeanGUI', 'Start retries of ' + id, [
      prop('scriptLanguage', 'groovy'),
      prop('script', "vars.put('mp_retry_' + Parameters, 'again'); vars.put('mp_attempt_' + Parameters, '0'); SampleResult.setIgnore()"),
      prop('parameters', id),
      prop('cacheKey', 'true'),
    ]),
    tree('WhileController', 'WhileControllerGui', 'Attempts of ' + id, [
      prop('WhileController.condition', "${__groovy(vars.get('mp_retry_" + id + "') == 'again')}"),
    ], [result]),
  ].join('\n');
  if (step.when) result = [
    tree('JSR223Sampler', 'TestBeanGUI', 'Evaluate condition of ' + id, [
      prop('scriptLanguage', 'groovy'),
      prop('script', whenScript),
      prop('parameters', JSON.stringify({ id, ...step.when })),
      prop('cacheKey', ''),
    ]),
    tree('IfController', 'IfControllerPanel', 'If ' + step.when.var + (step.when.negate ? ' differs' : ' equals') + ' for ' + id, [
      prop('IfController.condition', "${__groovy(vars.get('mp_when_" + id + "') == 'true')}"),
      bool('IfController.evaluateAll', false),
      bool('IfController.useExpression', true),
    ], [result]),
  ].join('\n');
  if (step.cleanup && query) {
    const required = Object.values(query).map(variable => "vars.get('mp_query_value_" + variable + "') != null").join(' && ');
    result = tree('IfController', 'IfControllerPanel', 'Bindings available for ' + id, [
      prop('IfController.condition', '${__groovy(' + required + ')}'),
      bool('IfController.evaluateAll', false), bool('IfController.useExpression', true),
    ], [result]);
  }
  // With cleanup steps the thread group continues on errors, and every other step checks the flag itself.
  if (cleanups && !step.cleanup) result = unlessFailed('Unless an earlier step failed: ' + id, result);
  return result;
}

function script(type: string, name: string, source: string) {
  return tree(type, 'TestBeanGUI', name, [prop('scriptLanguage', 'groovy'), prop('script', source), prop('cacheKey', '')]);
}

function unlessFailed(name: string, child: string) {
  return tree('IfController', 'IfControllerPanel', name, [
    prop('IfController.condition', "${__groovy(vars.get('mp_failed') != 'true')}"),
    bool('IfController.evaluateAll', false),
    bool('IfController.useExpression', true),
  ], [child]);
}

function control(op: string, params: Record<string, unknown> = {}) {
  const command = JSON.stringify({ op, ...params });
  if (command.includes('${')) throw Error('Invalid JMeter control parameters');
  return tree(op === 'verify' ? 'JSR223Assertion' : 'JSR223Sampler', 'TestBeanGUI', 'MiniPerf ' + op, [
    prop('scriptLanguage', 'groovy'),
    prop('parameters', command),
    prop('filename', pluginDir + 'runtime.groovy'),
    prop('cacheKey', 'true'),
  ]);
}

function controlSamplers(plan: Plan) {
  const requests = new Map(plan.steps.map(step => [step.id, step]));
  const { index: offset, count: stride } = plan.shard ?? { index: 0, count: 1 };
  let next = 0;
  function scoped(items: NativeControlItem[], outer: Map<string, string>) {
    const bindings = new Map(outer);
    const samplers = emit(items, bindings);
    const locals = [...bindings.keys()].filter(name => !outer.has(name));
    if (locals.length) {
      samplers.push(tree('JSR223Sampler', 'TestBeanGUI', 'End local bindings', [
        prop('scriptLanguage', 'groovy'),
        prop('parameters', JSON.stringify(locals)),
        prop('script', `def names = vars.getObject('mp_query_names')
new groovy.json.JsonSlurper().parseText(Parameters).each { name ->
    String key = 'mp_query_value_' + name
    vars.remove(key)
    names?.remove(key)
}
SampleResult.setIgnore()`),
        prop('cacheKey', 'true'),
      ]));
    }
    return samplers;
  }
  function emit(items: NativeControlItem[], origins: Map<string, string>): string[] {
    return items.flatMap(node => {
      if (node.kind === 'request') {
        const request = requests.get(node.stepId);
        if (!request) throw Error('Invalid JMeter control request');
        requests.delete(node.stepId);
        return [sampler(request, origins, plan, false)];
      }
      const index = next++;
      const slots = Object.keys(node.children);
      const condition = (slot: string) => {
        if (!/^(then|else|again|cases\.[a-zA-Z_][a-zA-Z0-9_-]{0,62})$/.test(slot))
          throw Error('Invalid JMeter control arm');
        return "${__groovy(vars.get('mp_control_" + index + "') == '" + slot + "')}";
      };
      const arm = (slot: string, steps: NativeControlItem[]) =>
        tree('IfController', 'IfControllerPanel', slot, [
          prop('IfController.condition', condition(slot)),
          bool('IfController.evaluateAll', false),
          bool('IfController.useExpression', true),
        ], scoped(steps, origins));
      const arms = () => Object.entries(node.children).map(([slot, steps]) => arm(slot, steps));
      if (node.kind === 'ifValue')
        return [control('ifValue', { index, variable: node.variable, equals: node.equals }), ...arms()];

      const { id, path, kind, labels, destination, maxAttempts, timeoutMs, intervalMs, refresh } = node;
      const start = control('start', { index, id, path, kind, labels, destination, maxAttempts, timeoutMs,
        intervalMs, offset, stride, slots });
      const end = control('terminal', { index });
      if (!maxAttempts) return [start, ...arms(), end];

      if (!refresh || !['HEAD', 'GET'].includes(refresh.method)) throw Error('Invalid JMeter control refresh');
      const body = node.children.steps ?? node.children.do ?? [];
      return [start, tree('WhileController', 'WhileControllerGui', kind, [
        prop('WhileController.condition', condition('again')),
      ], [
        control('attempt', { index }),
        ...(kind === 'until' ? scoped(body, origins) : []),
        sampler({ id, ...refresh, status: 200, assertions: [] }, origins, plan, false, true),
        control('check', { index }),
        ...(kind === 'while' ? [arm('again', body)] : []),
      ]), end];
    });
  }
  const result = emit(plan.control!, new Map());
  if (requests.size) throw Error('Unused JMeter control request');
  return result;
}

/** A self-contained, fixed-budget JMX. The bridge owns instructions and credentials. */
export function jmeterApiExport(plan: Plan, timeoutMs: number): Record<string, string> {
  const { scenario, users, iterations, steps } = plan;
  if (
    typeof scenario !== 'string' ||
    !scenario.trim() ||
    scenario.length > 128 ||
    scenario.includes('${') ||
    /[\x00-\x1f\x7f\ufffe\uffff\ud800-\udfff]/u.test(scenario)
  )
    throw Error('Invalid JMeter API scenario');
  if (
    !Number.isSafeInteger(users) ||
    users < 1 ||
    users > 10000 ||
    !Number.isSafeInteger(iterations) ||
    iterations < 1 ||
    iterations > 2147483647 ||
    (!steps.length && !plan.control?.length) ||
    !Number.isSafeInteger(users * iterations * steps.length)
  )
    throw Error('Invalid JMeter API execution budget');
  // JMeter's thread group ramps in whole seconds. Never round a reviewed schedule.
  const ramp = (plan.rampUpMs ?? 0) / 1000;
  if (!Number.isInteger(ramp)) throw Error('JMeter rampUp requires whole seconds');
  const checks = steps.flatMap((step) => step.assertions);
  const actions = Object.fromEntries(checks.flatMap(({ id, action, save }) => action ? [[id, { action, save }]] : []));
  const authorize = steps.some(step => step.authorize);
  const plugin = checks.length || plan.control || authorize
    ? jmeterRuntimePlugin(checks.map(check => check.id), timeoutMs, actions, !!plan.control, authorize)
    : undefined;
  const origins = new Map<string, string>();
  const cleanups = steps.some((step) => step.cleanup);
  const samplers = plan.control ? controlSamplers(plan) : steps.map(step => sampler(step, origins, plan, cleanups));
  if (cleanups || steps.some((step) => step.extract)) {
    // A thread keeps its variables between loops. Start each iteration without the last one's bindings,
    // so a skipped producer never feeds a stale value and dependent cleanup finds nothing to send.
    samplers.unshift(script('JSR223Sampler', 'Reset iteration state', `def keys = vars.entrySet().collect { it.key }.findAll { it.startsWith('mp_query_value_') }
keys.each { vars.remove(it) }
vars.put('mp_failed', 'false')
SampleResult.setIgnore()`));
  }
  if (plan.control && !plan.isolateCookies)
    samplers.unshift(tree('CookieManager', 'CookiePanel', 'Cookies', [
      bool('CookieManager.clearEachIteration', false), '<collectionProp name="CookieManager.cookies"/>',
    ]));
  const onError = plan.control || authorize ? 'stopthread' : cleanups ? 'continue' : 'startnextloop';
  const test = tree(
    'TestPlan',
    'TestPlanGui',
    'MiniPerf API',
    [
      bool('TestPlan.functional_mode', false),
      bool('TestPlan.serialize_threadgroups', false),
      '<elementProp name="TestPlan.user_defined_variables" elementType="Arguments"><collectionProp name="Arguments.arguments"/></elementProp>',
    ],
    [
      ...(plan.control ? [tree('SetupThreadGroup', 'SetupThreadGroupGui', 'MiniPerf setup', group(1, 1, 'stoptestnow'), [control('handshake')])] : plugin ? [preflight()] : []),
      tree('ThreadGroup', 'ThreadGroupGui', scenario, group(users, iterations, onError, ramp), samplers),
    ],
  );
  const xml =
    '<?xml version="1.0" encoding="UTF-8"?>\n<jmeterTestPlan version="1.2" properties="5.0" jmeter="5.6.3">\n' +
    '<hashTree>' +
    indent([test]) +
    '</hashTree>\n</jmeterTestPlan>\n';
  return {
    'main.jmx': xml,
    ...(plugin ? { 'runtime.groovy': plugin } : {}),
    ...(steps.some((step) => step.extract) ? { 'correlation.groovy': jmeterCorrelationPlugin() } : {}),
    ...(plan.datasets ? { 'datasets.json': JSON.stringify(plan.datasets) } : {}),
  };
}
