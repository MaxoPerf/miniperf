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

def pytest_sessionstart(session):
    global writer
    writer = next((p for p in session.config.pluginmanager.get_plugins() if isinstance(p, LogXML)), None)

@pytest.hookimpl(trylast=True)
def pytest_runtest_logreport(report):
    global position
    if writer is None:
        return
    owner = writer.node_reporters.get((getattr(report, 'id', report.nodeid), getattr(report, 'node', None)))
    if owner is not None:
        starts.setdefault(owner, report.start)
    if report.when != 'teardown':
        return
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
            stream.write(json.dumps(ET.tostring(suite, encoding='unicode')) + '\\n')
`;

// Retries may replace outcomes already observed by onTestEnd. Use the final native JSON in that mode.
export const playwrightReporter = (scoped: boolean) => `const fs = require('node:fs');
const path = require('node:path');
${scoped ? 'const attach = ' + attachPlaywrightSteps.toString() + ';' : ''}
module.exports = class {
  onBegin(config,suite) { this.live = suite.allTests().every(test => test.retries === 0); }
  onTestEnd(test,result) {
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

export class CaseJournal {
  private text = '';
  private decoder = new StringDecoder('utf8');
  private reported = new Map<string, number>();
  constructor(
    private format: 'junit-xml' | 'playwright-json',
    private identity: FunctionalIdentity,
    private reporting?: PlaywrightOptions,
  ) {}
  private read(text: string) {
    if (this.format === 'playwright-json') return readPlaywrightCases(text, this.reporting);
    const cases = readJUnitCases(text);
    return { cases, attempts: cases.length, completed: false };
  }
  private key(item: FunctionalCase) {
    // Explicit Playwright measurements carry the native timestamp in both reports.
    if (this.reporting) return JSON.stringify(item);
    const { timestampMs, ...fields } = item;
    return JSON.stringify(fields);
  }
  async append(chunk: Buffer, ctx: LifecycleContext) {
    this.text += this.decoder.write(chunk);
    let at;
    while ((at = this.text.indexOf('\n')) >= 0) {
      if (Buffer.byteLength(this.text.slice(0, at)) > 1024 * 1024)
        throw new Error('Remote completed-case record exceeds limit');
      const value = JSON.parse(this.text.slice(0, at));
      this.text = this.text.slice(at + 1);
      const { cases, attempts } = this.read(this.format === 'junit-xml' ? value : JSON.stringify(value));
      // A single attempt can yield no rows after filtering, repeated labels or a failure marker.
      if (attempts !== 1) throw new Error('Invalid remote completed-case record');
      for (const event of caseEvents(cases, this.identity)) await ctx.emit(event);
      for (const item of cases) {
        const key = this.key(item);
        this.reported.set(key, (this.reported.get(key) ?? 0) + 1);
      }
    }
    if (Buffer.byteLength(this.text) > 1024 * 1024) throw new Error('Remote completed-case record exceeds limit');
  }
  async finish(report: Buffer, ctx: LifecycleContext) {
    if ((this.text + this.decoder.end()).trim()) throw new Error('Incomplete remote completed-case record');
    const { cases: final, attempts, completed } = this.read(report.toString('utf8')),
      remaining = [];
    for (const item of final) {
      const key = this.key(item),
        count = this.reported.get(key) ?? 0;
      if (count === 1) this.reported.delete(key);
      else if (count > 1) this.reported.set(key, count - 1);
      else remaining.push(item);
    }
    if (this.reported.size) throw new Error('Remote completed cases conflict with final native report');
    for (const event of caseEvents(remaining, this.identity)) await ctx.emit(event);
    return { attempts, completed, measurements: final.length };
  }
}
