import {wholeRate} from '../whole-rate.js';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { validateHeaderName, validateHeaderValue } from 'node:http';
import { durationMs, isObject, mapping } from '../../plan.js';
import { sessionKey, type GatlingFeeder } from './gatling-feeders.js';
import { needsBodyFile, readGatlingBody, type GatlingBodyFiles } from './gatling-body.js';
import { parseHttpRequest } from '../load/http-requests.js';
import { platformResults } from '../../result-profile.js';

type Obj = Record<string, unknown>;
// Gatling includes a check's name in its native KO message. Only generated checks carry this marker.
const generatedAssertion = 'miniperf authored assertion';
export function generatedFailure(message: string) {
  if (message.startsWith(generatedAssertion + ' ')) {
    const status = /\(http-code\), (?:but actually )?found ([1-5]\d{2})$/.exec(message)?.[1];
    return {outcome:'failed_assertion' as const, ...(status && {responseCode:status}), error:{code:status ?? '',message:message.replace(/^miniperf authored assertion \d+ \(body\): /,'')}};
  }
  // The implicit HTTP status check. 3.9.5 and 3.13.5 name it "in([200, 209], 304)";
  // older text logs list the same codes in hash order. Any other list was authored.
  const implicit = /^status\.find\.in\((\[200, 209\], 304|[\d,]+)\), (?:but actually )?found ([1-5]\d{2})$/.exec(message);
  if (implicit && (implicit[1].startsWith('[') || implicit[1].split(',').sort().join() === defaultStatuses)) {
    const status = implicit[2];
    return {outcome:'failed_error_code' as const, responseCode:status, error:{code:status,message}};
  }
}
const defaultStatuses = '200,201,202,203,204,205,206,207,208,209,304';

// Every KO has a verdict, or external reports cannot be exported. Authored check
// failures carry their check path, e.g. "bodyString.find.is(ok)". Anything else
// is a transport or protocol error.
export function koFailure(message: string) {
  // A group summary joins its child messages with ";".
  const assertion = message.split(';').some(part => (generatedFailure(part)?.outcome ??
    (/\.(?:find(?:All|Random)?(?:\(\d+\))?|count)\.\w+/.test(part) ? 'failed_assertion' : undefined)) === 'failed_assertion');
  return generatedFailure(message) ?? {
    outcome: assertion ? 'failed_assertion' as const : 'failed_error_code' as const,
    error:{code:'',message},
  };
}

// Keep evidence and aggregate errors on the same privacy-safe signature.
export function portableFailure(message:string) {
  const failure = generatedFailure(message);
  const code = failure?.responseCode;
  return {outcome:failure?.outcome ?? 'failed_error_code', ...(code && {responseCode:code}),
    error:{code:code ?? '',message:failure?.outcome === 'failed_assertion'
      ? 'Gatling request assertion failed' : 'Gatling HTTP request failed'}};
}

// Pin the same Java toolchain components as Gatling's 3.13.5 standalone Maven bundle.
export const gatlingPom = `<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion><groupId>local.miniperf</groupId><artifactId>simulation</artifactId><version>1</version>
  <properties><maven.compiler.release>11</maven.compiler.release><project.build.sourceEncoding>UTF-8</project.build.sourceEncoding></properties>
  <dependencies><dependency><groupId>io.gatling.highcharts</groupId><artifactId>gatling-charts-highcharts</artifactId><version>3.13.5</version><scope>test</scope></dependency></dependencies>
  <build><plugins>
    <plugin><artifactId>maven-compiler-plugin</artifactId><version>3.14.0</version></plugin>
    <plugin><artifactId>maven-resources-plugin</artifactId><version>3.3.1</version></plugin>
    <plugin><groupId>io.gatling</groupId><artifactId>gatling-maven-plugin</artifactId><version>4.16.1</version></plugin>
  </plugins></build>
</project>\n`;

function onlyKeys(object: Obj, accepted: string[], context: string) {
  const unknown = Object.keys(object).filter(key => !accepted.includes(key));
  if (unknown.length) throw new Error(`Unsupported Gatling ${context}: ${unknown.join(', ')}`);
}

