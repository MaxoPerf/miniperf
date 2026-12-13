import { z } from 'zod';
import { parseStrictJson } from '../../journey/strict-json.js';
import type { FunctionalCase } from './readers.js';

interface Callback {
  name: string;
  classname: string;
  result: string;
  duration?: string | number | null;
  start?: string | null;
  label?: string | null;
  exception?: string;
  message?: string;
  stacktrace?: string;
}
interface Receipt {
  workerId: string;
  workerAdmittedAtMs: number;
  iteration: number;
  timestampMs: number;
  callback: Callback;
}

export function dotnetCase(receipt: Receipt, executor: string) {
  const {workerId, workerAdmittedAtMs, iteration, timestampMs, callback} = receipt;
  if (!/^worker_[1-9]\d*$/.test(workerId) || !Number.isSafeInteger(timestampMs) ||
      !Number.isSafeInteger(iteration) || iteration < 1 || !Number.isSafeInteger(workerAdmittedAtMs) || !callback?.name || !callback.classname) {
    throw new Error('Invalid .NET native case');
  }
  const elapsedMs = callback.duration == null ? null : Number(callback.duration) * 1000;
  if (elapsedMs !== null && (!Number.isFinite(elapsedMs) || elapsedMs < 0 || callback.duration === '')) {
    throw new Error('Invalid .NET native case duration');
  }
  const nativeStart = callback.start ? Date.parse(callback.start) : NaN;
  const status: FunctionalCase['status'] = callback.result === 'Passed' ? 'passed'
    : callback.result === 'Failed' ? 'failed' : callback.result === 'Skipped' ? 'skipped' : 'unknown';
  const assertion = executor === 'nunit' ? callback.label == null : callback.exception?.startsWith('Xunit.Sdk.');
  const failureKind: FunctionalCase['failureKind'] = assertion ? 'assertion' : 'unknown';
  return {
    workerId, workerAdmittedAtMs, iteration, timestampMs, startTimeMs: Number.isFinite(nativeStart) ? nativeStart : null,
    label: callback.classname + '::' + callback.name, elapsedMs, status,
    ...(status === 'failed' && {failureKind}),
    ...(callback.message && {message:callback.message}),
    ...(callback.stacktrace && {stacktrace:callback.stacktrace}),
  };
}

// case-events.ndjson contains the normalized output of dotnetCase, not the
// host's transient callbacks. Early hosts wrote explicit nulls and did not
// yet record worker admission or iteration.
const time = z.int().nonnegative().max(253402300799999); // DateTimeOffset.MaxValue in epoch milliseconds.
const savedCase = z.strictObject({
  workerId: z.string().regex(/^worker_[1-9]\d{0,9}$/).refine(id=>Number(id.slice(7))<=2147483647),
  workerAdmittedAtMs: time.optional(),
  iteration: z.int().positive().max(2147483647).optional(),
  timestampMs: time,
  startTimeMs: time.nullable(),
  label: z.string().min(1).max(8192),
  elapsedMs: z.number().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable(),
  status: z.enum(['passed','failed','skipped','unknown']),
  failureKind: z.enum(['assertion','unknown']).nullish(),
  message: z.string().max(65536).nullish(),
  stacktrace: z.string().max(65536).nullish(),
});

export function readDotnetCase(line:string) {
  const row=savedCase.parse(parseStrictJson(line));
  if ((row.iteration!==undefined && row.workerAdmittedAtMs===undefined) ||
    (row.workerAdmittedAtMs!==undefined && row.workerAdmittedAtMs>row.timestampMs) ||
    (row.startTimeMs!==null && row.startTimeMs>row.timestampMs) ||
    (row.status!=='failed' && row.failureKind!=null))
    throw Error('Invalid .NET case');
  return row;
}
