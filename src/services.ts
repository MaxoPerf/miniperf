import { open, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { LifecycleInstance, Reporter } from '@maxoperf/miniperf-sdk';
import { ResultAggregator } from './results.js';
import { createShellService, type ShellOptions } from './services/shell.js';

export interface BuiltinOptions extends ShellOptions {
  results: ResultAggregator;
  installTools?: Record<string, () => Promise<void>>;
}
/** Signals a successful early exit after a tool inventory check. */
export class ToolCheckComplete extends Error { constructor() {super('Tool checks completed'); this.name='ToolCheckComplete';} }
const list = (v:unknown):string[] => typeof v === 'string' ? v.split(',').map(s=>s.trim()).filter(Boolean) : Array.isArray(v) && v.every(x=>typeof x==='string') ? v : v === undefined ? [] : (()=>{throw new TypeError('Expected list of tool names');})();
export function createBuiltinService(name:string, spec:Record<string,unknown>, options:BuiltinOptions):LifecycleInstance|undefined {
  if (name === 'shellexec') return createShellService(spec, options);
  if (name === 'install-checker') {
    const settings = options.moduleSettings ?? {}, include=list(settings.include), exclude=list(settings.exclude);
    return {async prepare() {
      if (!options.installTools) throw new Error('Tool discovery is unavailable');
      const tools=options.installTools;
      const entries=Object.entries(tools).filter(([id]) => (!include.length || include.includes(id)) && !exclude.includes(id));
      const missing=include.filter(id => !(id in tools) && !exclude.includes(id));
      if (!entries.length && !missing.length) throw new Error('No tool checks selected');
      const failed=[...missing];
      for (const [id,check] of entries) try {await check();} catch {failed.push(id);}
      if (failed.length) throw new Error(`Tool checks failed: ${failed.join(', ')}`);
      throw new ToolCheckComplete();
    }, check() {return false;}};
  }
  return undefined;
}
const xml = (value:unknown) => String(value).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;');
async function writeReport(path:string|undefined, directory:string, contents:string):Promise<void> {
  if (path) {await writeFile(path,contents); return;}
  for(let n=0;;n++) {
    try {const file=await open(join(directory,`xunit${n ? `-${n}` : ''}.xml`),'wx',0o600); try {await file.writeFile(contents);} finally {await file.close();} return;}
    catch(e) {if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;}
  }
}
/** Built-in reporter consumers share the canonical aggregator with the session. */
export function createBuiltinReporter(name:string, spec:Record<string,unknown>, options:BuiltinOptions):Reporter|undefined {
  if (name === 'final-stats' || name === 'final_stats') return {async flush() {
    const summary=options.results.snapshot();
    if (!summary.count) {options.output('No samples recorded'); return;}
    const failed=summary.outcomes.failed_assertion+summary.outcomes.failed_error_code;
    if (spec.summary !== false) options.output(`Samples count: ${summary.count}, ${(failed*100/summary.count).toFixed(2)}% failures`);
    if (spec.percentiles !== false && summary.timingAvailable) {
      options.output(`Average response time: ${summary.avgRtSeconds!.toFixed(3)}s`);
      options.output(`Percentile 95%: ${(summary.p95Ms!/1000).toFixed(3)}s`);
      options.output(`Percentile 99%: ${(summary.p99Ms!/1000).toFixed(3)}s`);
    }
    if (spec['dump-xml'] || spec['dump-csv']) throw new Error('Final statistics file export is not implemented');
  }};
  if (name === 'junit-xml') {
    const source=spec['data-source'] ?? 'sample-labels';
    if (source !== 'sample-labels') throw new Error(`Unsupported JUnit data source: ${String(source)}`);
    if (spec.filename !== undefined && typeof spec.filename !== 'string') throw new TypeError('JUnit filename must be a path');
    return {async flush() {
      const labels=[...new Set(options.results.buckets().filter(b=>b.sampleKind==='transaction' && b.label !== 'COMBINED').map(b=>b.label))].sort();
      if (!labels.length) {options.output('No samples available for JUnit report'); return;}
      const cases=labels.map(label => {
        const body = (['failed_assertion','failed_error_code'] as const).map(outcome => {
          const summary=options.results.snapshot({label,outcome});
          if (!summary.count) return '';
          const type=outcome === 'failed_assertion' ? 'failure' : 'error';
          const errors=summary.errors.length ? summary.errors : [{code:'',message:'Sample failed',count:summary.count}];
          return errors.map(error=>`<${type} message="${xml(error.message)}" type="${type === 'failure' ? 'Assertion Failure' : 'Error'}">${xml(`${error.message}\n(status code is ${error.code})\n(total errors of this type: ${error.count})`)}</${type}>`).join('');
        }).join('');
        return `<testcase classname="sample_labels" name="${xml(label)}">${body}</testcase>`;
      }).join('');
      const contents=`<?xml version="1.0" encoding="UTF-8"?>\n<testsuites><testsuite name="sample_labels" tests="${labels.length}">${cases}</testsuite></testsuites>\n`;
      const path=typeof spec.filename === 'string' && spec.filename ? resolve(options.projectDir,spec.filename) : undefined;
      await writeReport(path,options.artifactsDir,contents);
    }};
  }
  return undefined;
}
