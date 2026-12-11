import { createProxyRecorder, type RecorderScope } from './services/proxy-recorder.js';
import { createJmxRampup } from './services/jmx-rampup.js';
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Installer, LifecycleInstance, Reporter } from '@maxoperf/miniperf-sdk';
import { tmpdir } from 'node:os';
import { resolveLoadPython } from './prerequisites/load-python.js';
import { isFunctionalTool, resolveFunctionalTool } from './prerequisites/functional.js';
import { ResultAggregator } from './results.js';
import { downloadsDisabled, resolveNativeTool } from './native-tools.js';
import { createUnpackerService } from './services/unpacker.js';
import { createPipInstallService } from './services/pip-install.js';
import { createVirtualDisplay } from './services/virtual-display.js';
import { createAndroidEmulator } from './services/android-emulator.js';
import { createAppiumService } from './services/appium.js';
import { createShellService, type ShellOptions } from './services/shell.js';
import { createMonitoringService, type MonitoringSample } from './services/monitoring.js';
import { createInfluxReporter } from './services/influx.js';

export interface BuiltinOptions extends ShellOptions {
  recorder?: RecorderScope;
  keyboardInterrupt?: ()=>boolean;
  results: ResultAggregator;
  provisioning?: string;
  durationSeconds?: () => number;
  onMonitoring?: (sample:MonitoringSample)=>void|Promise<void>;
  engineLoop?:()=>number;
  toolSettings?: Record<string, unknown>;
  installers?: ReadonlyMap<string, Installer>;
  entrypoint?: string;
  fileSearchPaths?: readonly string[];
  onUnpacked?: (names:Map<string,string>, roots:string[])=>void;
  installTools?: Record<string, () => Promise<void>>;
  criteriaResults?: () => {name:string; triggered:boolean; fail:boolean; unavailable:boolean; message?:string}[];
}
/** Signals a successful early exit after a tool inventory check. */
export class ToolCheckComplete extends Error { constructor() {super('Tool checks completed'); this.name='ToolCheckComplete';} }
const list = (v:unknown):string[] => typeof v === 'string' ? v.split(',').map(s=>s.trim()).filter(Boolean) : Array.isArray(v) && v.every(x=>typeof x==='string') ? v : v === undefined ? [] : (()=>{throw new TypeError('Expected list of tool names');})();
export function createBuiltinService(name:string, spec:Record<string,unknown>, options:BuiltinOptions):LifecycleInstance|undefined {
  if (name === 'proxy2jmx') return createProxyRecorder(spec,options);
  if (name === 'jmx-rampup') return createJmxRampup(options.moduleSettings ?? {},options.artifactsDir,options.output);
  if (name === 'unpacker') return createUnpackerService(spec, options);
  if (name === 'pip-install') return createPipInstallService(spec, options);
  if (name === 'virtual-display') return createVirtualDisplay(spec,options.moduleSettings ?? {},options.output);
  if (name === 'android-emulator') return createAndroidEmulator(spec,options.moduleSettings ?? {},options);
  if (name === 'appium') return createAppiumService(spec,options.moduleSettings ?? {});
  if (name === 'screenshoter' || name === 'capturehar') {
    if (options.provisioning && options.provisioning !== 'local') throw new Error(`Hosted capture is unavailable for ${name}`);
    return {
      startup() { options.output(`WARNING: ${name} requires hosted capture; no capture was produced`); },
      check() { return false; },
    };
  }
  if (name === 'shellexec') return createShellService(spec, options);
  if (name === 'monitoring') return createMonitoringService(spec, options);
  if (name === 'install-checker') {
    const settings = options.moduleSettings ?? {}, include=list(settings.include), exclude=list(settings.exclude);
    if (settings.offline !== undefined && typeof settings.offline !== 'boolean') throw new TypeError('install-checker offline must be a boolean');
    return {async prepare(context) {
      const offline = settings.offline === true || downloadsDisabled(process.env);
      const builtins = options.installTools ?? Object.fromEntries((['k6','jmeter','java','mocha','newman','pytest','robot','locust','molotov'] as const).map(id => [id, async () => {
        const raw=options.toolSettings?.[id]; const cfg=raw && typeof raw==='object' && !Array.isArray(raw) ? raw as Record<string,unknown> : {};
        if (cfg.path !== undefined && typeof cfg.path !== 'string') throw new TypeError(`${id} path must be a string`);
        if (id === 'locust' || id === 'molotov') {
          const tool = await resolveLoadPython(id, {...cfg, ...(offline ? {'downloads-disabled':true} : {})}, process.env, options.projectDir, context.signal);
          try { options.output(`${id}: ${tool.version} (${tool.source})`); }
          finally { if (tool.workDir) await rm(tool.workDir, {recursive:true, force:true}); }
          return;
        }
        if (isFunctionalTool(id)) {
          const dir = await mkdtemp(join(tmpdir(), 'miniperf-install-check-'));
          try {
            const tool = await resolveFunctionalTool(id, {...cfg, ...(offline ? {'downloads-disabled':true} : {})}, dir, context.signal, options.projectDir);
            options.output(`${id}: ${tool.version} (${tool.source})`);
          } finally { await rm(dir, {recursive:true, force:true}); }
          return;
        }
        const opt = (key:string):string|undefined => {
          const value = cfg[key];
          if (value !== undefined && typeof value !== 'string') throw new TypeError(`${id} ${key} must be a string`);
          return value;
        };
        if (cfg['downloads-disabled'] !== undefined && typeof cfg['downloads-disabled'] !== 'boolean') throw new TypeError(`${id} downloads-disabled must be a boolean`);
        const resolved=await resolveNativeTool(id,{configuredPath:opt('path'), javaPath:opt('java-path'), cacheDir:opt('cache-dir'),
          mirror:opt('mirror'), proxy:opt('proxy'), downloadsDisabled:offline || cfg['downloads-disabled'] === true, signal:context.signal});
        options.output(`${id}: ${resolved.version} (${resolved.source})`);
      }]));
      const tools = new Map(Object.entries(builtins));
      for (const [id, installer] of options.installers ?? []) {
        tools.set(id, async () => {
          const config = options.toolSettings && Object.hasOwn(options.toolSettings, id) ? options.toolSettings[id] : {};
          await installer.install(config, {
            ...context, projectDir:options.projectDir, offline, interactive:false,
            provenance:{source:options.entrypoint ?? options.projectDir, path:`modules.${id}`},
          });
          context.signal.throwIfAborted();
          options.output(`${id}: ready`);
        });
      }
      const entries=[...tools].filter(([id]) => (!include.length || include.includes(id)) && !exclude.includes(id));
      const missing=include.filter(id => !tools.has(id) && !exclude.includes(id));
      if (!entries.length && !missing.length) throw new Error('No tool checks selected');
      const failed=[...missing];
      for (const [id,check] of entries) {
        context.signal.throwIfAborted();
        try { await check(); }
        catch (error) { failed.push(`${id} (${error instanceof Error ? error.message : String(error)})`); }
      }
      context.signal.throwIfAborted();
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
function percentile(hist:Record<string,number>|null, p:number):number|null {
  if (!hist) return null;
  const values=Object.entries(hist).map(([v,n])=>[Number(v),n] as const).sort((a,b)=>a[0]-b[0]);
  const total=values.reduce((sum,[,n])=>sum+n,0); let count=0;
  for(const [v,n] of values) {count+=n; if(count>=total*p) return v/1000;}
  return null;
}
const csvCell = (value:unknown) => {const text=value === null || value === undefined ? '' : String(value); return /[",\r\n]/.test(text) ? `"${text.replace(/"/g,'""')}"` : text;};
function summaries(results:ResultAggregator) {
  const {scenarios,observedSeconds}=results.scopeIndex('transaction');
  const labels=new Set<string>();
  for (const scenario of scenarios.values()) for (const label of scenario.labels) {
    if (label && label!=='COMBINED') labels.add(label);
  }
  const named=[...labels].sort().map(label=>({label,...results.snapshot({label})})).filter(row=>row.count);
  const duration=observedSeconds.length ? (observedSeconds.at(-1)!-observedSeconds[0]!)/1000 : null;
  return {summary:{label:'',...results.snapshot()}, labels:named, duration};
}
async function dumpStats(spec:Record<string,unknown>, options:BuiltinOptions, {summary,labels,duration}:ReturnType<typeof summaries>):Promise<void> {
  for (const key of ['dump-csv','dump-xml']) if (spec[key] !== undefined && typeof spec[key] !== 'string') throw new TypeError(`${key} must be a path`);
  if (!spec['dump-xml'] && !spec['dump-csv']) return;
  const rows=[summary,...labels];
  const codes=[...new Set(rows.flatMap(r=>Object.keys(r.responseCodes ?? {})))].sort();
  const fields=['label','throughput','succ','fail','avg_rt','stdev_rt','avg_lt','avg_ct','bytes','concurrency','perc_0.0','perc_50.0','perc_90.0','perc_95.0','perc_99.0','perc_100.0',...codes.map(c=>`rc_${c}`)];
  const values=rows.map(r=>({label:r.label,throughput:r.count,succ:r.unknownVerdicts ? null : r.outcomes.passed,fail:r.unknownVerdicts ? null : r.knownFailures,avg_rt:r.avgRtSeconds,stdev_rt:r.stddevRtMs === null ? null : r.stddevRtMs/1000,avg_lt:r.avgLatencySeconds,avg_ct:r.avgConnectSeconds,bytes:r.bytes,concurrency:r.concurrency,'perc_0.0':percentile(r.rtHist,0),'perc_50.0':percentile(r.rtHist,.5),'perc_90.0':percentile(r.rtHist,.9),'perc_95.0':percentile(r.rtHist,.95),'perc_99.0':percentile(r.rtHist,.99),'perc_100.0':percentile(r.rtHist,1),...Object.fromEntries(codes.map(c=>[`rc_${c}`,r.responseCodes?.[c] ?? '']))} as Record<string,unknown>));
  if (typeof spec['dump-csv']==='string' && spec['dump-csv']) {
    const format=(v:unknown)=>typeof v==='number' && !Number.isInteger(v) ? v.toFixed(5) : v;
    await writeFile(resolve(options.projectDir,spec['dump-csv']), [fields.join(','),...values.map(row=>fields.map(k=>csvCell(format(row[k]))).join(','))].join('\n')+'\n');
  }
  if (typeof spec['dump-xml']==='string' && spec['dump-xml']) {
    const groups=values.map(row=>`<Group label="${xml(row.label)}">${fields.filter(f=>f!=='label' && row[f]!==null && row[f]!==undefined && row[f]!=='').map(f=>{const val=xml(row[f]); const split=f.startsWith('perc_') ? ['perc',f.slice(5)] : f.startsWith('rc_') ? ['rc',f.slice(3)] : [f]; const tag=split[0]!; const param=split[1] === undefined ? '' : ` param="${xml(split[1])}"`; return `<${tag} value="${val}"${param}><name>${xml(split.join('/'))}</name><value>${val}</value></${tag}>`;}).join('')}</Group>`).join('');
    await writeFile(resolve(options.projectDir,spec['dump-xml']),`<?xml version="1.0" encoding="UTF-8"?>\n<FinalStatus>${duration===null ? '' : `<TestDuration>${duration.toFixed(1)}</TestDuration>`}${groups}</FinalStatus>\n`);
  }
}
/** Built-in reporter consumers share the canonical aggregator with the session. */
export function createBuiltinReporter(name:string, spec:Record<string,unknown>, options:BuiltinOptions):Reporter|undefined {
  if (name==='influxdb-reporter') return createInfluxReporter(spec,options.moduleSettings ?? {},options.results);
  if (name === 'final-stats' || name === 'final_stats') return {async flush() {
    if (spec['test-duration'] !== false && options.durationSeconds) {
      const elapsed=options.durationSeconds(), days=Math.floor(elapsed/86400);
      const two=(value:number)=>String(value).padStart(2,'0');
      const dayCount=days ? `${days} day${days===1 ? '' : 's'}, ` : '';
      const clock=[Math.floor(elapsed/3600)%24,two(Math.floor(elapsed/60)%60),two(elapsed%60)].join(':');
      options.output(`Test duration: ${dayCount}${clock}`);
    }
    const stats=summaries(options.results);
    const {summary,labels}=stats;
    if (!summary.count) {options.output('No samples recorded'); return;}
    const failed=summary.knownFailures;
    if (spec.summary !== false) options.output(summary.unknownVerdicts ? `Samples count: ${summary.count}, ${failed} known failures, ${summary.unknownVerdicts} verdict${summary.unknownVerdicts === 1 ? '' : 's'} unavailable` : `Samples count: ${summary.count}, ${(failed*100/summary.count).toFixed(2)}% failures`);
    if (spec.percentiles !== false && summary.timingAvailable) {
      options.output(`Average response time: ${summary.avgRtSeconds!.toFixed(3)}s`);
      options.output(`Percentile 95%: ${(summary.p95Ms!/1000).toFixed(3)}s`);
      options.output(`Percentile 99%: ${(summary.p99Ms!/1000).toFixed(3)}s`);
    }
    if (spec['summary-labels'] !== false) {
      options.output('Request label stats:\nlabel | status | succ | avg_rt | error');
      for (const row of labels) {
        const status=row.knownFailures ? 'FAIL' : row.unknownVerdicts ? 'UNKNOWN' : 'OK';
        const success=row.unknownVerdicts ? 'unavailable' : (row.outcomes.passed*100/row.count).toFixed(2)+'%';
        const messages=[...new Set(row.errors.map(error=>error.message))];
        options.output([row.label,status,success,row.avgRtSeconds?.toFixed(3) ?? 'unavailable',messages.join(', ')].join(' | '));
      }
    }
    if (spec['failed-labels']===true) {
      for (const row of labels) if (row.knownFailures) {
        options.output(`${row.knownFailures} ${row.unknownVerdicts ? 'known ' : ''}failed samples: ${row.label}`);
      }
    }
    await dumpStats(spec,options,stats);
  }};
  if (name === 'junit-xml') {
    const source=spec['data-source'] ?? 'sample-labels';
    if (source !== 'sample-labels' && source !== 'pass-fail') throw new Error(`Unsupported JUnit data source: ${String(source)}`);
    if (spec.filename !== undefined && typeof spec.filename !== 'string') throw new TypeError('JUnit filename must be a path');
    type Functional = {suite:string; label:string; status:'passed'|'failed'|'broken'|'skipped'; timestamp:number; elapsed:number; message:string};
    const functional:Functional[]=[];
    return {onSample(event) {
      if (event.kind !== 'functional-case') return;
      if (typeof event.label !== 'string' || typeof event.timestamp !== 'number' || typeof event.elapsedMs !== 'number' || !Number.isFinite(event.elapsedMs) || event.elapsedMs < 0 || !['passed','failed','broken','skipped'].includes(String(event.status))) throw new Error('Invalid functional case');
      functional.push({suite:typeof event.scenarioRef==='string' ? event.scenarioRef : 'functional',label:event.label,status:event.status as Functional['status'],timestamp:event.timestamp,elapsed:event.elapsedMs,message:typeof event.message==='string' ? event.message : ''});
    }, async flush() {
      let suites:string;
      if (functional.length) {
        const names=[...new Set(functional.map(x=>x.suite))];
        suites=names.map(name=>{
          const cases=functional.filter(item=>item.suite===name);
          const start=Math.min(...cases.map(item=>item.timestamp));
          const last=cases.reduce((a,b)=>a.timestamp>b.timestamp ? a:b);
          const elapsed=(last.timestamp+last.elapsed-start)/1000;
          const body=cases.map(item=>{const tag=item.status==='failed'?'failure':item.status==='broken'?'error':item.status==='skipped'?'skipped':'';const child=tag ? `<${tag}${tag==='skipped'?'':` message="${xml(item.message)}"`}/>`:'';return `<testcase classname="${xml(name)}" name="${xml(item.label)}" time="${item.elapsed/1000}">${child}</testcase>`;}).join('');
          return `<testsuite name="${xml(name)}" tests="${cases.length}" errors="${cases.filter(x=>x.status==='broken').length}" failures="${cases.filter(x=>x.status==='failed').length}" skipped="${cases.filter(x=>x.status==='skipped').length}" time="${elapsed}">${body}</testsuite>`;
        }).join('');
      } else if (source==='pass-fail') {
        if (!options.criteriaResults) throw new Error('Pass/fail results are unavailable');
        const criteria=options.criteriaResults();
        const body=criteria.map(rule=>`<testcase classname="pass_fail" name="${xml(rule.name)}">${rule.unavailable ? '<error message="Criterion data unavailable"/>' : rule.triggered && rule.fail ? `<error message="${xml(rule.message ?? rule.name)}" type="pass/fail criteria triggered"/>` : ''}</testcase>`).join('');
        suites=`<testsuite name="pass_fail" tests="${criteria.length}">${body}</testsuite>`;
      } else {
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
        suites=`<testsuite name="sample_labels" tests="${labels.length}">${cases}</testsuite>`;
      }
      const contents=`<?xml version="1.0" encoding="UTF-8"?>\n<testsuites>${suites}</testsuites>\n`;
      const path=typeof spec.filename === 'string' && spec.filename ? resolve(options.projectDir,spec.filename) : undefined;
      await writeReport(path,options.artifactsDir,contents);
    }};
  }
  return undefined;
}
