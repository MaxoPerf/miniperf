import {withRetryAfter,cancelMonitorBody,monitorChunks,monitorIssue,monitorJson,monitorSeries,reduceSeries,type MonitorSeries} from './monitor-response.js';
import {fetch} from '../fetch.js';
import { setTimeout as pause } from 'node:timers/promises';
import { durationMs, isObject } from '../plan.js';
import { apmPreset } from './apm-presets.js';

type Mapping = Record<string, unknown>;
type Window = { from: number; to: number };
const apmTimeoutMs = 15000;
const pollIntervalMs = 300;
const datadogSites = ['datadoghq.com', 'datadoghq.eu', 'us3.datadoghq.com', 'us5.datadoghq.com', 'ap1.datadoghq.com', 'ddog-gov.com'];

// Errors outside this class (including fetch, JSON and abort reasons) may contain private data.
class ApmError extends Error {}
function check(ok: unknown, reason = 'Malformed APM response'): asserts ok {
  if (!ok) throw new ApmError(reason);
}

function text(value: unknown, limit: number, field: string): string {
  check(typeof value === 'string' && value.trim() && value.length <= limit, 'Invalid APM ' + field);
  return value;
}

function envName(value: unknown, field: string): string {
  const name = text(value, 128, field);
  check(/^[A-Za-z_][A-Za-z0-9_]*$/.test(name), 'Invalid APM ' + field);
  return name;
}

function credential(name: string): string {
  const value = Object.hasOwn(process.env, name) && process.env[name];
  check(value && /^[!-~]{1,8192}$/.test(value), 'Missing or invalid APM credential');
  return value;
}

function duration(value: unknown, field: string, min: number, max: number): number {
  let ms;
  try { ms = durationMs(value); } catch { ms = NaN; }
  check(Number.isSafeInteger(ms) && ms >= min && ms <= max, 'Invalid APM ' + field);
  return ms;
}

function endpointFor(kind: string, config: Mapping): (platform: boolean) => string {
  const { endpoint, site } = config;
  if (endpoint !== undefined) {
    check(site === undefined, 'Choose either APM site or endpoint');
    const raw = text(endpoint, 2048, 'endpoint');
    const url = URL.parse(raw);
    check(url && /^https?:\/\/[^/]/.test(raw) && !/[\s\\?#@]/.test(raw)
      && (url.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)),
    'APM endpoint requires HTTPS or loopback HTTP without credentials, query or fragment');
    return () => url.href.replace(/\/+$/, '');
  }
  if (kind === 'datadog') {
    check(site === undefined || (typeof site === 'string' && datadogSites.includes(site)), 'Invalid Datadog site');
    return () => 'https://api.' + (site ?? 'datadoghq.com');
  }
  if (kind === 'new-relic') {
    check(site === undefined || site === 'US' || site === 'EU', 'Invalid New Relic site');
    return () => site === 'EU' ? 'https://api.eu.newrelic.com' : 'https://api.newrelic.com';
  }
  check(typeof site === 'string' && /^[a-z0-9][a-z0-9-]{0,62}$/.test(site), 'Dynatrace requires an environment id or endpoint');
  return platform => 'https://' + site + (platform ? '.apps' : '.live') + '.dynatrace.com';
}

function options(kind: string, config: Mapping) {
  check(['datadog', 'dynatrace', 'new-relic'].includes(kind), 'Unsupported APM source');
  const preset = apmPreset(kind, config);
  const extra = kind === 'datadog' ? 'api-key-env' : kind === 'dynatrace' ? 'entity-selector' : 'account-id';
  const allowed = ['query', 'query-key-env', 'site', 'endpoint', 'window', 'max-age', 'reducer', extra, ...(preset ? ['preset', 'service', 'unit'] : [])];
  check(Object.keys(config).every(key => allowed.includes(key)), 'Unknown APM setting for ' + kind);
  const query = preset?.query ?? text(config.query, 8192, 'query');
  const queryKey = envName(config['query-key-env'], 'query-key-env');
  const window = duration(config.window === undefined ? '5m' : config.window, 'window', 1000, 86400000);
  const maxAge = config['max-age'] === undefined ? window : duration(config['max-age'], 'max-age', 1, window);
  const { reducer } = config;
  check(reducer === undefined || reducer === 'max' || reducer === 'min' || reducer === 'sum' || reducer === 'mean' || reducer === 'each', 'Invalid APM reducer');
  const common = { query, dql: preset?.dql, scale: preset?.scale ?? 1, queryKey, window, maxAge, reducer, endpoint: endpointFor(kind, config) };
  if (kind === 'datadog') return { ...common, kind, apiKey: envName(config[extra], extra) } as const;
  if (kind === 'dynatrace') {
    const entitySelector = preset?.selector ?? (config[extra] === undefined ? undefined : text(config[extra], 500, extra));
    return { ...common, kind, entitySelector } as const;
  }
  const id = config[extra];
  check((typeof id === 'string' && /^\d{1,12}$/.test(id) || typeof id === 'number')
    && Number.isInteger(Number(id)) && Number(id) > 0 && Number(id) <= 2147483647, 'Invalid New Relic account-id');
  check(!/\b(since|until)\b/i.test(query), 'Remove SINCE and UNTIL from NRQL. MiniPerf supplies the window');
  return { ...common, kind: 'new-relic', accountId: Number(id) } as const;
}

