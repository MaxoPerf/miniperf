import type { SampleEvent } from '@maxoperf/miniperf-sdk';
import { redactEvidenceText } from '../evidence.js';
import { redactResultText } from '../ldjson.js';

const header = '#date;pid;id;http method;host;URL;HTTP status;size;duration;transaction;match;error;tag';
const decimal = /^\d+(?:\.\d+)?$/;

function timestampMs(value: string) {
  if (!decimal.test(value)) throw Error('Invalid Tsung timestamp');
  // Converting the full seconds value to a double first can move a record
  // into the previous millisecond (for example 1.001 * 1000).
  const [whole, fraction = ''] = value.split('.');
  const timestamp = Number(whole) * 1000 + Number(fraction.slice(0, 3).padEnd(3, '0'));
  if (!Number.isSafeInteger(timestamp)) throw Error('Invalid Tsung timestamp');
  return timestamp;
}

function requestLabel(host: string, target: string) {
  if (!host || /[\s/?#@\\]/.test(host) || !target.trim() || host.length + target.length > 8192)
    throw Error('Invalid Tsung request label');
  // Relative URLs have no scheme for the ordinary URL redactor to recognize.
  // Remove arbitrary query values and fragments before building the label.
  const path = target.split(/[?#]/, 1)[0];
  return redactEvidenceText(redactResultText(host + path));
}

/** Read one Tsung 1.8 HTTP text protocol dump. A live session may have
 * empty companion dumps. Its caller checks for samples across all parts. */
export function* tsungProtocolRecords(data: Buffer, scenarioId: string, scenarioRef?: string): Iterable<SampleEvent> {
  if (data.length > 64 * 1024 * 1024) throw Error('Tsung protocol dump exceeds 64 MiB limit');
  if (data.length && data[data.length - 1] !== 10) throw Error('Incomplete Tsung protocol record');
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  for (let offset = 0; offset < data.length; ) {
    const end = data.indexOf(10, offset);
    if (end < 0 || end - offset > 65536) throw Error('Invalid Tsung protocol record size');
    let line: string;
    try {
      line = decoder.decode(data.subarray(offset, end)).replace(/\r$/, '');
    } catch {
      throw Error('Invalid Tsung protocol encoding');
    }
    offset = end + 1;
    if (!line || line === header) continue;
    if (line.startsWith('#') || /[\x00-\x1f\x7f-\x9f]/.test(line)) throw Error('Invalid Tsung HTTP protocol record');
    const fields = line.split(';', 14);
    if (fields.length !== 13 || !/^[a-zA-Z-]+$/.test(fields[3])) throw Error('Invalid Tsung HTTP protocol record');
    const timestamp = timestampMs(fields[0]);
    const status = fields[6],
      bytes = Number(fields[7]),
      elapsedMs = Number(fields[8]);
    if (
      !/^(?:\d{3}|error_no_http_status)$/.test(status) ||
      !/^\d+$/.test(fields[7]) ||
      !Number.isSafeInteger(bytes) ||
      !decimal.test(fields[8]) ||
      elapsedMs > Number.MAX_SAFE_INTEGER
    )
      throw Error('Invalid Tsung protocol values');
    const base = {
      timestamp,
      timestampMs: timestamp,
      scenarioId,
      ...(scenarioRef !== undefined && { scenarioRef }),
      executor: 'tsung',
      sampleKind: 'transaction',
      label: requestLabel(fields[4], fields[5]),
      elapsedMs,
      bytes,
      ...(/^[1-5]\d\d$/.test(status) && { responseCode: status }),
      evidenceAvailability: 'unavailable',
    };
    // Match/error fields carry arbitrary text, not a portable failure type.
    if (fields[10] || fields[11])
      yield { ...base, kind: 'replay-unclassified', failureObserved: true, outcomeAvailability: 'unavailable' };
    else if (!/^\d{3}$/.test(status))
      yield { ...base, kind: 'observation', outcome: 'failed_error_code',
        error: { code: '', message: 'The server closed the connection without a response' } };
    else if (!base.responseCode)
      yield { ...base, kind: 'observation', outcome: 'failed_error_code',
        error: { code: status, message: `Unexpected response status ${status}` } };
    else if (Number(status) >= 400)
      yield {
        ...base,
        kind: 'observation',
        outcome: 'failed_error_code',
        error: { code: status, message: 'HTTP ' + status },
      };
    else yield { ...base, kind: 'observation', outcome: 'passed' };
  }
}

export function* importTsung(data: Buffer, scenarioId: string, scenarioRef?: string): Iterable<SampleEvent> {
  let seen = false;
  for (const sample of tsungProtocolRecords(data, scenarioId, scenarioRef)) {
    seen = true;
    yield sample;
  }
  if (!seen) throw Error('Tsung protocol dump contains no request measurements');
}
