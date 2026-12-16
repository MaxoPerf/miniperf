import {withRetryAfter,cancelMonitorBody,monitorChunks,monitorIssue,monitorJson} from './monitor-response.js';
import { monitorSeries, type MonitorSeries } from './monitor-response.js';
import { durationMs, isObject } from '../plan.js';

const fields = new Set(['endpoint', 'query', 'token-env', 'tenant', 'reducer', 'max-age', 'range', 'step']);
const maxBytes = 1024 * 1024;
const maxSeries = 1000;
const maxPoints = 1000;
type Window = { range: number; step: number };

function seconds(value: unknown, field: string) {
  let ms: number;
  try {
    ms = durationMs(value);
  } catch {
    ms = 0;
  }
  if (!Number.isSafeInteger(ms) || ms < 1000 || ms > 86400000 || ms % 1000)
    throw Error('Monitoring ' + field + ' requires whole seconds from 1s to 24h');
  return ms / 1000;
}

function route(kind: string, endpoint: unknown, range: boolean) {
  const invalid = () =>
    Error('Expected a monitoring HTTPS endpoint or loopback HTTP URL without credentials, query or fragment');
  if (
    typeof endpoint !== 'string' ||
    endpoint.length > 2048 ||
    !/^https?:\/\/[^/]/i.test(endpoint) ||
    /[\s\\?#@]/.test(endpoint)
  )
    throw invalid();
  const url = URL.parse(endpoint);
  if (
    !url ||
    url.username ||
    url.password ||
    (url.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
  )
    throw invalid();
  const path = url.pathname.replace(/\/+$/, '');
  const operation = range ? 'query_range' : 'query';
  if (path.endsWith('/api/v1/' + operation)) url.pathname = path;
  else if (/\/api\/v1\/query(_range)?$/.test(path)) throw Error('Monitoring endpoint does not match the query window');
  else if (path.endsWith('/api/v1')) url.pathname = path + '/' + operation;
  else {
    const prefix = kind === 'mimir' ? '/prometheus' : kind === 'loki' ? '/loki' : '';
    url.pathname = path + (path.endsWith(prefix) ? '' : prefix) + '/api/v1/' + operation;
  }
  return url;
}

// Only expose fixed diagnostics. Fetch errors, response text and JSON parser
// diagnostics can all contain the expression, label values or credentials.
class QueryFailure extends Error {}

function checkActive(signal: AbortSignal) {
  if (signal.aborted) throw new DOMException('Monitoring query cancelled', 'AbortError');
}

async function read(url: URL, headers: Record<string, string>, signal: AbortSignal): Promise<unknown> {
  try {
    const response = await fetch(url, { headers, signal, redirect: 'manual', credentials: 'omit', cache: 'no-store' });
    if (response.status !== 200 || !response.body) {
      cancelMonitorBody(response.body);
      throw withRetryAfter(new QueryFailure('Monitoring query failed (HTTP ' + response.status + ')'), response);
    }
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    for await (const chunk of monitorChunks(response.body,signal)) {
      checkActive(signal);
      bytes += chunk.length;
      if (bytes > maxBytes) throw new QueryFailure('Monitoring response exceeds size limit');
      chunks.push(chunk);
    }
    checkActive(signal);
    return monitorJson(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes)));
  } catch (error) {
    checkActive(signal);
    if (error instanceof QueryFailure) throw error;
    if (error instanceof SyntaxError) throw Error('Invalid monitoring response');
    throw Error('Monitoring query failed');
  }
}

function point(pair: unknown) {
  if (
    !Array.isArray(pair) ||
    pair.length !== 2 ||
    !Number.isFinite(pair[0]) ||
    typeof pair[1] !== 'string' ||
    !/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/.test(pair[1]) ||
    !Number.isFinite(Number(pair[1]))
  )
    throw Error('Invalid monitoring sample');
  return { time: pair[0] as number, value: Number(pair[1]) };
}

function reduce(values: number[], reducer: unknown) {
  if (values.length === 1) return values[0];
  if (reducer === 'min') return Math.min(...values);
  if (reducer === 'max') return Math.max(...values);
  if (!reducer) throw Error('Multiple monitoring series require a reducer');
  const sum = values.reduce((a, b) => a + b, 0);
  if (!Number.isFinite(sum)) throw Error('Invalid monitoring aggregate');
  return reducer === 'sum' ? sum : sum / values.length;
}