function object(value: unknown): Mapping {
  check(isObject(value));
  return value;
}

function list(value: unknown): unknown[] {
  check(Array.isArray(value));
  check(value.length, 'Empty APM series');
  return value;
}

function complete(value: unknown): Mapping {
  const body = object(value);
  const issue = monitorIssue(body);
  check(issue !== 'error', 'APM provider returned an error');
  check(issue !== 'partial', 'Partial APM response');
  return body;
}

// All pages and polls share one decompressed byte budget and deadline.
function transport(signal: AbortSignal) {
  let remaining = 2 * 1024 * 1024;
  return async (url: string, headers: Record<string, string>, payload?: Mapping, asyncQuery = false) => {
    const response = await fetch(url, {
      signal, redirect: 'manual', headers: payload ? { ...headers, 'Content-Type': 'application/json' } : headers,
      ...(payload && { method: 'POST', body: JSON.stringify(payload) }),
    });
    if (response.status !== 200 && !(asyncQuery && response.status === 202)) {
      cancelMonitorBody(response.body);
      throw withRetryAfter(new ApmError('APM query failed with HTTP ' + response.status), response);
    }
    check(response.body);
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let content = '';
    for await (const chunk of monitorChunks(response.body,signal)) {
      remaining -= chunk.byteLength;
      check(remaining >= 0, 'APM response size limit exceeded');
      content += decoder.decode(chunk, { stream: true });
    }
    return complete(monitorJson(content + decoder.decode()));
  };
}
type Request = ReturnType<typeof transport>;

// Keep the latest numeric observation per series. A missing or stale series must
// not disappear inside an otherwise successful aggregate.
function observations({ to }: Window, maxAge: number) {
  const latest = new Map<string, { ts: number; value: number } | null>();
  // The series names a connector chart shows, kept for `reducer: each`.
  const names = new Map<string, string>();
  let count = 0;
  return {
    add(key: string, ts: unknown, value: unknown, name = key) {
      check(++count <= 50000, 'APM observation limit exceeded');
      check(typeof ts === 'number' && Number.isSafeInteger(ts) && ts > 0);
      check(ts <= to, 'Invalid future APM timestamp');
      if (!latest.has(key)) {
        check(latest.size < 1024, 'APM series limit exceeded');
        latest.set(key, null);
        names.set(key, name);
      }
      if (value === null) return;
      check(typeof value === 'number' && Number.isFinite(value));
      const prev = latest.get(key);
      check(!prev || ts !== prev.ts || value === prev.value, 'Conflicting APM observations');
      if (!prev || ts > prev.ts) latest.set(key, { ts, value });
    },
    reduce(reducer: ReturnType<typeof options>['reducer']) {
      const oldest = Date.now() - maxAge;
      check(latest.size, 'Empty APM response');
      const rows = Array.from(latest, ([key, point]): [string, number] => {
        check(point, 'Empty APM series');
        check(point.ts >= oldest, 'Stale APM observation');
        return [names.get(key)!, point.value];
      });
      if (reducer === 'each') return monitorSeries(rows);
      const values = rows.map(row => row[1]);
      check(values.length === 1 || reducer, 'Multiple APM series require a reducer');
      const reduced = reduceSeries(values, reducer);
      check(Number.isFinite(reduced), 'APM reduction overflow');
      return reduced;
    },
  };
}

type Add = ReturnType<typeof observations>['add'];
const dimensions = (map: unknown) => Object.entries(isObject(map) ? map : {}).map(([k, v]) => k + ':' + String(v)).sort().join(';') || '*';

async function datadog(request: Request, add: Add, base: string, query: string, { from, to }: Window, apiKey: string, token: string) {
  const params = new URLSearchParams({ query, from: String(Math.floor(from / 1000)), to: String(Math.floor(to / 1000)) });
  const body = await request(base + '/api/v1/query?' + params, { 'DD-API-KEY': apiKey, 'DD-APPLICATION-KEY': token });
  check(body.status === undefined || body.status === 'ok', 'Datadog query failed');
  // Each response series is already scoped by expression and tags.
  const series = list(body.series).map(complete);
  const expression = (item: Mapping) => String(item.expression ?? '').replace(/\{[^}]*\}/g, '');
  const several = new Set(series.map(expression)).size > 1;
  for (const [index, item] of series.entries()) {
    const name = String((several ? item.expression : item.scope) || '*');
    for (const point of list(item.pointlist)) {
      check(Array.isArray(point) && point.length === 2);
      add(String(index), point[0], point[1], name);
    }
  }
}

