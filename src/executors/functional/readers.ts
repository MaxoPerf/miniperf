import { stripVTControlCharacters } from 'node:util';
import { redactEvidenceText } from '../../evidence.js';
import {parseStrictJson} from '../../journey/strict-json.js';
import {playwrightMeasurements,type PlaywrightOptions} from './playwright-options.js';
import {z} from 'zod';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { applyWdioAttempt, type WdioAttempts } from './wdio.js';
import type { RobotKeyword } from './robot-results.js';
import type { SampleEvent } from '@maxoperf/miniperf-sdk';
import {redactResultText} from '../../ldjson.js';
import {platformResults,redact,redactValues} from '../../result-profile.js';
import { networkAttachment, normalizeNavigation, type NavigationMetrics } from './playwright-metrics.js';
/** `timestampAtEnd`: the time is when the case ended. Without it, the time is a start. */
export type FunctionalCase = NavigationMetrics & { timestampAtEnd?: true; timestampSource?: 'case'|'suite'; verdictCode?: '200'|'500'; label: string; status: 'passed' | 'failed' | 'skipped' | 'broken' | 'unknown'; timestampMs: number; elapsedMs: number | null; message?: string; caseName?:string; stacktrace?:string; failureKind?: 'assertion' | 'error-code' | 'unknown'; steps?: ({label:string; elapsedMs:number|null; failed:boolean} | RobotKeyword)[]; rows?: FunctionalRow[] };
export type FunctionalRow = { timeStamp: number; elapsed: number; Latency: number; label: string; bytes: number; responseCode: string; responseMessage: string; allThreads: number; success: 'true' | 'false' };
export type FunctionalIdentity = { scenarioId: string; scenarioRef?: string; executor: string };
const array = (x: any): any[] => x === undefined ? [] : Array.isArray(x) ? x : [x];
// Live reporters may anchor missing times to the active run. An imported file
// has no such clock, and a zone-less date depends on the importing machine.
const reportTime=z.iso.datetime({offset:true});
export class MissingReportTime extends Error {}
function observedTime(value:unknown){
  const parsed=reportTime.safeParse(value);
  if(!parsed.success)throw new MissingReportTime();
  const time=Date.parse(parsed.data);
  if(!Number.isFinite(time)||time<0)throw new MissingReportTime();
  return time;
}
export function readJUnitCases(text: string, wdioAttempts?: WdioAttempts, external=false, matchLocalSuites=false): FunctionalCase[] {
  if(external && /<!\s*(?:DOCTYPE|ENTITY)\b/i.test(text))throw Error('Unsupported JUnit declarations');
  if (XMLValidator.validate(text) !== true) throw new Error('Invalid JUnit XML');
  const root = new XMLParser({ignoreAttributes:false,htmlEntities:true,attributeNamePrefix:'@_',parseAttributeValue:false,parseTagValue:!external}).parse(text);
  if (!root.testsuites && !root.testsuite) throw new Error('Missing JUnit test suite');
  const cases: FunctionalCase[] = [];
  if(external&&(Array.isArray(root.testsuites)||Array.isArray(root.testsuite)||(root.testsuites&&root.testsuite)))
    throw Error('Multiple JUnit roots');
  const visit = (suite: any, inherited: number|undefined, depth=0) => {
    const first=cases.length;
    if(external&&depth>64)throw Error('JUnit nesting limit exceeded');
    const value=suite['@_timestamp'];
    let timestamp = inherited;
    if (external && value!==undefined) {
      // Older pytest writes a local suite clock. In journal reconciliation only,
      // mark it for matching without ever guessing a time zone.
      timestamp = matchLocalSuites && typeof value==='string' && reportTime.safeParse(value+'Z').success
        ? NaN : observedTime(value);
    } else if (!external) {
      const parsed = Date.parse(value ?? '');
      if (Number.isFinite(parsed)) timestamp = parsed;
    }
    for (const item of array(suite.testcase)) {
      const status = item.error !== undefined ? 'broken' : item.failure !== undefined ? 'failed' : item.skipped !== undefined ? 'skipped' : 'passed';
      const detail = item.error ?? item.failure ?? item.skipped;
      const seconds = item['@_time'] === undefined ? null : Number(item['@_time']);
      if ((seconds !== null && (!Number.isFinite(seconds) || seconds < 0)) || !item['@_name']) throw new Error('Invalid JUnit case');
      if(external && (!item['@_name'].trim() || item.testcase!==undefined || item.testsuite!==undefined ||
          (seconds!==null && (!/^\d+(?:\.\d+)?$/.test(item['@_time'])||!Number.isFinite(seconds*1000))) ||
          (item.skipped!==undefined && (item.error!==undefined||item.failure!==undefined))))
        throw Error('Invalid JUnit case');
      const caseName=[item['@_classname'],item['@_name']].filter(Boolean).join('.');
      const trace=typeof detail==='string' ? detail : detail?.['#text'];
      const assertion = wdioAttempts ? ['AssertionError','JestAssertionError'].includes(detail?.['@_type']) :
        /(?:AssertionError|assertion|\bassert\b|\bassert\.)/i.test(JSON.stringify(detail));
      const row: FunctionalCase = { caseName, ...(typeof trace==='string' && trace && status!=='skipped' && {stacktrace:trace}), label: [item['@_classname'], item['@_name']].filter(Boolean).join('::'), status, timestampMs: timestamp ?? NaN, elapsedMs: seconds === null ? null : seconds * 1000, ...(status === 'failed' ? {failureKind: assertion ? 'assertion' as const : 'unknown' as const} : status === 'broken' ? {failureKind:'unknown' as const} : {}), ...(detail && typeof detail === 'object' && detail['@_message'] ? {message:String(detail['@_message'])} : {}) };
      if(external){
        row.timestampSource=item['@_timestamp']===undefined?'suite':'case';
        if(row.timestampSource==='case')row.timestampMs=observedTime(item['@_timestamp']);
        else if(timestamp===undefined)throw new MissingReportTime();
      }
      if (wdioAttempts) applyWdioAttempt(array(item.properties?.property),row,wdioAttempts);
      cases.push(row);
    }
    for (const child of array(suite.testsuite)) visit(child, timestamp, depth+1);
    if(external){
      const total=suite['@_tests'];
      if(total!==undefined&&(!/^\d+$/.test(total)||Number(total)!==cases.length-first))
        throw Error('Incomplete JUnit results');
      // A failure counter without a corresponding failed case cannot be a pass.
      if((Number(suite['@_failures'])>0||Number(suite['@_errors'])>0)&&
          !cases.slice(first).some(item=>item.status==='failed'||item.status==='broken'))
        throw Error('Missing JUnit failures');
    }
  };
  if(external)visit(root.testsuites??root.testsuite,undefined);
  else for (const suite of array(root.testsuites?.testsuite ?? root.testsuite)) visit(suite,Date.now());
  return cases;
}
export function readPlaywrightCases(text: string,options?:PlaywrightOptions,external=false,strictJournal=false) {
  const report = strictJournal ? parseStrictJson(text) : JSON.parse(text), cases: FunctionalCase[] = [], traces: {path:string;label:string}[] = [];
  if (!Array.isArray(report.suites)) throw new Error('Invalid Playwright result report');
  let attempts=0, failed=false, complete=!report.errors?.length;
  if(external&&report.errors!==undefined&&(!Array.isArray(report.errors)||report.errors.length))
    throw Error('Playwright suite reported errors');
  const validDuration=(value:unknown)=>value==null||(typeof value==='number'&&Number.isFinite(value)&&value>=0);
  // A spec title can be shared by many projects and a parent step by many children.
  let labelBudget=16*1024*1024;
  const tests=(spec:any)=>{
    if(external&&(typeof spec.title!=='string'||!spec.title.trim()||!Array.isArray(spec.tests)||!spec.tests.length))
      throw Error('Invalid Playwright spec');
    return spec.tests??[];
  };
  const visit = (node: any,depth=0) => {
    if(external&&(depth>64||!Array.isArray(node.suites??[])||!Array.isArray(node.specs??[])))
      throw Error('Invalid Playwright suite');
    for (const spec of node.specs ?? []) for (const test of tests(spec)) {
      if(external&&(!Array.isArray(test.results)||!test.results.length))throw Error('Missing Playwright attempts');
      // A completed journal must not hide invalid clocks in earlier retries or
      // ambiguous JSON inside base64-encoded MiniPerf measurements.
      if (strictJournal) for (const attempt of test.results) {
        observedTime(attempt.startTime);
        if (!validDuration(attempt.duration)) throw Error('Invalid Playwright duration');
        for (const attachment of attempt.attachments ?? []) {
          if (attachment.name!==networkAttachment && attachment.name!=='miniperf-user-steps') continue;
          if (typeof attachment.body!=='string') throw Error('Missing Playwright measurement');
          const bytes=Buffer.from(attachment.body,'base64');
          if (bytes.toString('base64')!==attachment.body) throw Error('Invalid Playwright measurement');
          parseStrictJson(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
        }
      }
      const results=options?.explicit ? test.results : [test.results?.at(-1)];
      if(!Array.isArray(results)||!results.length)throw Error('Missing Playwright attempts');
      for(const last of results){
        const raw = last?.status ?? test.status;
        if(external&&(labelBudget-=spec.title.length)<0)throw Error('Playwright labels too large');
        if(external&&(!['passed','failed','skipped','timedOut','interrupted'].includes(last?.status)||
           !validDuration(last.duration)||!Array.isArray(last.steps??[])||!Array.isArray(last.attachments??[])||
           (test.expectedStatus==='skipped'&&raw!=='skipped')||
           (raw==='passed'&&(last.error||last.errors?.length||test.expectedStatus==='failed'||test.status==='unexpected'))))throw Error('Invalid Playwright result');
        if(options?.explicit && (!last || !['passed','failed','skipped','timedOut','interrupted'].includes(raw) ||
          typeof spec.title!=='string'||!Number.isFinite(Date.parse(last.startTime))||!Number.isFinite(last.duration)||last.duration<0))
          throw Error('Invalid Playwright attempt');
        attempts++;
        if((raw==='failed'||raw==='timedOut')&&test.expectedStatus!=='failed')failed=true;
        if(raw==='interrupted'||(raw==='passed'&&test.expectedStatus==='failed'))complete=false;
        const status = raw === 'passed' ? 'passed' : raw === 'skipped' || test.expectedStatus === 'skipped' ? 'skipped' : raw === 'failed' ? 'failed' : 'broken';
        for (const attachment of last?.attachments ?? []) if (attachment.name === 'trace' && typeof attachment.path === 'string') traces.push({path:attachment.path,label:spec.title});
        const parsed = external?observedTime(last.startTime):Date.parse(last?.startTime ?? '');
        const steps: {label:string; elapsedMs:number|null; failed:boolean}[] = [];
        const visitSteps = (children:any[], prefix:string,depth=0) => {
          for(const step of children){
            if(typeof step.title!=='string'||(external&&(!step.title.trim()||depth>64||
                !validDuration(step.duration)||!Array.isArray(step.steps??[]))))throw Error('Invalid Playwright step');
            const label=prefix ? `${prefix} > ${step.title}` : step.title;
            if(external&&(labelBudget-=label.length)<0)throw Error('Playwright step labels too large');
            if(external||(validDuration(step.duration)&&step.duration!=null))
              steps.push({label,elapsedMs:step.duration??null,failed:!!step.error});
            if(Array.isArray(step.steps))visitSteps(step.steps,label,depth+1);
          }
        };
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
        if(external)whole.timestampSource='case';
        if(options?.explicit){
          const measured=playwrightMeasurements(last,whole,options);
          if((raw==='failed'||raw==='timedOut')&&!measured.length)complete=false;
          cases.push(...measured);
        }
        else cases.push(whole);
      }
    }
    for (const child of node.suites ?? []) visit(child,depth+1);
  };
  for (const suite of report.suites) visit(suite);
  if(external&&report.stats){
    const counts=['expected','unexpected','skipped','flaky'].map(key=>report.stats[key]);
    if(report.stats.unexpected>0&&!failed)throw Error('Missing Playwright failures');
    if(counts.every(count=>count!==undefined)&&
        (!counts.every(count=>Number.isSafeInteger(count)&&count>=0)||counts.reduce((a,b)=>a+b,0)!==attempts))
      throw Error('Incomplete Playwright results');
  }
  return {errors:safeNewmanText((report.errors??[]).map((error:any)=>String(error?.message??'')).join('\n')).trim().slice(0,2000),cases,traces,attempts,completed:complete&&failed};
}
function safeNewmanText(text: string) {
  return redactResultText(redactEvidenceText(stripVTControlCharacters(text))).replace(
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g,
    ' ',
  );
}

/** Newman's JSON report repeats an item once per request its scripts send, all with the same content. */
export function newmanItems<T>(executions:T[]):T[] {
  return executions.filter((row:any,i) => !row.cursor?.ref || row.cursor.ref !== (executions[i-1] as any)?.cursor?.ref);
}
export function readNewmanCase(item:any, runStarted:number):FunctionalCase {
  const failures = (item.assertions ?? []).filter((entry:any) => entry.error);
  const runtime = item.requestError ?? item.error ?? item.prerequestScript?.[0]?.error ?? item.testScript?.[0]?.error;
  const receipt = item.miniperfRequest;
  const matched = typeof receipt?.id === 'string' && receipt.id && receipt.id === item.cursor?.httpRequestId &&
    Number.isSafeInteger(receipt.timestamp) && receipt.timestamp >= 0;
  const timestampMs = matched ? receipt.timestamp : runStarted;
  const status = runtime ? 'broken' : failures.length ? 'failed' : 'passed';
  const folder = matched && typeof receipt.folder === 'string' ? safeNewmanText(receipt.folder) : '';
  const name = safeNewmanText(item.item?.name ?? 'request');
  const label = folder && name.trim() ? folder + '/' + name : name;
  const bytes = item.response?.responseSize;
  const message = runtime?.message ?? failures[0]?.error?.message;
  const stacktrace = runtime?.stack ?? failures[0]?.error?.stack;
  return {label,status,timestampMs,...(matched && {timestampAtEnd:true as const}),
    elapsedMs:item.response?.responseTime ?? null,responseCode:item.response?.code === undefined ? undefined : String(item.response.code),
    ...(matched && Number.isSafeInteger(bytes) && bytes >= 0 && {bytes}),
    ...(status !== 'passed' && {failureKind:!runtime && failures.every((entry:any) => entry.error?.name === 'AssertionError') ? 'assertion' : 'unknown'}),
    stacktrace:typeof stacktrace === 'string' ? safeNewmanText(stacktrace) : undefined,
    message:typeof message === 'string' ? safeNewmanText(message) : undefined};
}
export function sampleOutcome(passed: boolean, code: string | undefined, message: string): 'passed' | 'failed_error_code' | 'failed_assertion' {
  if (passed) return 'passed';
  return Number(code) > 299 || message.startsWith('Embedded resource download error') || message.startsWith('Non HTTP response message') ? 'failed_error_code' : 'failed_assertion';
}
export function rowEvents(item: FunctionalCase & { rows: FunctionalRow[] }, common: Record<string, unknown>, values: readonly string[] = redactValues()): SampleEvent[] {
  return item.rows.map(row => {
    const passed = row.success === 'true';
    const message = redact(row.responseMessage || 'unknown error', values);
    return {
      kind: 'observation', ...common, timestamp: row.timeStamp, timestampMs: row.timeStamp,
      label: redact(row.label || item.label, values), sampleKind: 'transaction',
      outcome: sampleOutcome(passed, row.responseCode, message),
      elapsedMs: row.elapsed, latencyMs: row.Latency, connectMs: 0, bytes: row.bytes,
      concurrency: row.allThreads, partitionId: 'users',
      ...(row.responseCode && { responseCode: row.responseCode }),
      ...(!passed && { error: { code: row.responseCode, message } }),
    } as SampleEvent;
  });
}
function caseLabel(item: FunctionalCase, executor: string): string {
  if (executor === 'mocha') return item.caseName || item.label;
  if (['junit', 'testng', 'pytest', 'robot'].includes(executor)) {
    const at = item.label.indexOf('::');
    return at < 0 ? item.label : item.label.slice(at + 2);
  }
  return item.label;
}
function caseFailure(item: FunctionalCase, executor: string): {code: string; message: string} {
  const code = executor === 'playwright' ? (Number(item.responseCode) > 299 ? item.responseCode as string : '500')
    : item.responseCode || (['junit', 'selenium'].includes(executor) || item.failureKind === 'error-code' ? '' : '400');
  const trace = item.stacktrace;
  const message = executor === 'junit' && trace ? trace.slice(0, 4096)
    : executor === 'testng' && trace ? trace.split('\n')[0].replace(/^(?:[\w$]+\.)+(?=[\w$]+(?::|$))/, '')
    : item.message || 'unknown error';
  return {code, message};
}
export function caseEvents(cases: FunctionalCase[], identity: FunctionalIdentity): SampleEvent[] {
  const platform = platformResults(), values = redactValues();
  const text = (value: string) => redact(value, values);
  return cases.flatMap(original => {
    // Mask before anything is cut or split, so no part of a secret can stay.
    const item: FunctionalCase = !values.length ? original : {...original, label:text(original.label),
      ...(original.caseName !== undefined && {caseName:text(original.caseName)}), ...(original.message !== undefined && {message:text(original.message)}),
      ...(original.stacktrace !== undefined && {stacktrace:text(original.stacktrace)}),
      ...(original.steps && {steps:original.steps.map(step => ({...step, label:text(step.label), ...('message' in step && step.message !== undefined && {message:text(step.message)})})) as FunctionalCase['steps']})};
    if (item.failureKind === 'error-code' && (!item.responseCode || item.status !== 'failed')) throw new Error('Error-code outcome requires an observed response code');
    const plain = platform ? caseLabel(item, identity.executor) : item.label;
    const base = { timestamp:item.timestampMs, timestampMs:item.timestampMs, ...identity };
    const common = { ...base, label:item.label };
    const tx = { ...base, label:plain };
    const trace=typeof item.stacktrace==='string' ? redactResultText(item.stacktrace) : '';
    const sample: SampleEvent = {kind:'functional-case',...common,status:item.status,elapsedMs:item.elapsedMs,...(item.timestampAtEnd && {timestampAtEnd:true}),...(identity.executor === 'robot' && item.steps && {steps:item.steps}),...(item.message ? {message:item.message} : {}),
      ...(item.caseName && {caseName:item.caseName}), ...(trace && {stacktrace:trace.length>16384 ? trace.slice(0,16384)+'\n[stacktrace truncated]' : trace})};
    const events: SampleEvent[] = [sample];
    if (item.status !== 'skipped' && item.rows) events.push(...rowEvents({...item, rows:item.rows}, tx, values));
    else if (item.status !== 'skipped') {
      const failed = item.status === 'failed' || item.status === 'broken';
      const unknown = platform ? item.status === 'unknown'
        : item.status === 'broken' || item.status === 'unknown' || (item.status === 'failed' && (item.failureKind === undefined || item.failureKind === 'unknown'));
      const failure = platform && failed ? caseFailure(item, identity.executor) : undefined;
      const outcome = item.status === 'passed' ? 'passed' : item.failureKind === 'error-code' ? 'failed_error_code'
        // A failed expect is an assertion, whatever status the page had answered.
        : failure && !(identity.executor === 'playwright' && item.failureKind === 'assertion') ? sampleOutcome(false, failure.code, failure.message) : 'failed_assertion';
      events.push({
        kind:unknown ? 'replay-unclassified' : 'observation', ...tx, sampleKind:'transaction',
        ...(item.verdictCode && {verdictCode:item.verdictCode}),
        ...(item.bytes !== undefined && {bytes:item.bytes}),
        ...(item.connectMs !== undefined && {connectMs:item.connectMs}),
        ...(item.latencyMs !== undefined && {latencyMs:item.latencyMs}),
        ...(item.responseCode !== undefined && {responseCode:item.responseCode}),
        ...(failure ? {error:failure} : failed && item.message && {error:{code:item.responseCode ?? '',message:item.message}}),
        outcome:unknown ? 'unclassified' : outcome,
        ...(!platform && unknown && item.status !== 'unknown' && {failureObserved:true}), elapsedMs:item.elapsedMs,
      });
    }
    for (const step of item.steps ?? []) {
      if ('failed' in step) {
        events.push({kind:'observation',...tx,sampleKind:'step',stepLabel:step.label,outcome:step.failed ? 'failed_error_code' : 'passed',elapsedMs:step.elapsedMs});
      } else if (step.timestampMs !== undefined && (step.status === 'passed' || step.status === 'failed')) {
        const unknown = step.status === 'failed' && !step.assertion;
        events.push({...tx,timestamp:step.timestampMs,timestampMs:step.timestampMs,sampleKind:'step',stepLabel:step.label,elapsedMs:step.elapsedMs,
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
export function readTrxCases(text: string, external=false): FunctionalCase[] {
  if(external && /<!\s*(?:DOCTYPE|ENTITY)\b/i.test(text))throw Error('Unsupported TRX declarations');
  if (XMLValidator.validate(text) !== true) throw new Error('Invalid TRX XML');
  const root = new XMLParser({ignoreAttributes:false,htmlEntities:true,attributeNamePrefix:'@_',parseAttributeValue:false,parseTagValue:!external}).parse(text)?.TestRun;
  if (!root || !root.Results) throw new Error('Missing TRX results');
  const rows = array(root.Results.UnitTestResult);
  if (external) {
    const namespace = root['@_xmlns'];
    const total = root.ResultSummary?.Counters?.['@_total'];
    const executions = new Set<string>();
    for (const item of rows) {
      const id=item['@_executionId'];
      if (id===undefined) continue;
      if (!id.trim() || executions.has(id)) throw Error('Invalid TRX execution ID');
      executions.add(id);
    }
    if ((namespace !== undefined && !/^http:\/\/microsoft\.com\/schemas\/VisualStudio\/TeamTest\/(?:2006|2010)$/.test(namespace)) ||
        !rows.length || Array.isArray(root.ResultSummary) || Array.isArray(root.TestDefinitions) ||
        Object.keys(root.Results).some(key=>key!=='UnitTestResult' && !key.startsWith('@_')) ||
        (total!==undefined && (!/^\d+$/.test(total)||Number(total)!==rows.length)))
      throw Error('Unsupported or incomplete TRX results');
  }
  const definitions = new Map<string,string>();
  for (const test of array(root.TestDefinitions?.UnitTest)) {
    const id=test['@_id'];
    if(external && (!id || definitions.has(id)))throw Error('Invalid TRX test definition');
    definitions.set(id, [test.TestMethod?.['@_className'],test['@_name']].filter(Boolean).join('::'));
  }
  return rows.map(item => {
    const raw = item['@_outcome'];
    const status = raw === 'Passed' ? 'passed' : raw === 'NotExecuted' ? 'skipped' : raw === 'Failed' ? 'failed' : 'broken';
    const match = item['@_duration'] === undefined ? null : /^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/.exec(item['@_duration']);
    if ((item['@_duration'] !== undefined && !match) || !item['@_testName']) throw new Error('Invalid TRX case');
    const elapsedMs = match ? (Number(match[1])*3600 + Number(match[2])*60 + Number(match[3]))*1000 : null;
    const date = external ? observedTime(item['@_startTime']) : Date.parse(item['@_startTime'] ?? '');
    if (external && (!item['@_testName'].trim() || item.InnerResults!==undefined ||
        !['Passed','NotExecuted','Failed','Error','Timeout','Aborted','Inconclusive','NotRunnable','Disconnected','PassedButRunAborted'].includes(raw) ||
        (match && (Number(match[2])>=60 || Number(match[3])>=60 || match[3].length>10)) ||
        (elapsedMs!==null && elapsedMs>Number.MAX_SAFE_INTEGER)))
      throw Error('Invalid TRX case');
    return { ...(external && {timestampSource:'case' as const}), label: definitions.get(item['@_testId']) ?? item['@_testName'], status, timestampMs: Number.isFinite(date)?date:Date.now(), elapsedMs, ...(status === 'failed' ? {failureKind: /(?:AssertionError|assertion|\bassert\b|\bassert\.|^\{\"Message\":\"\s*Expected: .*But was: )/i.test(JSON.stringify(item.Output?.ErrorInfo ?? '')) ? 'assertion' as const : 'unknown' as const} : status === 'broken' ? {failureKind:'unknown' as const} : {}), ...(typeof item.Output?.ErrorInfo?.StackTrace==='string' && {stacktrace:item.Output.ErrorInfo.StackTrace}), ...(item.Output?.ErrorInfo?.Message ? {message:String(item.Output.ErrorInfo.Message)} : {}) };
  });
}