function requireStatic(value: string) {
  if (/[$#]\{/.test(value)) throw new Error('Unsupported Gatling dynamic expression in generated scenario');
}

// javac expands Unicode escapes before it tokenizes a source file. Encoding every authored
// string as data also keeps quotes, line breaks and literal backslash-u sequences intact.
function encoded(value: string) {
  const chunks = Buffer.from(value, 'utf8').toString('base64').match(/.{1,16000}/g) ?? [''];
  return `text(${chunks.map(chunk => '"' + chunk + '"').join(', ')})`;
}

function literal(value: string) {
  requireStatic(value);
  return encoded(value);
}

function expression(value: string, keys?: Set<string>, used?: Set<string>) {
  // Gatling 3.13 uses #{column}; convert the reference generator's legacy spelling.
  const text = value.replace(/[$#]\{([^}]*)\}|[$#]\{/g,(match, key: string | undefined) => {
    if (!key || !sessionKey.test(key)) throw new Error(`Unsupported Gatling expression: ${match}`);
    if (keys && !keys.has(key)) throw new Error(`Unknown Gatling session variable: ${key}`);
    used?.add(key);
    return '#{' + key + '}';
  });
  return encoded(text);
}

function integer(value: unknown, field: string, minimum: number) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < minimum || value > 2147483647)
    throw new Error(`Invalid Gatling ${field}`);
  return value;
}

function duration(value: unknown, field: string) {
  const ms = durationMs(value);
  if (!Number.isSafeInteger(ms)) throw new Error(`Gatling ${field} requires whole milliseconds`);
  return ms;
}

function thinkTime(value: unknown) {
  // The reference Gatling builder takes the first duration of a shared timer
  // expression and emits a whole-second pause for it.
  const timer = typeof value === 'string' && /^(?:uniform|gaussian|poisson)\(([\w.]+)[,\s]+[\w.]+\)$/i.exec(value);
  const fixed = timer ? Math.floor(durationMs(timer[1].toLowerCase()) / 1000) : value;
  return duration(fixed,'think-time');
}

function flag(value: unknown, field: string) {
  if (typeof value !== 'boolean') throw new Error(`Gatling ${field} must be a boolean`);
  return value;
}

function checks(specs: unknown, keys: Set<string>, used: Set<string>) {
  if (!Array.isArray(specs)) throw new Error('Gatling assert requires a list');
  const result: string[] = [];
  for (const spec of specs) {
    const rule: Obj = isObject(spec) ? spec : {contains:spec};
    onlyKeys(rule, ['contains','subject','not','regexp'], 'assertion option');
    const subject = rule.subject ?? 'body';
    if (subject === 'headers') throw new Error('Unsupported Gatling header assertion');
    const negated = flag(rule.not ?? false, 'assert.not');
    const regexp = flag(rule.regexp ?? false, 'assert.regexp');
    const values = Array.isArray(rule.contains) ? rule.contains : [rule.contains];
    if (!values.length) throw new Error('Gatling assert.contains must have a value');
    for (const value of values) {
      let check: string;
      if (subject === 'http-code') {
        if (!['string','number'].includes(typeof value) || !/^[1-5]\d\d$/.test(String(value)))
          throw new Error('Gatling http-code assertion requires a literal HTTP status');
        check = `status().${negated ? 'not' : 'is'}(${Number(value)})`;
      } else if (subject === 'body' && (typeof value === 'string' || typeof value === 'number' && Number.isFinite(value))) {
        check = `${regexp ? 'regex' : 'substring'}(${expression(String(value),keys,used)}).${negated ? 'notExists' : 'exists'}()`;
      } else throw new Error('Unsupported Gatling assertion subject or value');
      // On the platform the failure message names the text that was expected.
      const name = subject === 'body' && platformResults()
        ? encoded(`${generatedAssertion} ${result.length + 1} (body): ${regexp ? 'regex' : 'substring'}(${value}).find.${negated ? 'notExists' : 'exists'}`)
        : `"${generatedAssertion} ${result.length + 1} (${subject})"`;
      result.push(`${check}.name(${name})`);
    }
  }
  return result.length ? `.check(${result.join(', ')})` : '';
}

const extractors = [
  ['extract-regexp', 'regexp', 'regex'],
  ['extract-jsonpath', 'jsonpath', 'jmesPath'],
  ['extract-xpath', 'xpath', 'xpath'],
  ['extract-css-jquery', 'expression', 'css'],
] as const;

