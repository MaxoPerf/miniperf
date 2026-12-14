import {stripVTControlCharacters} from 'node:util';
import {parseStrictJson} from '../../journey/strict-json.js';
import {redactEvidenceText} from '../../evidence.js';
import {redactResultText} from '../../ldjson.js';
import {randomUUID} from 'node:crypto';
import { attachPlaywrightSteps, type PlaywrightOptions } from '../functional/playwright-options.js';
import { StringDecoder } from 'node:string_decoder';
import type { LifecycleContext } from '@maxoperf/miniperf-sdk';
import {
  caseEvents,
  readJUnitCases,
  readPlaywrightCases,
  type FunctionalCase,
  type FunctionalIdentity,
} from '../functional/readers.js';

// The pytest JUnit plugin owns the verdict and duration across setup, call and teardown.
// Publish its completed XML element. The session report remains authoritative for collection errors.
export const pytestReporter = `import datetime
import json
from pathlib import Path
import xml.etree.ElementTree as ET
import pytest
from _pytest.junitxml import LogXML

writer = None
position = 0
starts = {}
running = {}
peaks = {}

def pytest_sessionstart(session):
    global writer
    writer = next((p for p in session.config.pluginmanager.get_plugins() if isinstance(p, LogXML)), None)

@pytest.hookimpl(trylast=True)
def pytest_runtest_logreport(report):
    global position
    if writer is None:
        return
    key = (getattr(report, 'id', report.nodeid), getattr(report, 'node', None))
    owner = writer.node_reporters.get(key)
    if report.when == 'setup' and owner is not None:
        running[key] = owner
        for current in running.values():
            peaks[current] = max(peaks.get(current, 0), len(running))
    if owner is not None:
        starts.setdefault(owner, report.start)
    if report.when != 'teardown':
        return
    running.pop(key, None)
    active = set(writer.node_reporters.values())
    while position < len(writer.node_reporters_ordered):
        node = writer.node_reporters_ordered[position]
        if node in active:
            break
        position += 1
        case = node.to_xml()
        suite = ET.Element('testsuite', timestamp=datetime.datetime.fromtimestamp(starts.pop(node, report.start), datetime.timezone.utc).isoformat())
        suite.append(case)
        with Path(__file__).with_name('cases.ndjson').open('a', encoding='utf-8') as stream:
            stream.write(json.dumps(dict(xml=ET.tostring(suite, encoding='unicode'), concurrency=peaks.pop(node, 1))) + '\\n')
`;

// Retries may replace outcomes already observed by onTestEnd. Use the final native JSON in that mode.
export const playwrightReporter = (scoped: boolean, timed = false) => `const fs = require('node:fs');
const path = require('node:path');
${scoped ? 'const attach = ' + attachPlaywrightSteps.toString() + ';' : ''}
module.exports = class {
  onBegin(config,suite) { this.live = suite.allTests().every(test => test.retries === 0); }
  onTestEnd(test,result) {
    ${timed ? "if (result.status === 'interrupted' || (result.status === 'skipped' && result.workerIndex === -1)) return;" : ''}
    ${scoped ? 'attach(result);' : ''}
    if (!this.live) return;
    function step(s) { return {title:s.title,duration:s.duration,error:s.error,steps:s.steps.filter(x=>x.category==='test.step').map(step)}; }
    const last = {status:result.status,duration:result.duration,startTime:result.startTime.toISOString(),
      error:result.error, steps:${scoped ? '[]' : "result.steps.filter(s=>s.category==='test.step').map(step)"},
      attachments:result.attachments.filter(a=>(a.name==='miniperf-navigation-metrics' || a.name==='miniperf-user-steps') && a.body).map(a=>({name:a.name,body:a.body.toString('base64')}))};
    const report = {suites:[{specs:[{title:test.title,tests:[{expectedStatus:test.expectedStatus,results:[last]}]}]}]};
    fs.appendFileSync(path.join(__dirname,'cases.ndjson'),JSON.stringify(report)+'\\n');
  }
};
`;

// Compare the original case identities before redacting any fields for output.
function externalCase(item: FunctionalCase): FunctionalCase {
  if (!Number.isFinite(item.timestampMs) || item.timestampMs < 0)
    throw Error('Unmatched remote case requires a timestamp with a time zone');
  function safe(text:string) {
    if (typeof text!=='string') throw Error('Invalid remote case text');
    return redactResultText(redactEvidenceText(stripVTControlCharacters(text)))
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g,' ');
  }
  const label = safe(item.label);
  if (!label.trim()) throw Error('Invalid remote case label');
  return {...item, label,
    caseName:item.caseName===undefined?undefined:safe(item.caseName),
    stacktrace:item.stacktrace===undefined?undefined:safe(item.stacktrace),
    message:item.message===undefined?undefined:safe(item.message),
    steps:item.steps?.map(step=>({...step,label:safe(step.label)}))};
}

