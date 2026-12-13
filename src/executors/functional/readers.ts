import {playwrightMeasurements,type PlaywrightOptions} from './playwright-options.js';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { applyWdioAttempt, type WdioAttempts } from './wdio.js';
import type { RobotKeyword } from './robot-results.js';
import type { SampleEvent } from '@maxoperf/miniperf-sdk';
import {redactResultText} from '../../ldjson.js';
import { networkAttachment, normalizeNavigation, type NavigationMetrics } from './playwright-metrics.js';
export type FunctionalCase = NavigationMetrics & { verdictCode?: '200'|'500'; label: string; status: 'passed' | 'failed' | 'skipped' | 'broken' | 'unknown'; timestampMs: number; elapsedMs: number | null; message?: string; caseName?:string; stacktrace?:string; failureKind?: 'assertion' | 'error-code' | 'unknown'; steps?: ({label:string; elapsedMs:number; failed:boolean} | RobotKeyword)[] };
export type FunctionalIdentity = { scenarioId: string; scenarioRef?: string; executor: string };
const array = (x: any): any[] => x === undefined ? [] : Array.isArray(x) ? x : [x];
export function readJUnitCases(text: string, wdioAttempts?: WdioAttempts): FunctionalCase[] {
  if (XMLValidator.validate(text) !== true) throw new Error('Invalid JUnit XML');
  const root = new XMLParser({ignoreAttributes:false,attributeNamePrefix:'@_',parseAttributeValue:false}).parse(text);
  if (!root.testsuites && !root.testsuite) throw new Error('Missing JUnit test suite');
  const cases: FunctionalCase[] = [];
  const visit = (suite: any, inherited: number) => {
    const parsed = Date.parse(suite['@_timestamp'] ?? '');
    const timestamp = Number.isFinite(parsed) ? parsed : inherited;
    for (const item of array(suite.testcase)) {
      const status = item.error !== undefined ? 'broken' : item.failure !== undefined ? 'failed' : item.skipped !== undefined ? 'skipped' : 'passed';
      const detail = item.error ?? item.failure ?? item.skipped;
      const seconds = item['@_time'] === undefined ? null : Number(item['@_time']);
      if ((seconds !== null && (!Number.isFinite(seconds) || seconds < 0)) || !item['@_name']) throw new Error('Invalid JUnit case');
      const caseName=[item['@_classname'],item['@_name']].filter(Boolean).join('.');
      const trace=typeof detail==='string' ? detail : detail?.['#text'];
      const assertion = wdioAttempts ? ['AssertionError','JestAssertionError'].includes(detail?.['@_type']) :
        /(?:AssertionError|assertion|\bassert\b|\bassert\.)/i.test(JSON.stringify(detail));
      const row: FunctionalCase = { caseName, ...(typeof trace==='string' && trace && status!=='skipped' && {stacktrace:trace}), label: [item['@_classname'], item['@_name']].filter(Boolean).join('::'), status, timestampMs: timestamp, elapsedMs: seconds === null ? null : seconds * 1000, ...(status === 'failed' ? {failureKind: assertion ? 'assertion' as const : 'unknown' as const} : status === 'broken' ? {failureKind:'unknown' as const} : {}), ...(detail && typeof detail === 'object' && detail['@_message'] ? {message:String(detail['@_message'])} : {}) };
      if (wdioAttempts) applyWdioAttempt(array(item.properties?.property),row,wdioAttempts);
      cases.push(row);
    }
    for (const child of array(suite.testsuite)) visit(child, timestamp);
  };
  for (const suite of array(root.testsuites?.testsuite ?? root.testsuite)) visit(suite, Date.now());
  return cases;
}
export function readPlaywrightCases(text: string,options?:PlaywrightOptions) {
  const report = JSON.parse(text), cases: FunctionalCase[] = [], traces: {path:string;label:string}[] = [];
  if (!Array.isArray(report.suites)) throw new Error('Invalid Playwright result report');
  let attempts=0, failed=false, complete=!report.errors?.length;
  const visit = (node: any) => {
    for (const spec of node.specs ?? []) for (const test of spec.tests ?? []) {
      const results=options?.explicit ? test.results : [test.results?.at(-1)];
      if(!Array.isArray(results)||!results.length)throw Error('Missing Playwright attempts');
      for(const last of results){
        const raw = last?.status ?? test.status;
        if(options?.explicit && (!last || !['passed','failed','skipped','timedOut','interrupted'].includes(raw) ||
          typeof spec.title!=='string'||!Number.isFinite(Date.parse(last.startTime))||!Number.isFinite(last.duration)||last.duration<0))
          throw Error('Invalid Playwright attempt');
        attempts++;
        if((raw==='failed'||raw==='timedOut')&&test.expectedStatus!=='failed')failed=true;
        if(raw==='interrupted'||(raw==='passed'&&test.expectedStatus==='failed'))complete=false;
        const status = raw === 'passed' ? 'passed' : raw === 'skipped' || test.expectedStatus === 'skipped' ? 'skipped' : raw === 'failed' ? 'failed' : 'broken';
        for (const attachment of last?.attachments ?? []) if (attachment.name === 'trace' && typeof attachment.path === 'string') traces.push({path:attachment.path,label:spec.title});
        const parsed = Date.parse(last?.startTime ?? '');
        const steps: {label:string; elapsedMs:number; failed:boolean}[] = [];
        const visitSteps = (children:any[], prefix:string) => { for (const step of children) { const label=prefix ? `${prefix} > ${step.title}` : step.title; if (typeof step.title !== 'string') throw new Error('Invalid Playwright step title'); if (typeof step.duration === 'number' && Number.isFinite(step.duration) && step.duration >= 0) steps.push({label,elapsedMs:step.duration,failed:!!step.error}); if (Array.isArray(step.steps)) visitSteps(step.steps,label); } };
        if (!options?.explicit && Array.isArray(last?.steps)) visitSteps(last.steps,'');
        const receipt = last?.attachments?.find((item: any) => item.name === networkAttachment && typeof item.body === 'string');
        let metrics: NavigationMetrics & {verdictCode?: '200'|'500'} = {};
        if (receipt) {
          const data = JSON.parse(Buffer.from(receipt.body, 'base64').toString('utf8'));
          metrics = normalizeNavigation({status:typeof data.responseCode === 'string' ? Number(data.responseCode) : null,
            connectTime:data.connectMs, latency:data.latencyMs, byteCount:data.bytes});
          if (!metrics.responseCode && (data.verdictCode === '200' || data.verdictCode === '500')) metrics.verdictCode = data.verdictCode;
        }
        const whole:FunctionalCase={...metrics,label:spec.title,status,timestampMs:Number.isFinite(parsed)?parsed:Date.now(),elapsedMs:typeof last?.duration === 'number' ? last.duration : null,message:last?.error?.message,stacktrace:last?.error?.stack,...(status === 'failed' ? {failureKind: /(?:expect\(|AssertionError|assertion)/i.test(last?.error?.message ?? '') ? 'assertion' as const : 'unknown' as const} : status === 'broken' ? {failureKind:'unknown' as const} : {}),steps};
        if(options?.explicit){
          const measured=playwrightMeasurements(last,whole,options);
          if((raw==='failed'||raw==='timedOut')&&!measured.length)complete=false;
          cases.push(...measured);
        }
        else cases.push(whole);
      }
    }
    for (const child of node.suites ?? []) visit(child);
  };
  for (const suite of report.suites) visit(suite);
  return {cases,traces,attempts,completed:complete&&failed};
}
export function readNewmanCase(item:any, runStarted:number):FunctionalCase {
  const failures = (item.assertions ?? []).filter((entry:any) => entry.error);
  const runtime = item.requestError ?? item.error ?? item.prerequestScript?.[0]?.error ?? item.testScript?.[0]?.error;
  const receipt = item.miniperfRequest;
  const timestampMs = receipt && receipt.id === item.cursor?.httpRequestId && Number.isSafeInteger(receipt.timestamp)
    ? receipt.timestamp : runStarted;
  const status = runtime ? 'broken' : failures.length ? 'failed' : 'passed';
  return {label:item.item?.name ?? 'request',status,timestampMs,
    elapsedMs:item.response?.responseTime ?? null,responseCode:item.response?.code === undefined ? undefined : String(item.response.code),
    ...(status !== 'passed' && {failureKind:!runtime && failures.every((entry:any) => entry.error?.name === 'AssertionError') ? 'assertion' : 'unknown'}),
    stacktrace:runtime?.stack ?? failures[0]?.error?.stack, message:runtime?.message ?? failures[0]?.error?.message};
}
export function caseEvents(cases: FunctionalCase[], identity: FunctionalIdentity): SampleEvent[] {
  return cases.flatMap(item => {
    if (item.failureKind === 'error-code' && (!item.responseCode || item.status !== 'failed')) throw new Error('Error-code outcome requires an observed response code');
    const common = { timestamp:item.timestampMs, timestampMs:item.timestampMs, ...identity, label:item.label };
    const trace=typeof item.stacktrace==='string' ? redactResultText(item.stacktrace) : '';
    const sample: SampleEvent = {kind:'functional-case',...common,status:item.status,elapsedMs:item.elapsedMs,...(identity.executor === 'robot' && item.steps && {steps:item.steps}),...(item.message ? {message:item.message} : {}),
      ...(item.caseName && {caseName:item.caseName}), ...(trace && {stacktrace:trace.length>16384 ? trace.slice(0,16384)+'\n[stacktrace truncated]' : trace})};
    const events: SampleEvent[] = [sample];
    if (item.status !== 'skipped') {
      const unknown = item.status === 'broken' || item.status === 'unknown' || (item.status === 'failed' && (item.failureKind === undefined || item.failureKind === 'unknown'));
      const outcome = item.status === 'passed' ? 'passed' : item.failureKind === 'error-code' ? 'failed_error_code' : 'failed_assertion';
      events.push({
        kind:unknown ? 'replay-unclassified' : 'observation', ...common, sampleKind:'transaction',
        ...(item.verdictCode && {verdictCode:item.verdictCode}),
        ...(item.bytes !== undefined && {bytes:item.bytes}),
        ...(item.connectMs !== undefined && {connectMs:item.connectMs}),
        ...(item.latencyMs !== undefined && {latencyMs:item.latencyMs}),
        ...(item.responseCode !== undefined && {responseCode:item.responseCode}),
        ...(!unknown && item.status === 'failed' && item.message && {error:{code:item.responseCode ?? '',message:item.message}}),
        outcome:unknown ? 'unclassified' : outcome,
        ...(unknown && item.status !== 'unknown' && {failureObserved:true}), elapsedMs:item.elapsedMs,
      });
    }
    for (const step of item.steps ?? []) {
      if ('failed' in step) {
        events.push({kind:'observation',...common,sampleKind:'step',stepLabel:step.label,outcome:step.failed ? 'failed_error_code' : 'passed',elapsedMs:step.elapsedMs});
      } else if (step.timestampMs !== undefined && (step.status === 'passed' || step.status === 'failed')) {
        const unknown = step.status === 'failed' && !step.assertion;
        events.push({...common,timestamp:step.timestampMs,timestampMs:step.timestampMs,sampleKind:'step',stepLabel:step.label,elapsedMs:step.elapsedMs,
          kind:unknown ? 'replay-unclassified' : 'observation',outcome:unknown ? 'unclassified' : step.assertion ? 'failed_assertion' : 'passed',
          ...(unknown && {failureObserved:true})});
      }
    }
    return events;
  });
}
export function parseFunctionalReport(format:'junit-xml'|'playwright-json', text:string, identity:FunctionalIdentity): SampleEvent[] {
  return caseEvents(format === 'junit-xml' ? readJUnitCases(text) : readPlaywrightCases(text).cases, identity);
}
export function readTrxCases(text: string): FunctionalCase[] {
  if (XMLValidator.validate(text) !== true) throw new Error('Invalid TRX XML');
  const root = new XMLParser({ignoreAttributes:false,attributeNamePrefix:'@_',parseAttributeValue:false}).parse(text)?.TestRun;
  if (!root || !root.Results) throw new Error('Missing TRX results');
  const definitions = new Map<string,string>();
  for (const test of array(root.TestDefinitions?.UnitTest)) definitions.set(test['@_id'], [test.TestMethod?.['@_className'],test['@_name']].filter(Boolean).join('::'));
  return array(root.Results.UnitTestResult).map(item => {
    const raw = item['@_outcome'];
    const status = raw === 'Passed' ? 'passed' : raw === 'NotExecuted' ? 'skipped' : raw === 'Failed' ? 'failed' : 'broken';
    const match = item['@_duration'] === undefined ? null : /^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/.exec(item['@_duration']);
    if ((item['@_duration'] !== undefined && !match) || !item['@_testName']) throw new Error('Invalid TRX case');
    const elapsedMs = match ? (Number(match[1])*3600 + Number(match[2])*60 + Number(match[3]))*1000 : null;
    const date = Date.parse(item['@_startTime'] ?? '');
    return { label: definitions.get(item['@_testId']) ?? item['@_testName'], status, timestampMs: Number.isFinite(date)?date:Date.now(), elapsedMs, ...(status === 'failed' ? {failureKind: /(?:AssertionError|assertion|\bassert\b|\bassert\.)/i.test(JSON.stringify(item.Output?.ErrorInfo ?? '')) ? 'assertion' as const : 'unknown' as const} : status === 'broken' ? {failureKind:'unknown' as const} : {}), ...(typeof item.Output?.ErrorInfo?.StackTrace==='string' && {stacktrace:item.Output.ErrorInfo.StackTrace}), ...(item.Output?.ErrorInfo?.Message ? {message:String(item.Output.ErrorInfo.Message)} : {}) };
  });
}
