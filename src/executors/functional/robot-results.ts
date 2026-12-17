import { stripVTControlCharacters } from 'node:util';
import { redactEvidenceText } from '../../evidence.js';
import { redactResultText } from '../../ldjson.js';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { z } from 'zod';
import type { FunctionalCase } from './readers.js';

export interface RobotKeyword {
  label: string;
  status: 'passed' | 'failed' | 'skipped' | 'not-run';
  timestampMs?: number;
  timestampZone?: string;
  elapsedMs: number | null;
  message?: string;
  assertion?: boolean;
}

type Node = {
  ':@'?: Record<string, string>; '#text'?: string; robot?: Node[]; suite?: Node[]; test?: Node[];
  kw?: Node[]; msg?: Node[]; status?: Node[]; for?: Node[]; iter?: Node[]; if?: Node[]; try?: Node[];
  statistics?: Node[]; total?: Node[]; stat?: Node[]; errors?: Node[];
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

export class RobotClockError extends Error {}

const reportTime = z.iso.datetime({ offset:true, local:true });
function reportClock() {
  let formatter: Intl.DateTimeFormat | undefined;
  const zone = process.env.TZ;
  // Probe offsets on either side of the wall clock, then require exactly one
  // instant to round-trip. Date.parse alone silently chooses a side of a fold.
  function offset(ms:number) {
    if (!formatter) {
      try {
        if (!zone) throw Error();
        formatter = new Intl.DateTimeFormat('en-US', {timeZone:zone, timeZoneName:'longOffset'});
      } catch {
        throw new RobotClockError('Set TZ to the source time zone (e.g. TZ=UTC) for Robot timestamps without offsets');
      }
    }
    const value = formatter.formatToParts(ms).find(p => p.type === 'timeZoneName')?.value;
    if (value === 'GMT') return 0;
    const match = /^GMT([+-])(\d\d):(\d\d)$/.exec(value ?? '');
    if (!match) throw Error('Invalid Robot zone');
    return (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3])) * 60000;
  }
  return (value?:string) => {
    if (value === undefined || value === 'N/A') return {};
    const iso = value.replace(/^(\d{4})(\d\d)(\d\d) /, '$1-$2-$3T');
    if (!reportTime.safeParse(iso).success) throw Error('Invalid Robot timestamp');
    const suffix = /(Z|[+-]\d\d:\d\d)$/.exec(iso)?.[0];
    if (suffix) return {timestampMs:instant(iso),timestampZone:suffix};
    const wall = Date.parse(iso + 'Z');
    const offsets = new Set([offset(wall - 86400000),offset(wall + 86400000)]);
    const matches = [...offsets].filter(delta => offset(wall - delta) === delta);
    if (matches.length !== 1)
      throw new RobotClockError('Ambiguous or nonexistent Robot local timestamp. Supply an explicit UTC offset.');
    const timestampMs = wall - matches[0];
    if (!Number.isSafeInteger(timestampMs) || timestampMs < 0) throw Error('Invalid Robot timestamp');
    return {timestampMs,timestampZone:zone};
  };
}

type Clock = ReturnType<typeof reportClock>;

function readStatus(body: Node[], clock?: Clock): Omit<RobotKeyword, 'label'> {
  const node = body.find(child => child.status);
  const fields = node?.[':@'];
  const states = {PASS:'passed', FAIL:'failed', SKIP:'skipped', 'NOT RUN':'not-run'} as const;
  const raw = fields?.status;
  if (!raw || !Object.hasOwn(states, raw)) throw new Error('Invalid Robot status');
  if (clock && (body.filter(child => child.status).length !== 1 ||
      node!.status!.some(child => child['#text'] === undefined) ||
      ((fields.start !== undefined || fields.elapsed !== undefined) &&
       (fields.starttime !== undefined || fields.endtime !== undefined)) ||
      (fields.elapsed !== undefined && !/^\d+(?:\.\d+)?$/.test(fields.elapsed))))
    throw Error('Invalid Robot status fields');
  const start = fields.start ?? fields.starttime;
  const timing = clock ? clock(start) : {timestampMs:instant(start)};
  const timestampMs = timing.timestampMs;
  const end = clock ? clock(fields.endtime).timestampMs : instant(fields.endtime);
  const elapsedMs = fields.elapsed !== undefined ? Number(fields.elapsed) * 1000 :
    timestampMs !== undefined && end !== undefined ? end - timestampMs : null;
  if (elapsedMs !== null && (!Number.isFinite(elapsedMs) || (clock && elapsedMs > Number.MAX_SAFE_INTEGER) || elapsedMs < 0 || fields.elapsed === '')) throw new Error('Invalid Robot elapsed time');
  const message = textOf(node!.status!);
  return {status:states[raw as keyof typeof states], ...timing, elapsedMs, ...(message && {message})};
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

function collectKeywords(body: Node[], path: string[], steps: RobotKeyword[], clock?: Clock): Omit<RobotKeyword,'label'>[] {
  const failures: Omit<RobotKeyword,'label'>[] = [];
  for (const node of body) {
    // Flow-control containers can hold executed and unexecuted keyword branches.
    const children = node.kw ?? node.for ?? node.iter ?? node.if ?? node.try ?? node.branch ?? node.while ?? node.group;
    if (!children) continue;
    const status = readStatus(children, clock);
    const name = node[':@']?.name;
    if (node.kw && (!name || (clock && !name.trim()))) throw new Error('Missing Robot keyword name');
    const names = node.kw ? [...path, name!] : path;
    const step = {...status,label:names.join(' > ')};
    if (clock && step.label.length > 8192) throw Error('Invalid Robot keyword path');
    if (node.kw) steps.push(step);
    const nested = collectKeywords(children, names, steps, clock);
    if (step.status === 'failed') {
      const matching = nested.filter(child => child.message === step.message);
      step.assertion = hasAssertion(children, step.message ?? '') || (matching.length > 0 && matching.every(child => child.assertion));
      failures.push(step);
    }
  }
  return failures;
}

function safeMessage(message: string) {
  return redactResultText(redactEvidenceText(stripVTControlCharacters(message)))
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, ' ');
}