export class CaseJournal {
  private readonly partitionId=randomUUID();
  private text = '';
  private decoder: StringDecoder | TextDecoder;
  private reported = new Map<string, number>();
  constructor(
    private format: 'junit-xml' | 'playwright-json',
    private identity: FunctionalIdentity,
    private reporting?: PlaywrightOptions,
    private external = false,
  ) {
    this.decoder = external ? new TextDecoder('utf-8',{fatal:true}) : new StringDecoder('utf8');
  }
  private read(text: string, final=false) {
    try {
      if (this.format === 'playwright-json') {
        return readPlaywrightCases(text, this.reporting, this.external, this.external);
      }
      const cases = readJUnitCases(text, undefined, this.external, this.external && final);
      return { cases, attempts: cases.length, completed: false };
    } catch (error) {
      if (!this.external) throw error;
      throw Error('Invalid remote case report or timestamp');
    }
  }
  private events(cases:FunctionalCase[]) {
    return caseEvents(this.external ? cases.map(externalCase) : cases, this.identity);
  }
  private key(item: FunctionalCase) {
    // Explicit Playwright measurements carry the native timestamp in both reports.
    if (this.reporting || (this.external && this.format === 'playwright-json')) return JSON.stringify(item);
    const { timestampMs, ...fields } = item;
    return JSON.stringify(fields);
  }
  async append(chunk: Buffer, ctx: LifecycleContext) {
    this.text += this.decoder instanceof StringDecoder ? this.decoder.write(chunk) : this.decoder.decode(chunk,{stream:true});
    let at;
    while ((at = this.text.indexOf('\n')) >= 0) {
      if (Buffer.byteLength(this.text.slice(0, at)) > 1024 * 1024)
        throw new Error('Remote completed-case record exceeds limit');
      const line = this.text.slice(0, at);
      const value = this.external ? (this.format==='junit-xml' ? parseStrictJson(line) : undefined) : JSON.parse(line);
      this.text = this.text.slice(at + 1);
      // Older workers send a bare XML string. Keep its missing concurrency unknown.
      const tracked=this.format==='junit-xml' && typeof value!=='string';
      if(tracked && (typeof value?.xml!=='string'||!Number.isSafeInteger(value.concurrency)||value.concurrency<0))
        throw Error('Invalid remote pytest case metrics');
      const { cases, attempts } = this.read(this.format === 'junit-xml' ? (tracked ? value.xml : value) : this.external ? line : JSON.stringify(value));
      // A single attempt can yield no rows after filtering, repeated labels or a failure marker.
      if (attempts !== 1) throw new Error('Invalid remote completed-case record');
      for (const event of this.events(cases)) {
        const measured=tracked && this.identity.executor==='remote-pytest' && event.kind!=='functional-case';
        await ctx.emit(measured?{...event,partitionId:this.partitionId,concurrency:value.concurrency||1}:event);
      }
      for (const item of cases) {
        const key = this.key(item);
        this.reported.set(key, (this.reported.get(key) ?? 0) + 1);
      }
    }
    if (Buffer.byteLength(this.text) > 1024 * 1024) throw new Error('Remote completed-case record exceeds limit');
  }
  async finish(report: Buffer, ctx: LifecycleContext) {
    const tail = this.text + (this.decoder instanceof StringDecoder ? this.decoder.end() : this.decoder.decode());
    if (this.external ? tail : tail.trim()) throw new Error('Incomplete remote completed-case record');
    const text = this.external ? new TextDecoder('utf-8',{fatal:true}).decode(report) : report.toString('utf8');
    const { cases: final, attempts, completed } = this.read(text, true),
      remaining = [];
    for (const item of final) {
      const key = this.key(item),
        count = this.reported.get(key) ?? 0;
      if (count === 1) this.reported.delete(key);
      else if (count > 1) this.reported.set(key, count - 1);
      else remaining.push(item);
    }
    if (this.reported.size) throw new Error('Remote completed cases conflict with final native report');
    for (const event of this.events(remaining)) await ctx.emit(event);
    return { attempts, completed, measurements: final.length };
  }
}
