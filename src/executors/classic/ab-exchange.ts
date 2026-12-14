import type { Readable } from 'node:stream';
import type { LifecycleContext } from '@maxoperf/miniperf-sdk';
import { emitFailedExchange, type ExchangeScope } from '../load/failed-exchange.js';

const bodyLimit = 65536;
const frameLimit = 112 * 1024;
export type AbExchangeScope = ExchangeScope & { label: string; url: string; capture: boolean; concurrency: number; partitionId: string };

function invalid(): never {
  throw new Error('Invalid ApacheBench exchange-v1 frame');
}

function integer(field: string | undefined) {
  if (!field || !/^\d+$/.test(field) || !Number.isSafeInteger(Number(field))) invalid();
  return Number(field);
}

function bytes(value: string | undefined, limit: number) {
  if (value === undefined || value.length > Math.ceil(limit / 3) * 4) invalid();
  const data = Buffer.from(value, 'base64');
  if (data.length > limit || data.toString('base64') !== value) invalid();
  return data;
}

function head(raw: string) {
  const [first, ...lines] = raw.trimEnd().split(/\r?\n/);
  const headers: Record<string, string> = Object.create(null);
  for (const line of lines) {
    const colon = line.indexOf(':');
    if (colon < 1 || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(line.slice(0, colon))) return;
    const name = line.slice(0, colon).toLowerCase(),
      value = line.slice(colon + 1).trim();
    headers[name] = headers[name] === undefined ? value : headers[name] + ', ' + value;
  }
  return { first, headers };
}

async function emit(line: string, seq: number, scope: AbExchangeScope, ctx: LifecycleContext) {
  const f = line.split('\t');
  const timestamp = integer(f[2]),
    elapsedMs = integer(f[3]),
    connectMs = integer(f[4]),
    latencyMs = integer(f[5]);
  const status = integer(f[6]),
    nativeError = integer(f[7]),
    bodyBytes = integer(f[8]);
  const captured = scope.capture && status >= 300;
  if (
    f[0] !== 'MPAB1' ||
    integer(f[1]) !== seq ||
    !timestamp ||
    nativeError > 1 ||
    (status !== 0 && (status < 200 || status > 599)) ||
    f.length !== (captured ? 12 : 9)
  )
    invalid();
  const failed = status >= 300,
    code = String(status),
    message = 'HTTP ' + code;
  const unknown = !status || (!failed && nativeError === 1);
  const { scenarioId, scenarioRef, executor, label } = scope;
  const observation = {
    kind: unknown ? 'replay-unclassified' : 'observation',
    timestamp,
    timestampMs: timestamp,
    executor,
    scenarioId,
    scenarioRef,
    label,
    concurrency: scope.concurrency,
    partitionId: scope.partitionId,
    sampleKind: 'transaction',
    elapsedMs,
    connectMs,
    latencyMs,
    ...(status ? { responseCode: code } : {}),
    ...(unknown
      ? { outcomeAvailability: 'unavailable', ...(nativeError && { failureObserved: true }) }
      : { outcome: failed ? 'failed_error_code' : 'passed', ...(failed && { error: { code, message } }) }),
  };
  if (!captured) return ctx.emit(observation);
  const request = head(bytes(f[9], 8192).toString('latin1')),
    response = head(bytes(f[10], 8192).toString('latin1'));
  const prefix = bytes(f[11], bodyLimit);
  if (prefix.length !== Math.min(bodyBytes, bodyLimit)) invalid();
  await ctx.emit(observation);
  // Folded or malformed fields cannot be safely normalized/redacted. The measured result survives.
  if (
    !request ||
    !response ||
    !request.first?.startsWith('GET ') ||
    !response.first?.match(/^HTTP\/1\.[01] (\d{3})(?: |$)/) ||
    response.first.slice(9, 12) !== code
  )
    return;
  const h = response.headers;
  const length = h['content-length'];
  const entity =
    !h['transfer-encoding'] &&
    (!h['content-encoding'] || h['content-encoding'].toLowerCase() === 'identity') &&
    ((length === undefined && !nativeError) || (/^\d+$/.test(length ?? '') && Number(length) === bodyBytes));
  await emitFailedExchange(ctx, scope, {
    timestamp,
    duration: elapsedMs,
    label,
    code,
    message,
    method: 'GET',
    url: scope.url,
    requestHeaders: request.headers,
    responseHeaders: h,
    requestBody: '',
    responseBody: entity ? prefix : null,
    ...(entity && { responseBodyBytes: bodyBytes }),
    source: 'ab-exchange-v1',
    status,
  });
}

// The private fd is ASCII only. Await every observation and exchange to backpressure the child.
export async function readAbExchanges(stream: Readable, scope: AbExchangeScope, ctx: LifecycleContext) {
  let pending = '',
    count = 0;
  for await (const chunk of stream) {
    pending += (chunk as Buffer).toString('latin1');
    let newline: number;
    while ((newline = pending.indexOf('\n')) >= 0) {
      if (newline > frameLimit || ctx.signal.aborted)
        throw ctx.signal.reason ?? new Error('Invalid ApacheBench exchange-v1 stream');
      await emit(pending.slice(0, newline), ++count, scope, ctx);
      pending = pending.slice(newline + 1);
    }
    if (pending.length > frameLimit) invalid();
  }
  if (pending.length) invalid();
  return count;
}