type RobotCase = Omit<FunctionalCase, 'steps'> & {timestampZone?:string; steps:RobotKeyword[]};

function validateDocument(document:Node[], robot:Node[]) {
  const root = document.find(node => node.robot)!;
  const version = root[':@']?.schemaversion;
  if (document.filter(node => !('?xml' in node)).length !== 1 ||
      (version !== undefined && version !== '4' && version !== '5') ||
      robot.filter(node => node.suite).length !== 1 ||
      robot.some(node => !node.suite && !node.statistics && !node.errors) ||
      robot.some(node => node.errors?.some(child => child[':@']?.level === 'ERROR')))
    throw Error('Invalid Robot document');
  let tests = 0;
  let labelBudget = 32 * 1024 * 1024;
  const ids = new Set<string>();
  function walk(nodes:Node[], parent:string, depth:number, pathSize:number) {
    if (depth > 64) throw Error('Robot nesting limit exceeded');
    for (const node of nodes) {
      if (node.test) {
        const id = node[':@']?.id;
        if (parent !== 'suite' || (id !== undefined && (!id.trim() || ids.has(id))))
          throw Error('Invalid Robot test');
        if (id !== undefined) ids.add(id);
        tests++;
      }
      // A repeated keyword can expand one long parent name thousands of times.
      const size = pathSize + (node.suite || node.kw || node.test ? (node[':@']?.name?.length ?? 0) + 3 : 0);
      if (node.test || node.kw) labelBudget -= size;
      if (labelBudget < 0) throw Error('Robot label budget exceeded');
      for (const [key, children] of Object.entries(node)) {
        if (Array.isArray(children)) walk(children, key, depth + 1, node.test ? 0 : size);
      }
    }
  }
  walk(robot, 'robot', 0, 0);
  return tests;
}

function checkTotals(robot:Node[], cases:RobotCase[]) {
  const statistics = robot.filter(node => node.statistics);
  if (!statistics.length) return;
  const totals = statistics[0].statistics!.filter(node => node.total);
  const rows = totals[0]?.total?.filter(node => node.stat);
  if (statistics.length !== 1 || totals.length !== 1 || rows?.length !== 1)
    throw Error('Invalid Robot statistics');
  const fields = rows[0][':@'];
  for (const [key, status] of Object.entries({pass:'passed', fail:'failed', skip:'skipped'})) {
    if (fields?.[key] !== String(cases.filter(c => c.status === status).length))
      throw Error('Inconsistent Robot statistics');
  }
}

export function readRobotCases(xml: string, external = false): RobotCase[] {
  if (external && /<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) throw Error('Unsupported Robot declarations');
  if (XMLValidator.validate(xml) !== true) throw new Error('Invalid Robot XML');
  const document: Node[] = new XMLParser({ignoreAttributes:false,htmlEntities:true,attributeNamePrefix:'',preserveOrder:true,parseTagValue:false}).parse(xml);
  const robot = document.find(node => node.robot)?.robot;
  if (!robot?.some(node => node.suite)) throw new Error('Missing Robot suite');
  const clock = external ? reportClock() : undefined;
  const expected = external ? validateDocument(document, robot) : undefined;
  const cases: RobotCase[] = [];
  function visit(body: Node[], suites: string[]): void {
    for (const node of body) {
      if (!node.suite && !node.test) continue;
      const name = node[':@']?.name;
      if (!name || (external && (!name.trim() || suites.join('.').length + name.length > 8192)))
        throw new Error('Missing or invalid Robot suite or test name');
      if (node.suite) {
        const first = cases.length;
        visit(node.suite, [...suites, name]);
        if (clock && node.suite.some(child => child.status)) {
          const status = readStatus(node.suite, clock).status;
          const items = cases.slice(first);
          const expected = items.some(item => item.status === 'failed') ? 'failed' :
            items.some(item => item.status === 'passed') ? 'passed' : 'skipped';
          if (status !== expected) throw Error('Inconsistent Robot suite status');
        }
        continue;
      }
      const result = readStatus(node.test!, clock);
      if (result.timestampMs === undefined) throw new Error('Missing Robot test start time');
      const steps: RobotKeyword[] = [];
      const failures = collectKeywords(node.test!, [], steps, clock).filter(child => child.message === result.message);
      const assertion = failures.length > 0 && failures.every(child => child.assertion);
      // Match the native traceback against the complete text before splitting
      // the listener summary from the details or applying redaction.
      for (const step of steps) if (step.message) step.message = safeMessage(step.message);
      const message = result.message && safeMessage(result.message);
      const multiline = result.status === 'failed' && message?.includes('\n');
      cases.push({label:suites.join('.') + '::' + name,status:result.status === 'not-run' ? 'skipped' : result.status,
        ...(external && {timestampZone:result.timestampZone}),
        timestampMs:result.timestampMs,elapsedMs:result.elapsedMs,
        ...(multiline ? {message:message!.split(/\r?\n/,1)[0],stacktrace:message} : {message}),
        ...(result.status === 'failed' && {failureKind:assertion ? 'assertion' : 'unknown'}),steps});
    }
  }
  visit(robot, []);
  if (external) {
    if (!cases.length || expected !== cases.length) throw Error('Incomplete Robot cases');
    checkTotals(robot, cases);
  }
  return cases;
}
