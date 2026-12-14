import { responseSelector, apiCorrelationKey, apiCorrelationSegment, apiCorrelationVariable, type apiNativePlan } from '../../journey/api-native-plan.js';
import { validateNativePayload } from '../../journey/api-native-payload.js';
import { bool, element, prop } from './jmeter-elements.js';
import { jmeterCorrelationPlugin } from './jmeter-correlation-plugin.js';
import { jmeterRuntimePlugin } from './jmeter-runtime-plugin.js';

type Plan = ReturnType<typeof apiNativePlan>;

function indent(lines: string[]) {
  return lines.length ? '\n' + lines.join('\n').replace(/^/gm, '  ') + '\n' : '';
}
function tree(type: string, gui: string, name: string, properties: string[], children: string[] = []) {
  return element(type, gui, name, indent(properties), indent(children)).replace('><hashTree>', '>\n<hashTree>');
}

function group(users: number, iterations: number, onError: string) {
  return [
    prop('ThreadGroup.on_sample_error', onError),
    '<elementProp name="ThreadGroup.main_controller" elementType="LoopController">' +
      indent([bool('LoopController.continue_forever', false), prop('LoopController.loops', iterations)]) +
      '</elementProp>',
    prop('ThreadGroup.num_threads', users),
    prop('ThreadGroup.ramp_time', 0),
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

function sampler(step: Plan['steps'][number], origins: Map<string, string>) {
  const { id, method, url, status, assertions, query, extract } = step;
  const { headers, body } = validateNativePayload(step);
  const fields = Object.entries(headers ?? {}).map(([name, value]) =>
    '<elementProp name="" elementType="Header">' + prop('Header.name', name) +
      prop('Header.value', value) + '</elementProp>');
  // Keep the merged headers local to this sampler, including for correlated requests.
  const managers = fields.length ? [tree('HeaderManager', 'HeaderPanel', 'Headers', [
    '<collectionProp name="HeaderManager.headers">' + indent(fields) + '</collectionProp>',
  ])] : [];
  if (
    typeof id !== 'string' ||
    !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/.test(id) ||
    !['GET', 'POST', 'PUT', 'DELETE'].includes(method) ||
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
  const check = tree('ResponseAssertion', 'AssertionGui', 'Expected HTTP ' + status, [
    // The historical misspelling is part of the JMX format.
    '<collectionProp name="Asserion.test_strings">' + prop('0', status) + '</collectionProp>',
    prop('Assertion.test_field', 'Assertion.response_code'),
    bool('Assertion.assume_success', true), // Explicit 4xx and 5xx expectations can pass.
    '<intProp name="Assertion.test_type">8</intProp>', // Exact equality.
  ]);
  const live = assertions.map((assertion) =>
    tree('JSR223Assertion', 'TestBeanGUI', assertion.id, [
      prop('scriptLanguage', 'groovy'),
      prop('parameters', assertion.id),
      prop('filename', pluginDir + 'runtime.groovy'),
      prop('cacheKey', 'true'),
    ]),
  );
  return tree(
    'HTTPSamplerProxy',
    'HttpTestSampleGui',
    id,
    [
      ...argumentsFor(body),
      prop('HTTPSampler.domain', target.hostname),
      prop('HTTPSampler.port', target.port),
      prop('HTTPSampler.protocol', target.protocol.slice(0, -1)),
      prop('HTTPSampler.path', path),
      prop('HTTPSampler.method', method),
      bool('HTTPSampler.follow_redirects', false),
      bool('HTTPSampler.auto_redirects', false),
      bool('HTTPSampler.use_keepalive', true),
      prop('HTTPSampler.connect_timeout', 30000),
      prop('HTTPSampler.response_timeout', 30000),
    ],
    [...managers, check, ...correlation, ...live],
  );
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
    !steps.length ||
    !Number.isSafeInteger(users * iterations * steps.length)
  )
    throw Error('Invalid JMeter API execution budget');
  const ids = steps.flatMap((step) => step.assertions.map((check) => check.id));
  const plugin = ids.length ? jmeterRuntimePlugin(ids, timeoutMs) : undefined;
  const origins = new Map<string, string>();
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
      ...(plugin ? [preflight()] : []),
      tree('ThreadGroup', 'ThreadGroupGui', scenario, group(users, iterations, 'startnextloop'), steps.map(step => sampler(step, origins))),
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
    ...(origins.size ? { 'correlation.groovy': jmeterCorrelationPlugin() } : {}),
  };
}
