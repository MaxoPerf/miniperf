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
