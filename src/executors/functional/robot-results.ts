import { XMLParser, XMLValidator } from 'fast-xml-parser';
import type { FunctionalCase } from './readers.js';

export interface RobotKeyword {
  label: string;
  status: 'passed' | 'failed' | 'skipped' | 'not-run';
  timestampMs?: number;
  elapsedMs: number | null;
  message?: string;
  assertion?: boolean;
}

type Node = {
  ':@'?: Record<string, string>; '#text'?: string; robot?: Node[]; suite?: Node[]; test?: Node[];
  kw?: Node[]; msg?: Node[]; status?: Node[]; for?: Node[]; iter?: Node[]; if?: Node[]; try?: Node[];
  branch?: Node[]; while?: Node[]; group?: Node[];
};
const textOf = (nodes: Node[]) => nodes.map(node => node['#text'] ?? '').join('');

function instant(value?: string): number | undefined {
  if (!value || value === 'N/A') return;
  const iso = value.replace(/^(\d{4})(\d\d)(\d\d) /, '$1-$2-$3T');
  const ms = Date.parse(iso);
  if (!Number.isSafeInteger(ms) || ms < 0) throw new Error('Invalid Robot timestamp');
  return ms;
}

function readStatus(body: Node[]): Omit<RobotKeyword, 'label'> {
  const node = body.find(child => child.status);
  const fields = node?.[':@'];
  const states = {PASS:'passed', FAIL:'failed', SKIP:'skipped', 'NOT RUN':'not-run'} as const;
  const raw = fields?.status;
  if (!raw || !Object.hasOwn(states, raw)) throw new Error('Invalid Robot status');
  const timestampMs = instant(fields.start ?? fields.starttime);
  const end = instant(fields.endtime);
  const elapsedMs = fields.elapsed !== undefined ? Number(fields.elapsed) * 1000 :
    timestampMs !== undefined && end !== undefined ? end - timestampMs : null;
  if (elapsedMs !== null && (!Number.isFinite(elapsedMs) || elapsedMs < 0 || fields.elapsed === '')) throw new Error('Invalid Robot elapsed time');
  const message = textOf(node!.status!);
  return {status:states[raw as keyof typeof states], timestampMs, elapsedMs, ...(message && {message})};
}

// Robot's xUnit reporter marks every test failure AssertionError. Its native DEBUG
// traceback identifies the actual final exception immediately after the failure message.
function hasAssertion(body: Node[], message: string): boolean {
  const messages = body.filter(item => item.msg);
  return messages.some((item, index) => {
    const previous = messages[index - 1];
    if (item[':@']?.level !== 'DEBUG' || previous?.[':@']?.level !== 'FAIL' || textOf(previous.msg!) !== message) return false;
    const trace = textOf(item.msg!);
    return trace.startsWith('Traceback (most recent call last):') &&
      (trace.endsWith('\nAssertionError: ' + message) || (!message && trace.endsWith('\nAssertionError')));
  });
}

function collectKeywords(body: Node[], path: string[], steps: RobotKeyword[]): Omit<RobotKeyword,'label'>[] {
  const failures: Omit<RobotKeyword,'label'>[] = [];
  for (const node of body) {
    // Flow-control containers can hold executed and unexecuted keyword branches.
    const children = node.kw ?? node.for ?? node.iter ?? node.if ?? node.try ?? node.branch ?? node.while ?? node.group;
    if (!children) continue;
    const status = readStatus(children);
    const name = node[':@']?.name;
    if (node.kw && !name) throw new Error('Missing Robot keyword name');
    const names = node.kw ? [...path, name!] : path;
    const step = {...status,label:names.join(' > ')};
    if (node.kw) steps.push(step);
    const nested = collectKeywords(children, names, steps);
    if (step.status === 'failed') {
      const matching = nested.filter(child => child.message === step.message);
      step.assertion = hasAssertion(children, step.message ?? '') || (matching.length > 0 && matching.every(child => child.assertion));
      failures.push(step);
    }
  }
  return failures;
}

export function readRobotCases(xml: string): FunctionalCase[] {
  if (XMLValidator.validate(xml) !== true) throw new Error('Invalid Robot XML');
  const document: Node[] = new XMLParser({ignoreAttributes:false,attributeNamePrefix:'',preserveOrder:true,parseTagValue:false}).parse(xml);
  const robot = document.find(node => node.robot)?.robot;
  if (!robot?.some(node => node.suite)) throw new Error('Missing Robot suite');
  const cases: FunctionalCase[] = [];
  function visit(body: Node[], suites: string[]): void {
    for (const node of body) {
      if (!node.suite && !node.test) continue;
      const name = node[':@']?.name;
      if (!name) throw new Error('Missing Robot suite or test name');
      if (node.suite) { visit(node.suite, [...suites, name]); continue; }
      const result = readStatus(node.test!);
      if (result.timestampMs === undefined) throw new Error('Missing Robot test start time');
      const steps: RobotKeyword[] = [];
      const failures = collectKeywords(node.test!, [], steps).filter(child => child.message === result.message);
      const assertion = failures.length > 0 && failures.every(child => child.assertion);
      cases.push({label:suites.join('.') + '::' + name,status:result.status === 'not-run' ? 'skipped' : result.status,
        timestampMs:result.timestampMs,elapsedMs:result.elapsedMs,message:result.message,
        ...(result.status === 'failed' && {failureKind:assertion ? 'assertion' : 'unknown'}),steps});
    }
  }
  visit(robot, []);
  return cases;
}