function measurement(body: unknown, window: Window | undefined, end: number, maxAge: number, reducer: unknown) {
  if (!isObject(body) || body.status !== 'success' || !isObject(body.data)) throw Error('Monitoring query failed');
  const { data } = body;
  const partial = () => Error('Monitoring query returned partial data');
  if (monitorIssue(body) || monitorIssue(data)) throw partial();
  const { resultType, result } = data;
  const now = Date.now() / 1000;
  function fresh(sample: ReturnType<typeof point>) {
    if (sample.time < now - maxAge) throw Error('Monitoring sample is stale');
    // The server stamps an instant query with its own clock, which may run a little ahead of ours.
    if (sample.time > now + 5) throw Error('Monitoring sample is in the future');
    return sample.value;
  }
  if (!window && resultType === 'scalar') return fresh(point(result));
  if (resultType !== (window ? 'matrix' : 'vector') || !Array.isArray(result))
    throw Error('Expected numeric monitoring series');
  if (!result.length) throw Error('Monitoring query returned an empty result');
  if (result.length > maxSeries) throw Error('Monitoring series limit exceeded');
  const labels = new Set<string>();
  const values = result.map((series) => {
    if (
      !isObject(series) ||
      !isObject(series.metric) ||
      Object.values(series.metric).some((v) => typeof v !== 'string') ||
      'histogram' in series ||
      'histograms' in series ||
      (window ? 'value' : 'values') in series
    )
      throw Error('Invalid monitoring series');
    if (monitorIssue(series)) throw partial();
    const metric = series.metric;
    const key = JSON.stringify(
      Object.keys(metric)
        .sort()
        .map((k) => [k, metric[k]]),
    );
    if (labels.has(key)) throw Error('Monitoring query returned duplicate series');
    labels.add(key);
    if (!window) return fresh(point(series.value));
    // The query requests an aligned, inclusive grid. Never use an older
    // bucket to stand in for a gap or count historical points as new samples.
    if (!Array.isArray(series.values) || series.values.length !== 1 + window.range / window.step) throw partial();
    let last = 0;
    for (const [index, pair] of series.values.entries()) {
      const sample = point(pair);
      if (sample.time !== end - window.range + index * window.step) throw partial();
      if (index === series.values.length - 1) last = fresh(sample);
    }
    return last;
  });
  if (reducer !== 'each') return reduce(values, reducer);
  return monitorSeries(
    values.map((value, index) => {
      const labels = (result[index] as { metric: Record<string, string> }).metric;
      const names = Object.keys(labels).filter((key) => key !== '__name__');
      return [names.sort().map((key) => key + '=' + labels[key]).join(';'), value];
    }),
  );
}

export function prometheusSource(
  kind: string,
  config: Record<string, unknown>,
): (signal: AbortSignal) => Promise<number | MonitorSeries[]> {
  if (!['prometheus', 'mimir', 'loki'].includes(kind) || Object.keys(config).some((k) => !fields.has(k)))
    throw Error('Unsupported monitoring query source or setting');
  const { query, tenant, reducer, 'token-env': tokenEnv } = config;
  if (typeof query !== 'string' || !query.trim() || Buffer.byteLength(query) > 8192 || query.includes('\0'))
    throw Error('Expected a nonempty monitoring query of at most 8192 bytes');
  if (tokenEnv !== undefined && (typeof tokenEnv !== 'string' || !/^[A-Za-z_]\w{0,127}$/.test(tokenEnv)))
    throw Error('Invalid monitoring credential binding');
  if (
    tenant !== undefined &&
    (kind === 'prometheus' ||
      typeof tenant !== 'string' ||
      !/^[a-zA-Z0-9!_.*'()-]{1,150}$/.test(tenant) ||
      tenant === '.' ||
      tenant === '..')
  )
    throw Error('Expected a single Mimir or Loki tenant');
  if (reducer !== undefined && (typeof reducer !== 'string' || !['min', 'max', 'mean', 'sum', 'each'].includes(reducer)))
    throw Error('Expected monitoring reducer min, max, sum, mean or each');
  const maxAge = seconds(config['max-age'] === undefined ? '60s' : config['max-age'], 'max-age');
  let window: Window | undefined;
  if (config.range !== undefined || config.step !== undefined) {
    const range = seconds(config.range, 'range'),
      step = seconds(config.step, 'step');
    if (range % step || 1 + range / step > maxPoints)
      throw Error('Monitoring range requires evenly spaced steps and at most 1000 points');
    window = { range, step };
  }
  const base = route(kind, config.endpoint, !!window);
  return async (signal) => {
    checkActive(signal);
    const headers: Record<string, string> = { accept: 'application/json' };
    if (tenant) headers['X-Scope-OrgID'] = tenant;
    if (tokenEnv) {
      const token = Object.hasOwn(process.env, tokenEnv) && process.env[tokenEnv];
      if (!token || !/^[\x21-\x7e]{1,8192}$/.test(token)) throw Error('Unavailable monitoring credential');
      headers.authorization = 'Bearer ' + token;
    }
    const url = new URL(base);
    url.searchParams.set('query', query);
    const end = Math.floor(Date.now() / 1000);
    if (window) {
      const stamp = (time: number) => (kind === 'loki' ? time + '000000000' : String(time));
      url.searchParams.set('start', stamp(end - window.range));
      url.searchParams.set('end', stamp(end));
      url.searchParams.set('step', String(window.step));
    }
    const response = await read(url, headers, signal);
    checkActive(signal);
    return measurement(response, window, end, maxAge, reducer);
  };
}
