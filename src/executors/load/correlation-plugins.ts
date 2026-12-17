/**
 * MiniPerf's additions to the vendored JMeter and Gatling correlation plugins. The vendored files stay
 * byte-identical to the pinned plugins repository, so every addition is applied here, at emit time.
 */
import {gatlingCorrelationPlugin as vendoredGatling} from './gatling-correlation-plugin.js';
import {jmeterCorrelationPlugin as vendoredJmeter} from './jmeter-correlation-plugin.js';

/** Replace exactly one occurrence; a plugin update that moves an anchor must fail, never emit half a plugin. */
function replace(source: string, anchor: string, value: string): string {
  const parts = source.split(anchor);
  if (parts.length !== 2) throw new Error(`Correlation plugin anchor found ${parts.length - 1} times: ${anchor}`);
  return parts.join(value);
}

export function jmeterCorrelationPlugin(): string {
  let source = vendoredJmeter();
  source = replace(source, "String failure = 'MiniPerf JSON correlation failed'\n", `// An intermediate retry attempt has nothing to extract yet.
if (vars.get('mp_retry_' + SampleResult.getSampleLabel()) == 'again') return
String failure = 'MiniPerf JSON correlation failed'
`);
  // A step that runs after a failure (cleanup) must not restart the thread loop again.
  source = replace(source, `        SampleResult.setStartNextThreadLoop(true)
        return
`, `        if (vars.get('mp_failed') == null) SampleResult.setStartNextThreadLoop(true)
        return
`);
  return replace(source, `    AssertionResult.setFailureMessage(failure)
    SampleResult.setStartNextThreadLoop(true)
`, `    AssertionResult.setFailureMessage(failure)
    if (vars.get('mp_failed') == null) SampleResult.setStartNextThreadLoop(true)
`);
}

export function gatlingCorrelationPlugin(): string {
  let source = vendoredGatling();
  const bind = '  public static HttpRequestActionBuilder bind(HttpRequestActionBuilder request, String bindings';
  source = replace(source, `${bind}) {\n`, `  // A conditional step compares one extracted value of this user iteration.
  public static boolean is(Session session, String name, String expected) {
    MiniPerfCorrelation state = session.get(KEY);
    return state != null && expected.equals(state.values.get(name));
  }

${bind}) {
    return bind(request,bindings,0);
  }

  // A retried step extracts only from the response with its expected status.
${bind}, int only) {
`);
  return replace(source, 'request.checkIf((response,s) -> !capture(response,s,paths))',
    'request.checkIf((response,s) -> (only == 0 || response.status().code() == only) && !capture(response,s,paths))');
}
