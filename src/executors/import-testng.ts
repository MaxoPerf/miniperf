import { stripVTControlCharacters } from 'node:util';
import type { SampleEvent } from '@maxoperf/miniperf-sdk';
import { redactEvidenceText } from '../evidence.js';
import { redactResultText } from '../ldjson.js';
import { caseEvents } from './functional/readers.js';
import { readTestngCases } from './functional/testng-source.js';

function safe(text: string) {
  return redactResultText(redactEvidenceText(stripVTControlCharacters(text))).replace(
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, ' ',
  );
}

export function* importTestng(data: Buffer, id: string, ref?: string): Iterable<SampleEvent> {
  const cases = readTestngCases(data);
  if (!cases.length) throw Error('Empty native TestNG suite');
  const identity = {
    scenarioId: id,
    ...(ref !== undefined && { scenarioRef: ref }),
    executor: 'external-results-loader',
  };
  for (const item of cases) {
    item.label = safe(item.label).replace(/[\r\n\t]/g, ' ');
    if (!item.label.trim()) throw Error('Invalid native TestNG method');
    if (item.caseName !== undefined) item.caseName = safe(item.caseName).replace(/[\r\n\t]/g, ' ');
    if (item.message !== undefined) item.message = safe(item.message);
    if (item.stacktrace !== undefined) item.stacktrace = safe(item.stacktrace);
  }
  for (const item of cases)
    for (const event of caseEvents([item], identity))
      yield { ...event, timestampSource: 'case', evidenceAvailability: 'unavailable' };
}
