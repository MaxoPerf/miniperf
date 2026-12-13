import { stripVTControlCharacters } from 'node:util';
import type { SampleEvent } from '@maxoperf/miniperf-sdk';
import { redactEvidenceText } from '../evidence.js';
import { redactResultText } from '../ldjson.js';
import { caseEvents } from './functional/readers.js';
import { readRobotCases, RobotClockError } from './functional/robot-results.js';

function safe(text:string) {
  return redactResultText(redactEvidenceText(stripVTControlCharacters(text)))
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, ' ');
}

/** Decode the complete native output before exposing any case. Never open
 * source paths or run keywords found in the report. */
export function* importRobot(data:Buffer, id:string, ref?:string): Iterable<SampleEvent> {
  if (data.length > 16 * 1024 * 1024) throw Error('Robot report exceeds 16 MiB');
  const identity = {executor:'robot', scenarioId:id, ...(ref !== undefined && {scenarioRef:ref})};
  let cases;
  try {
    cases = readRobotCases(new TextDecoder('utf-8', {fatal:true}).decode(data), true);
    for (const item of cases) {
      // The functional event also retains skipped and unexecuted keywords.
      for (const row of [item, ...item.steps]) {
        row.label = safe(row.label);
        if (!row.label.trim()) throw Error();
        if (row.message !== undefined) row.message = safe(row.message);
      }
    }
  } catch (error) {
    if (error instanceof RobotClockError) throw error;
    throw Error('Invalid or incomplete Robot output.xml report');
  }
  for (const item of cases) {
    const measured = item.steps.filter(step => step.timestampMs !== undefined &&
      (step.status === 'passed' || step.status === 'failed'));
    let index = 0;
    for (const event of caseEvents([item], identity)) {
      const keyword = event.sampleKind === 'step';
      const timestampZone = keyword ? measured[index++].timestampZone : item.timestampZone;
      yield {...event, timestampSource:keyword ? 'keyword' : 'case', timestampZone, evidenceAvailability:'unavailable'};
    }
  }
}
