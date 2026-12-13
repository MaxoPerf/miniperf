import { stripVTControlCharacters } from 'node:util';
import type { SampleEvent } from '@maxoperf/miniperf-sdk';
import { redactEvidenceText } from '../evidence.js';
import { redactResultText } from '../ldjson.js';
import { readApiritifCase } from './functional/apiritif-iterations.js';
import { caseEvents } from './functional/readers.js';

function safeMessage(message: string) {
  // Apiritif regex failures embed a response excerpt directly in error_msg.
  const text = stripVTControlCharacters(message).replace(/ in text ['"][\s\S]*$/, ' in text [REDACTED]');
  return redactResultText(redactEvidenceText(text)).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, ' ');
}

/** Replay the generated worker's iterations.ldjson, without its pytest wrapper case. */
export function* importApiritif(data: Buffer, id: string, ref?: string): Iterable<SampleEvent> {
  if (!data.length || data.length > 16 * 1024 * 1024 || data[data.length - 1] !== 10)
    throw Error('Expected a complete Apiritif iterations.ldjson file of at most 16 MiB');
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
    let item;
    try {
      if (end < 0 || end - offset > 1024 * 1024) throw Error();
      item = readApiritifCase(decoder.decode(data.subarray(offset, end)));
      if (item.message) item.message = safeMessage(item.message);
    } catch {
      throw Error('Invalid Apiritif iteration on line ' + line);
    }
    offset = end + 1;
    for (const event of caseEvents([item], identity)) {
      yield { ...event, timestampSource: 'case', evidenceAvailability: 'unavailable' };
    }
  }
}
