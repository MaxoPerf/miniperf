import { stripVTControlCharacters } from 'node:util';
import type { SampleEvent } from '@maxoperf/miniperf-sdk';
import { redactEvidenceText } from '../evidence.js';
import { redactResultText } from '../ldjson.js';
import { readDotnetCase } from './functional/dotnet-results.js';
import { caseEvents, type FunctionalCase } from './functional/readers.js';

function safe(text: string) {
  return redactResultText(redactEvidenceText(stripVTControlCharacters(text))).replace(
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g,
    ' ',
  );
}

/** Both NUnit and xUnit emit the same report. It contains no framework ID. */
export function* importDotnet(data: Buffer, id: string, ref?: string): Iterable<SampleEvent> {
  if (!data.length || data.length > 16 * 1024 * 1024 || data[data.length - 1] !== 10)
    throw Error('Expected a complete .NET case-events.ndjson file of at most 16 MiB');
  const identity = {
    scenarioId: id,
    ...(ref !== undefined && { scenarioRef: ref }),
    executor: 'external-results-loader',
  };
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let line = 0;
  for (let offset = 0; offset < data.length; ) {
    const end = data.indexOf(10, offset);
    line++;
    let row;
    try {
      if (end < 0 || end - offset > 1024 * 1024) throw Error();
      row = readDotnetCase(decoder.decode(data.subarray(offset, end)));
    } catch {
      throw Error('Invalid .NET case on line ' + line);
    }
    offset = end + 1;
    const label = safe(row.label).replace(/[\r\n\t]/g, ' ');
    if (!label.trim()) throw Error('Invalid .NET case label on line ' + line);
    const item: FunctionalCase = {
      label,
      status: row.status,
      timestampMs: row.timestampMs,
      elapsedMs: row.elapsedMs,
      ...(row.failureKind && { failureKind: row.failureKind }),
      ...(row.message && { message: safe(row.message) }),
      ...(row.stacktrace && { stacktrace: safe(row.stacktrace) }),
    };
    for (const event of caseEvents([item], identity)) {
      yield {
        ...event,
        workerId: row.workerId,
        ...(event.kind === 'functional-case' && row.properties && {properties:row.properties}),
        ...(row.workerAdmittedAtMs !== undefined && { workerAdmittedAtMs: row.workerAdmittedAtMs }),
        ...(row.iteration !== undefined && { iteration: row.iteration }),
        ...(row.startTimeMs !== null && { startTimeMs: row.startTimeMs }),
        timestampSource: 'case',
        evidenceAvailability: 'unavailable',
      };
    }
  }
}
