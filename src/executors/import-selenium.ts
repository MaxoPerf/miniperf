import type { SampleEvent } from '@maxoperf/miniperf-sdk';
import { caseEvents } from './functional/readers.js';
import { parseSeleniumTransactions } from './functional/selenium-results.js';

/** One generated Selenium transactions.ldjson. HTTP exchanges live in a separate file. */
export function* importSelenium(data: Buffer, id: string, ref?: string, first = 0): Iterable<SampleEvent> {
  const identity = {scenarioId: id, ...(ref !== undefined && {scenarioRef: ref}), executor: 'selenium'};
  for (const transaction of parseSeleniumTransactions(data, undefined, first)) {
    for (const event of caseEvents([transaction], identity)) {
      yield {...event, timestampSource: 'case', evidenceAvailability: 'unavailable'};
    }
  }
}