function responseExtractors(fields: Obj, keys: Set<string>) {
  let checks = '';
  for (const [option, selectorField, method] of extractors) {
    if (!(option in fields)) continue;
    const entries = mapping(fields[option], option);
    delete fields[option];
    for (const [name, spec] of Object.entries(entries)) {
      if (!sessionKey.test(name)) throw new Error(`Invalid Gatling extractor variable: ${name}`);
      const config = isObject(spec) ? spec : {[selectorField]:spec};
      onlyKeys(config, [selectorField,'default', ...(method === 'regex' ? ['match-no','template'] : [])], option);
      const selector = config[selectorField];
      if (typeof selector !== 'string' || !selector) throw new Error(`Invalid Gatling ${option} selector`);
      // The pinned generator emits jmesPath(), despite its YAML field name.
      if (method === 'jmesPath' && /^\s*\$(?:\.|\[)/.test(selector))
        throw new Error('Unsupported Gatling extract-jsonpath expression: expected a JMESPath selector');
      let check = `${method}(${literal(selector)})${method === 'jmesPath' ? '.ofString()' : ''}`;
      const fallback = config.default;
      if (fallback !== undefined && fallback !== null && typeof fallback !== 'string')
        throw new Error(`Gatling ${option} default must be a string`);
      if (fallback) check += `.withDefault(${literal(fallback)})`;
      checks += `.check(${check}.saveAs(${literal(name)}).name("${generatedAssertion} (${option})"))`;
      keys.add(name);
    }
  }
  return checks;
}

const scenarioOptions = ['requests','default-address','headers','think-time','follow-redirects','store-cache','store-cookie','use-dns-cache-mgr','variables','timeout','data-sources','retrieve-resources','retrieve-resources-regex','concurrent-pool-size'];

function* includedRequests(scenario: Obj, catalog: Obj, parentAddress: unknown, stack: string[]):
    Generator<{request:Obj, base:unknown, owner:Obj}> {
  onlyKeys(scenario, scenarioOptions, 'scenario option');
  const requests = scenario.requests ?? [];
  if (!Array.isArray(requests) || (!stack.length && !requests.length)) throw new Error('Gatling requires a nonempty requests list');
  const address = scenario['default-address'];
  const base = address === '' || address == null ? parentAddress : address;
  for (const item of requests) {
    const request = typeof item === 'string' ? {url:item} : mapping(item, 'Gatling request');
    if ('include-scenario' in request) {
      onlyKeys(request,['include-scenario'],'include-scenario block');
      const name = request['include-scenario'];
      if (typeof name !== 'string' || !Object.hasOwn(catalog, name)) throw new Error(`Unknown Gatling include-scenario: ${String(name)}`);
      if (stack.includes(name)) throw new Error(`Recursive Gatling include-scenario: ${[...stack,name].join(' -> ')}`);
      // In the reference, deeper includes with no address fall back to the first
      // included scenario's effective address, even beyond the second level.
      yield* includedRequests(mapping(catalog[name], name), catalog, stack.length < 2 ? base : parentAddress, [...stack,name]);
    } else {
      yield {request, base, owner:scenario};
    }
  }
}

async function requestChain(scenario: Obj, feeders: readonly GatlingFeeder[], catalog: Obj, inputs: GatlingBodyFiles) {
  // Without a JMeter cookie manager (store-cookie: false) no cookie may reach the next request.
  const cookies = flag(scenario['store-cookie'] ?? true, 'store-cookie');
  // Both values resolve through the JVM's own DNS cache, so only the type is checked.
  flag(scenario['use-dns-cache-mgr'] ?? false, 'use-dns-cache-mgr');
  const feederKeys = new Set(feeders.flatMap(feeder=>feeder.columns));
  const keys = new Set([...feederKeys, ...Object.keys(mapping(scenario.variables,'scenario variables'))]);
  const timeout = duration(scenario.timeout, 'timeout');
  if (scenario.timeout !== undefined && timeout === 0) throw new Error('Gatling timeout must be positive');
  const actions: string[] = [];
  for (const {request, base:address, owner} of includedRequests(scenario,catalog,undefined,[])) {
    const index = actions.length;
    let base = address;
    if (typeof base === 'string') {
      requireStatic(base);
      if (!/^[a-z][\w+.-]*:\/\//i.test(base)) base = 'http://' + base;
    }
    const parse = parseHttpRequest({'default-address':base, headers:scenario.headers});
    const redirects = flag(owner['follow-redirects'] ?? true, 'follow-redirects');
    const pause = thinkTime(owner['think-time']);
    if ('set-variables' in request) {
      onlyKeys(request,['set-variables'],'set-variables block');
      let session = 'session';
      for (const [key,value] of Object.entries(mapping(request['set-variables'],'set-variables'))) {
        if (!sessionKey.test(key) || typeof value !== 'string') throw new Error('Gatling set-variables requires simple keys and string values');
        session += `.set(${literal(key)}, ${literal(value)})`;
        keys.add(key);
        feederKeys.delete(key);
      }
      actions.push(`exec(session -> ${session})`);
      continue;
    }
    const used = new Set<string>();
    const {assert:assertions, 'think-time':requestPause, 'follow-redirects':followRedirects, body, 'body-file':bodyFile, ...fields} = request;
    // The reference appends relative request paths to the configured default-address path.
    if (typeof fields.url === 'string' && typeof base === 'string' && !/^[a-z][\w+.-]*:/i.test(fields.url)) {
      fields.label ??= fields.url;
      fields.url = base.replace(/\/$/, '') + '/' + fields.url.replace(/^\//, '');
    }
    // URL normalization would percent-encode the braces or treat a native #{...}
    // as a fragment. Validate the structure using a placeholder and give Gatling the authored URL.
    const dynamicUrl = typeof fields.url === 'string' && /[$#]\{/.test(fields.url) ? fields.url : undefined;
    if (dynamicUrl) {
      const authority = /^[a-z][\w+.-]*:\/\/([^/?]*)/i.exec(dynamicUrl)?.[1];
      if (authority) requireStatic(authority);
      fields.label ??= dynamicUrl;
      fields.url = dynamicUrl.replace(/[$#]\{[^}]*\}/g,'parameter');
    }
    const captures = new Set<string>();
    const extract = responseExtractors(fields,captures);
    const normalized = parse(fields, index);
    if (!normalized.label) throw new Error('Gatling request label must be nonempty');
    let action = `http(${expression(normalized.label,keys,used)}).httpRequest(${literal(normalized.method)}, ${expression(dynamicUrl ?? normalized.url,keys,used)})`;
    let jsonBody = false;
    for (const [name,value] of Object.entries(normalized.headers)) {
      validateHeaderName(name); validateHeaderValue(name,value);
      action += `.header(${literal(name)}, ${expression(value,keys,used)})`;
      if (name.toLowerCase() === 'content-type') jsonBody = value.split(';')[0].trim().toLowerCase() === 'application/json';
    }
    // HierarchicHTTPRequest leaves body-file unread on the pinned Gatling path.
    if (inputs.enabled && needsBodyFile(body,bodyFile)) {
      // Only rewrite recognized references. A text file can contain unrelated
      // shell or template syntax that the original leaves as authored.
      const content = (await readGatlingBody(bodyFile,inputs)).replace(/[$#]\{([A-Za-z_]\w*)\}/g,(match,key:string) => {
        if (!keys.has(key)) return match;
        used.add(key);
        return '#{' + key + '}';
      });
      const resource = `miniperf-body-${index}.txt`;
      await writeFile(join(inputs.resources,resource),content,{mode:0o600,signal:inputs.signal});
      action += `.body(ElFileBody(${literal(resource)}))`;
    } else if (body !== undefined && body !== null) {
      if (!jsonBody && isObject(body) && Object.values(body).every(value => ['string','number','boolean'].includes(typeof value))) {
        for (const [key,value] of Object.entries(body)) action += `.formParam(${literal(key)}, ${expression(String(value),keys,used)})`;
      } else {
        const content = typeof body === 'string' ? body : JSON.stringify(body);
        action += `.body(StringBody(${expression(content,keys,used)}))`;
      }
    }
    for (const name of captures) keys.add(name);
    const assertionKeys = new Set<string>();
    action += extract + checks(assertions ?? [],keys,assertionKeys);
    for (const name of assertionKeys) if (!captures.has(name)) used.add(name);
    if (!flag(followRedirects ?? redirects, 'follow-redirects')) action += '.disableFollowRedirect()';
    if (timeout) action += `.requestTimeout(Duration.ofMillis(${timeout}L))`;
    const think = requestPause === undefined ? pause : thinkTime(requestPause);
    // A missing feeder field is an invalid row. A missing capture is a native
    // Gatling expression failure on the dependent action; later actions still run.
    const required = [...used].filter(key => feederKeys.has(key)).map(key => `crashLoadGeneratorIf(${literal('Gatling row missing session variable ' + key)}, session -> session.getString(${literal(key)}) == null)`);
    for (const name of captures) feederKeys.delete(name);
    actions.push([...required,...(cookies ? [] : ['exec(flushCookieJar())']),`exec(${action})`].join('.') + (think ? `.pause(Duration.ofMillis(${think}L))` : ''));
  }
  return actions.join('\n      .');
}

export async function generateGatlingSimulation(scenario: Obj, execution: Obj, feeders: readonly GatlingFeeder[], inputs: GatlingBodyFiles) {
  const feeds = feeders.map(({resource,delimiter,loop}) =>
    `feed(separatedValues(${literal(resource)}, (char)${delimiter.charCodeAt(0)}).${loop ? 'circular' : 'queue'}())`);
  // A short row must not inherit a previous iteration's value for an absent column.
  const columns = [...new Set(feeders.flatMap(feeder => feeder.columns))];
  const reset = columns.length ? [`exec(session -> session${columns.map(key => `.remove(${literal(key)})`).join('')})`] : [];
  const chain = [...reset,...feeds,await requestChain(scenario,feeders,mapping(execution.scenarioCatalog,'scenario catalog'),inputs)].join('\n      .');
  const resources = flag(scenario['retrieve-resources'] ?? false, 'retrieve-resources');
  if (resources && scenario['retrieve-resources-regex'])
    throw new Error('Unsupported Gatling retrieve-resources-regex: the pinned Scala generator emits BlackList and WhiteList, absent from Gatling 3.13.5');
  // Inferred requests inherit protocol headers. An explicit HTTP action may
  // override these with its own headers, without changing sibling resources.
  let protocolHeaders = '';
  if (resources) for (const [name,value] of Object.entries(mapping(scenario.headers,'scenario headers'))) {
    if (typeof value !== 'string') throw new Error('Request header values must be strings');
    validateHeaderName(name); validateHeaderValue(name,value);
    protocolHeaders += `.header(${literal(name)}, ${expression(value)})`;
  }
  const cache = flag(scenario['store-cache'] ?? true, 'store-cache');
  const pool = scenario['concurrent-pool-size'] === undefined ? undefined : integer(scenario['concurrent-pool-size'], 'concurrent-pool-size', 1);
  const users = integer(execution.concurrency ?? 1, 'concurrency', 1);
  const ramp = duration(execution['ramp-up'], 'ramp-up');
  const total = ramp + duration(execution['hold-for'], 'hold-for');
  if (!Number.isSafeInteger(total)) throw new Error('Invalid Gatling total duration');
  const iterations = integer(execution.iterations ?? 0, 'iterations', 0) || (total ? 0 : 1);
  const loop = iterations ? `repeat(${iterations})` : 'forever()';
  const inject = ramp ? `rampUsers(${users}).during(Duration.ofMillis(${ramp}L))` : `atOnceUsers(${users})`;
  let throttle = '';
  if (execution.throughput !== undefined) {
    const rate = integer(wholeRate(execution.throughput), 'throughput', 1);
    if (!total) throw new Error('Gatling throughput requires ramp-up or hold-for');
    const start = ramp ? `reachRps(${rate}).in(Duration.ofMillis(${ramp}L))` : `jumpToRps(${rate})`;
    throttle = `.throttle(${start}, holdFor(Duration.ofMillis(${total}L)))`;
  }
  // JMeter user-defined variables: set once per user, before the first iteration.
  const variables = Object.entries(mapping(scenario.variables,'scenario variables')).map(([name,value]) => {
    if (!['string','number','boolean'].includes(typeof value) || String(value).includes('${'))
      throw new Error(`Unsupported Gatling variable ${name}: only literal values are supported`);
    return `.exec(session -> session.set(${literal(name)}, ${literal(String(value))}))`;
  }).join('');
  return `import io.gatling.javaapi.core.*;
import static io.gatling.javaapi.core.CoreDsl.*;
import static io.gatling.javaapi.http.HttpDsl.*;
import java.time.Duration;
import java.nio.charset.StandardCharsets;
import java.util.Base64;

public class MiniperfSimulation extends Simulation {
  private static String text(String... parts) {
    return new String(Base64.getDecoder().decode(String.join("", parts)), StandardCharsets.UTF_8);
  }
  {
    ChainBuilder journey = ${chain};
    ScenarioBuilder users = scenario("Miniperf")${variables}.${loop}.on(journey);
    setUp(users.injectOpen(${inject})).protocols(http${protocolHeaders}${resources ? '.inferHtmlResources()' : ''}${resources && pool ? `.maxConnectionsPerHost(${pool})` : ''}${cache ? '' : '.disableCaching()'})${throttle}${total ? `.maxDuration(Duration.ofMillis(${total}L))` : ''};
  }
}\n`;
}