const nerdGraph = 'query($accountId: Int!, $nrql: Nrql!) { actor { account(id: $accountId) { nrql(query: $nrql) { results } } } }';
async function newRelic(request: Request, add: Add, base: string, query: string, { from, to }: Window, accountId: number, token: string) {
  const nrql = query + ' SINCE ' + from + ' UNTIL ' + to + (/\btimeseries\b/i.test(query) ? '' : ' TIMESERIES 1 minute');
  const body = await request(base + '/graphql', { 'Api-Key': token }, { query: nerdGraph, variables: { accountId, nrql } });
  const actor = complete(complete(body.data).actor);
  const result = complete(complete(actor.account).nrql);
  for (const raw of list(result.results)) {
    const { beginTimeSeconds, endTimeSeconds, facet, ...fields } = object(raw);
    check(typeof beginTimeSeconds === 'number');
    if (endTimeSeconds !== undefined) {
      check(typeof endTimeSeconds === 'number' && Number.isFinite(endTimeSeconds) && endTimeSeconds > beginTimeSeconds);
    }
    const ts = beginTimeSeconds * 1000;
    const facets = facet === undefined ? [] : Array.isArray(facet) ? facet : [facet];
    // Bound the identity before copying it into every selected column and percentile.
    check(facets.length <= 32 && facets.every(item => typeof item === 'string' || typeof item === 'number' || item === null)
      && JSON.stringify(facets).length <= 2048, 'Invalid New Relic facet');
    let found = false;
    const columns = Object.entries(fields).filter(([, value]) => !facets.includes(value)); // drop echoed FACET columns
    // `percentile()` adds one value per percentile; a single value is named by its column alone.
    const several = columns.length > 1 || columns.some(([, value]) => isObject(value) && Object.keys(value).length > 1);
    const facetName = facets.join(';');
    const named = (column: string) => several ? [facetName, column].filter(Boolean).join(' ') : facetName || '*';
    for (const [name, value] of columns) {
      check(name.length <= 1024, 'Invalid New Relic column');
      if (isObject(value)) {
        // percentile() returns a map keyed by percentile.
        check(Object.keys(value).length);
        for (const [sub, number] of Object.entries(value)) {
          check(sub.length <= 1024, 'Invalid New Relic column');
          add(JSON.stringify([facets, name, sub]), ts, number, named(Object.keys(value).length > 1 ? name + '.' + sub : name));
        }
      } else add(JSON.stringify([facets, name]), ts, value, named(name));
      found = true;
    }
    check(found, 'Empty New Relic result');
  }
}

async function classic(request: Request, add: Add, base: string, query: string, { from, to }: Window, token: string, entitySelector?: string) {
  let params = new URLSearchParams({
    metricSelector: query, ...(entitySelector && { entitySelector }), resolution: '1m', from: String(from), to: String(to),
  });
  const seen = new Set<string>();
  let series = 0;
  for (let page = 0; page < 20; page++) {
    const body = await request(base + '/api/v2/metrics/query?' + params, { Authorization: 'Api-Token ' + token });
    const results = list(body.result);
    for (const metric of results) {
      const result = complete(metric);
      for (const item of list(result.data)) {
        const data = complete(item);
        const timestamps = list(data.timestamps), values = list(data.values);
        check(timestamps.length === values.length);
        const key = String(series++);
        const dims = dimensions(data.dimensionMap ?? {});
        const name = results.length > 1 ? String(result.metricId) + ' ' + dims : dims;
        timestamps.forEach((ts, i) => add(key, ts, values[i], name));
      }
    }
    const next = body.nextPageKey;
    if (next == null) return;
    check(typeof next === 'string' && next && next.length <= 8192 && !seen.has(next), 'Invalid Dynatrace pagination');
    seen.add(next);
    params = new URLSearchParams({ nextPageKey: next });
  }
  throw new ApmError('Partial Dynatrace response at pagination limit');
}

