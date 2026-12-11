import { validateHeaderName, validateHeaderValue } from 'node:http';
import { durationMs, isObject, mapping } from '../../plan.js';
import { sessionKey, type GatlingFeeder } from './gatling-feeders.js';
import { parseHttpRequest } from '../load/http-requests.js';

type Obj = Record<string, unknown>;
// Gatling includes a check's name in its native KO message. Only generated checks carry this marker.
const generatedAssertion = 'miniperf authored assertion';
export function generatedFailure(message: string) {
  if (message.startsWith(generatedAssertion + ' ')) {
    const status = /\(http-code\), (?:but actually )?found ([1-5]\d{2})$/.exec(message)?.[1];
    return {outcome:'failed_assertion' as const, ...(status && {responseCode:status}), error:{code:status ?? '',message}};
  }
  // Exact message from the implicit HTTP status check in the pinned 3.13.5 runtime.
  const status = /^status\.find\.in\(\[200, 209\], 304\), found ([1-5]\d{2})$/.exec(message)?.[1];
  if (status) return {outcome:'failed_error_code' as const, responseCode:status, error:{code:status,message}};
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

function expression(value: string, keys: Set<string>, used: Set<string>) {
  // Gatling 3.13 uses #{column}; convert the reference generator's legacy spelling.
  const text = value.replace(/[$#]\{([^}]*)\}|[$#]\{/g,(match, key: string | undefined) => {
    if (!key || !sessionKey.test(key)) throw new Error(`Unsupported Gatling expression: ${match}`);
    if (!keys.has(key)) throw new Error(`Unknown Gatling session variable: ${key}`);
    used.add(key);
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
    const negated = flag(rule.not ?? false, 'assert.not');
    const regexp = flag(rule.regexp ?? false, 'assert.regexp');
    const values = Array.isArray(rule.contains) ? rule.contains : [rule.contains];
    if (!values.length) throw new Error('Gatling assert.contains must have a value');
    for (const value of values) {
      let check: string;
      if (subject === 'http-code') {
        if (regexp || !['string','number'].includes(typeof value) || !/^[1-5]\d\d$/.test(String(value)))
          throw new Error('Gatling http-code assertion requires a literal HTTP status');
        check = `status().${negated ? 'not' : 'is'}(${Number(value)})`;
      } else if (subject === 'body' && typeof value === 'string') {
        check = `${regexp ? 'regex' : 'substring'}(${expression(value,keys,used)}).${negated ? 'notExists' : 'exists'}()`;
      } else throw new Error('Unsupported Gatling assertion subject or value');
      result.push(`${check}.name("${generatedAssertion} ${result.length + 1} (${subject})")`);
    }
  }
  return result.length ? `.check(${result.join(', ')})` : '';
}

function requestChain(scenario: Obj, feeders: readonly GatlingFeeder[]) {
  const keys = new Set(feeders.flatMap(feeder=>feeder.columns));
  onlyKeys(scenario, ['requests','default-address','headers','think-time','follow-redirects','store-cache','timeout','data-sources'], 'scenario option');
  if (!Array.isArray(scenario.requests) || !scenario.requests.length) throw new Error('Gatling requires a nonempty requests list');
  let base = scenario['default-address'];
  if (typeof base === 'string') requireStatic(base);
  if (typeof base === 'string' && !/^[a-z][\w+.-]*:\/\//i.test(base)) base = 'http://' + base;
  const parse = parseHttpRequest({'default-address':base, headers:scenario.headers});
  // Validate shared options even when all individual requests override them.
  const redirects = flag(scenario['follow-redirects'] ?? true, 'follow-redirects');
  const pause = duration(scenario['think-time'], 'think-time');
  const timeout = duration(scenario.timeout, 'timeout');
  if (scenario.timeout !== undefined && timeout === 0) throw new Error('Gatling timeout must be positive');
  return scenario.requests.map((item, index) => {
    const request = typeof item === 'string' ? {url:item} : mapping(item,`Gatling request ${index}`);
    if ('set-variables' in request) {
      onlyKeys(request,['set-variables'],'set-variables block');
      let session = 'session';
      for (const [key,value] of Object.entries(mapping(request['set-variables'],'set-variables'))) {
        if (!sessionKey.test(key) || typeof value !== 'string') throw new Error('Gatling set-variables requires simple keys and string values');
        session += `.set(${literal(key)}, ${literal(value)})`;
        keys.add(key);
      }
      return `exec(session -> ${session})`;
    }
    const used = new Set<string>();
    const {assert:assertions, 'think-time':thinkTime, 'follow-redirects':followRedirects, body, ...fields} = request;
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
    const normalized = parse(fields, index);
    if (!normalized.label) throw new Error('Gatling request label must be nonempty');
    let action = `http(${expression(normalized.label,keys,used)}).httpRequest(${literal(normalized.method)}, ${expression(dynamicUrl ?? normalized.url,keys,used)})`;
    let jsonBody = false;
    for (const [name,value] of Object.entries(normalized.headers)) {
      validateHeaderName(name); validateHeaderValue(name,value);
      action += `.header(${literal(name)}, ${expression(value,keys,used)})`;
      if (name.toLowerCase() === 'content-type') jsonBody = value.split(';')[0].trim().toLowerCase() === 'application/json';
    }
    if (body !== undefined && body !== null) {
      if (typeof body === 'string' || typeof body === 'number' || jsonBody) {
        const content = typeof body === 'string' ? body : JSON.stringify(body);
        action += `.body(StringBody(${typeof body === 'string' ? expression(content,keys,used) : literal(content)}))`;
      } else if (isObject(body) && Object.values(body).every(value => ['string','number','boolean'].includes(typeof value))) {
        for (const [key,value] of Object.entries(body)) action += `.formParam(${literal(key)}, ${expression(String(value),keys,used)})`;
      } else throw new Error('Gatling body requires text, simple form fields or JSON content-type');
    }
    action += checks(assertions ?? [],keys,used);
    if (!flag(followRedirects ?? redirects, 'follow-redirects')) action += '.disableFollowRedirect()';
    if (timeout) action += `.requestTimeout(Duration.ofMillis(${timeout}L))`;
    const think = thinkTime === undefined ? pause : duration(thinkTime, 'think-time');
    const required = [...used].map(key => `crashLoadGeneratorIf(${literal('Gatling row missing session variable ' + key)}, session -> session.getString(${literal(key)}) == null)`);
    return [...required,`exec(${action})`].join('.') + (think ? `.pause(Duration.ofMillis(${think}L))` : '');
  }).join('\n      .');
}

export function generateGatlingSimulation(scenario: Obj, execution: Obj, feeders: readonly GatlingFeeder[] = []): string {
  const feeds = feeders.map(({resource,delimiter,loop}) =>
    `feed(separatedValues(${literal(resource)}, (char)${delimiter.charCodeAt(0)}).${loop ? 'circular' : 'queue'}())`);
  // A short row must not inherit a previous iteration's value for an absent column.
  const columns = [...new Set(feeders.flatMap(feeder => feeder.columns))];
  const reset = columns.length ? [`exec(session -> session${columns.map(key => `.remove(${literal(key)})`).join('')})`] : [];
  const chain = [...reset,...feeds,requestChain(scenario,feeders)].join('\n      .');
  const cache = flag(scenario['store-cache'] ?? true, 'store-cache');
  const users = integer(execution.concurrency ?? 1, 'concurrency', 1);
  const ramp = duration(execution['ramp-up'], 'ramp-up');
  const total = ramp + duration(execution['hold-for'], 'hold-for');
  if (!Number.isSafeInteger(total)) throw new Error('Invalid Gatling total duration');
  const iterations = integer(execution.iterations ?? 0, 'iterations', 0) || (total ? 0 : 1);
  const loop = iterations ? `repeat(${iterations})` : 'forever()';
  const inject = ramp ? `rampUsers(${users}).during(Duration.ofMillis(${ramp}L))` : `atOnceUsers(${users})`;
  let throttle = '';
  if (execution.throughput !== undefined) {
    const rate = integer(execution.throughput, 'throughput', 1);
    if (!total) throw new Error('Gatling throughput requires ramp-up or hold-for');
    const start = ramp ? `reachRps(${rate}).in(Duration.ofMillis(${ramp}L))` : `jumpToRps(${rate})`;
    throttle = `.throttle(${start}, holdFor(Duration.ofMillis(${total}L)))`;
  }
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
    ScenarioBuilder users = scenario("Miniperf").${loop}.on(journey);
    setUp(users.injectOpen(${inject})).protocols(http${cache ? '' : '.disableCaching()'})${throttle}${total ? `.maxDuration(Duration.ofMillis(${total}L))` : ''};
  }
}\n`;
}
