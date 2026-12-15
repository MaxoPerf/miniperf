import { stripVTControlCharacters } from 'node:util';
import { z } from 'zod';
import { redactEvidenceText } from '../../evidence.js';
import { parseStrictJson } from '../../journey/strict-json.js';
import { redactResultText } from '../../ldjson.js';
import type { FunctionalCase } from './readers.js';

function safe(text:string) {
  return redactResultText(redactEvidenceText(stripVTControlCharacters(text)))
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, ' ');
}
const singleLine = (text:string) => safe(text).replace(/[\r\n\t]/g, ' ');
const name = z.string().max(8192).refine(value => !!value.trim());
const time = z.int().nonnegative().max(253402300799999); // DateTimeOffset.MaxValue in epoch milliseconds.
const workerId = z.string().regex(/^worker_[1-9]\d{0,9}$/).refine(id=>Number(id.slice(7))<=2147483647);
const iteration = z.int().positive().max(2147483647);
const duration = z.number().nonnegative().max(Number.MAX_SAFE_INTEGER);

// NUnit can repeat a property name (notably Category). Preserve order and
// multiplicity without treating property names as object keys.
const privateKey = /password|passwd|secret|token|key|credential|authorization|session|cookie|email|phone|signature/i;
const properties = z.array(z.strictObject({name, value:z.string().max(65536)})).max(1024)
  .transform(entries => entries.map(entry => {
    const name = singleLine(entry.name);
    return {name, value:privateKey.test(name) ? '[REDACTED]' : safe(entry.value)};
  }));

const nativeCase = z.strictObject({
  workerId, workerAdmittedAtMs:time, iteration, timestampMs:time,
  callback:z.strictObject({
    name, classname:name,
    result:z.enum(['Passed','Failed','Skipped','Inconclusive','Warning']),
    // NUnit writes invariant decimal seconds in XML. xUnit sends a JSON number.
    duration:z.union([z.number(), z.string().regex(/^\d+(?:\.\d+)?(?:[Ee][+-]?\d+)?$/)])
      .nullish().transform(seconds => seconds == null ? null : Number(seconds) * 1000).pipe(duration.nullable()),
    start:z.string().transform(value => value.replace(/^(\d{4}-\d{2}-\d{2}) /, '$1T'))
      .pipe(z.iso.datetime({offset:true})).nullish()
      .transform(start => start == null ? null : Date.parse(start)).pipe(time.nullable()),
    label:z.string().nullish(), exception:z.string().nullish(),
    message:z.string().nullish(), stacktrace:z.string().nullish(), properties:properties.nullish(),
  }),
});

export function dotnetCase(receipt:unknown, executor:string) {
  const parsed = nativeCase.safeParse(receipt);
  if (!parsed.success || (executor !== 'nunit' && executor !== 'xunit')) throw Error('Invalid .NET native case');
  const {workerId,workerAdmittedAtMs,iteration,timestampMs,callback} = parsed.data;
  if (workerAdmittedAtMs > timestampMs || (callback.start !== null && callback.start > timestampMs))
    throw Error('Invalid .NET native case time');
  const status: FunctionalCase['status'] = callback.result === 'Passed' ? 'passed'
    : callback.result === 'Failed' ? 'failed' : callback.result === 'Skipped' ? 'skipped' : 'unknown';
  const assertion = executor === 'nunit' ? callback.label == null : callback.exception?.startsWith('Xunit.Sdk.');
  const failureKind: FunctionalCase['failureKind'] = assertion ? 'assertion' : 'unknown';
  const row = {
    workerId, workerAdmittedAtMs, iteration, timestampMs, startTimeMs: callback.start,
    label: singleLine(callback.classname + '::' + callback.name), elapsedMs: callback.duration, status,
    ...(status === 'failed' && {failureKind}),
    ...(callback.message && {message:safe(callback.message)}),
    ...(callback.stacktrace && {stacktrace:safe(callback.stacktrace)}),
    ...(callback.properties?.length && {properties:callback.properties}),
  };
  if (!savedCase.safeParse(row).success || Buffer.byteLength(JSON.stringify(row)) > 1024 * 1024)
    throw Error('Invalid .NET native case report');
  return row;
}

// case-events.ndjson contains the normalized output of dotnetCase, not the
// host's transient callbacks. Early hosts wrote explicit nulls and did not
// yet record worker admission or iteration.
const savedCase = z.strictObject({
  workerId,
  workerAdmittedAtMs: time.optional(),
  iteration: iteration.optional(),
  timestampMs: time,
  startTimeMs: time.nullable(),
  label: name,
  elapsedMs: duration.nullable(),
  status: z.enum(['passed','failed','skipped','unknown']),
  failureKind: z.enum(['assertion','unknown']).nullish(),
  message: z.string().max(65536).nullish(),
  stacktrace: z.string().max(65536).nullish(),
  properties: properties.optional(),
});

export function readDotnetCase(line:string) {
  const parsed = savedCase.safeParse(parseStrictJson(line));
  if (!parsed.success) throw Error('Invalid .NET case');
  const row = parsed.data;
  if ((row.iteration!==undefined && row.workerAdmittedAtMs===undefined) ||
    (row.workerAdmittedAtMs!==undefined && row.workerAdmittedAtMs>row.timestampMs) ||
    (row.startTimeMs!==null && row.startTimeMs>row.timestampMs) ||
    (row.status!=='failed' && row.failureKind!=null))
    throw Error('Invalid .NET case');
  return row;
}