function dqlRecords(result: Mapping, add: Add) {
  const grail = result.metadata === undefined ? undefined : complete(result.metadata).grail;
  const notifications = grail === undefined ? undefined : complete(grail).notifications;
  if (notifications !== undefined) {
    check(Array.isArray(notifications));
    for (const note of notifications) {
      const { severity, notificationType } = object(note);
      const warning = severity === 'WARN' || severity === 'WARNING';
      check(severity !== 'ERROR' && !(warning && /LIMIT|PARTIAL|TRUNCAT/.test(String(notificationType))),
        'Partial Dynatrace DQL response');
    }
  }
  const records = list(result.records);
  check(records.length <= 100, 'Dynatrace record limit exceeded');
  let series = 0;
  for (const record of records) {
    const { timeframe, interval, ...fields } = object(record);
    const start = object(timeframe).start;
    check(typeof start === 'string' && (typeof interval === 'number' || typeof interval === 'string' && /^\d+$/.test(interval)));
    const first = Date.parse(start), step = Number(interval) / 1e6;
    check(Number.isSafeInteger(step) && step > 0);
    const columns = Object.entries(fields).filter((entry): entry is [string, unknown[]] => Array.isArray(entry[1]));
    check(columns.length && columns[0][1].length);
    const dims = dimensions(Object.fromEntries(Object.entries(fields).filter(([, value]) => !Array.isArray(value))));
    for (const [column, values] of columns) {
      check(values.length === columns[0][1].length);
      const key = String(series++);
      values.forEach((value, i) => {
        if (typeof value === 'string') check(/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value));
        // A preset has the one field `v`, so its series are named by their dimensions alone.
        add(key, first + i * step, typeof value === 'string' ? Number(value) : value, column === 'v' ? dims : column + ' ' + dims);
      });
    }
  }
}

async function dql(request: Request, add: Add, base: string, query: string, { from, to }: Window, token: string, signal: AbortSignal) {
  // Ignore literals and comments when checking for a user-supplied DQL window.
  const syntax = query.replace(/"""[\s\S]*?"""|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`[^`]*`|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, ' ');
  check(!/\b(from|to|timeframe)\s*:/i.test(syntax), 'Remove DQL window parameters. MiniPerf supplies the window');
  const url = base + '/platform/storage/query/v1/query';
  const headers = { Authorization: 'Bearer ' + token };
  let body = await request(url + ':execute', headers, {
    query, defaultTimeframeStart: new Date(from).toISOString(), defaultTimeframeEnd: new Date(to).toISOString(),
    requestTimeoutMilliseconds: apmTimeoutMs / 2, maxResultRecords: 100,
  }, true);
  // QueryExecuteResponse issues the token. QueryPollResponse can report
  // progress and preview records without echoing it, even across many polls.
  let tokenId = body.requestToken;
  let polls = 0;
  while (body.state === 'RUNNING' || body.state === 'NOT_STARTED') {
    check(++polls <= apmTimeoutMs / pollIntervalMs, 'APM query timed out');
    const id = text(tokenId, 8192, 'DQL request token');
    await pause(pollIntervalMs, undefined, { signal });
    body = await request(url + ':poll?request-token=' + encodeURIComponent(id), headers, undefined, true);
    if (body.requestToken !== undefined) tokenId = body.requestToken;
  }
  check(body.state === 'SUCCEEDED', 'Dynatrace DQL query failed');
  dqlRecords(complete(body.result), add);
}

export function apmSource(kind: string, config: Mapping): (signal: AbortSignal) => Promise<number | MonitorSeries[]> {
  const settings = options(kind, config);
  return async signal => {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(apmTimeoutMs)]);
    try {
      deadline.throwIfAborted();
      const request = transport(deadline);
      const token = credential(settings.queryKey);
      const platform = settings.kind === 'dynatrace' && token.startsWith('dt0s16.');
      const base = settings.endpoint(platform);
      const to = Date.now(), range = { from: to - settings.window, to };
      const { add, reduce } = observations(range, settings.maxAge);
      if (settings.kind === 'datadog') {
        await datadog(request, add, base, settings.query, range, credential(settings.apiKey), token);
      } else if (settings.kind === 'new-relic') {
        await newRelic(request, add, base, settings.query, range, settings.accountId, token);
      } else if (platform) {
        check(settings.dql || !settings.entitySelector, 'Entity selector requires a classic Dynatrace token');
        await dql(request, add, base, settings.dql ?? settings.query, range, token, deadline);
      } else {
        await classic(request, add, base, settings.query, range, token, settings.entitySelector);
      }
      deadline.throwIfAborted();
      const result = reduce(settings.reducer);
      return typeof result === 'number' ? result / settings.scale : result.map(row => ({ ...row, value: row.value / settings.scale }));
    } catch (error) {
      if (deadline.aborted) {
        const timeout = deadline.reason instanceof DOMException && deadline.reason.name === 'TimeoutError';
        throw new Error(timeout ? 'APM query timed out' : 'APM query cancelled');
      }
      if (error instanceof ApmError) throw error;
      throw new Error(error instanceof SyntaxError ? 'Malformed APM response' : 'APM query failed');
    }
  };
}
