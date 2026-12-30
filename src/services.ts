import {fetch} from './fetch.js';
import {createFinalStats,xml} from './services/final-stats.js';
import type {CloudFinalReport} from './services/maxoperf-provider.js';
import { createProxyRecorder, type RecorderScope } from './services/proxy-recorder.js';
import { createJmxRampup } from './services/jmx-rampup.js';
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Installer, LifecycleInstance, Reporter } from '@maxoperf/miniperf-sdk';
import { tmpdir } from 'node:os';
import { isObject, mapping } from './plan.js';
import { builtinClass } from './builtin-modules.js';
import { resolveVegeta } from './prerequisites/vegeta.js';
import { resolveLoadPython } from './prerequisites/load-python.js';
import { isFunctionalTool, resolveFunctionalTool } from './prerequisites/functional.js';
import { ResultAggregator, type ResultSummary } from './results.js';
import { prepareJmeterProtocolPlugins } from './executors/load/jmeter-protocol-plugins.js';
import { downloadsDisabled, resolveNativeTool } from './native-tools.js';
import { createUnpackerService } from './services/unpacker.js';
import { createPipInstallService } from './services/pip-install.js';
import { createVirtualDisplay } from './services/virtual-display.js';
import { createAndroidEmulator } from './services/android-emulator.js';
import { createAppiumService } from './services/appium.js';
import { createShellService, type ShellOptions } from './services/shell.js';
import { createMonitoringService, type MonitoringOptions, type MonitoringSample } from './services/monitoring.js';
import { createInfluxReporter } from './services/influx.js';
import { installEngine } from './installers/index.js';

export interface BuiltinOptions extends ShellOptions, Pick<MonitoringOptions,'monitorPermissions'|'monitorSources'|'onMonitoringGap'|'onMonitorHealth'> {
  recorder?: RecorderScope;
  keyboardInterrupt?: ()=>boolean;
  results: ResultAggregator;
  provisioning?: string;
  functionalMode?: boolean;
  percentiles?: readonly number[];
  warning?: (message:string)=>void;
  cloudReport?: ()=>CloudFinalReport|undefined;
  durationSeconds?: () => number;
  onMonitoring?: (sample:MonitoringSample)=>void|Promise<void>;
  engineLoop?:()=>number;
  toolSettings?: Record<string, unknown>;
  installers?: ReadonlyMap<string, Installer>;
  entrypoint?: string;
  fileSearchPaths?: readonly string[];
  onUnpacked?: (names:Map<string,string>, roots:string[])=>void;
  installTools?: Record<string, () => Promise<void>>;
  criteriaResults?: () => {name:string; triggered:boolean; fail:boolean; unavailable:boolean; skipped?:boolean; message?:string}[];
}
/** Signals a successful early exit after a tool inventory check. */
export class ToolCheckComplete extends Error { constructor() {super('Tool checks completed'); this.name='ToolCheckComplete';} }
const list = (v:unknown):string[] => typeof v === 'string' ? v.split(',').map(s=>s.trim()).filter(Boolean) : Array.isArray(v) && v.every(x=>typeof x==='string') ? v : v === undefined ? [] : (()=>{throw new TypeError('Expected list of tool names');})();

const installable = ['k6','jmeter','java','vegeta','mocha','newman','pytest','robot','locust','molotov'] as const;
type Installable = typeof installable[number];

// Select by configured name, even when two aliases share one implementation.
// A remapped module must never probe the unrelated tool that occupied its name.
function installableModules(modules: BuiltinOptions['toolSettings']) {
  const aliases = new Map<string,Installable>(installable.map(id=>[id,id]));
  for (const [name, raw] of Object.entries(modules ?? {})) {
    const cls = isObject(raw) ? raw.class : undefined;
    if (cls===undefined && !builtinClass(name)) continue;
    const requested = cls===undefined ? name : cls;
    const target = typeof requested==='string' ? builtinClass(requested) : undefined;
    const id = installable.find(tool=>tool===target);
    if (id) aliases.set(name,id);
    else aliases.delete(name);
  }
  return aliases;
}

async function checkBuiltinTool(alias:string, id:Installable, options:BuiltinOptions, signal:AbortSignal, offline:boolean) {
  const {class: _class, ...cfg} = mapping(options.toolSettings?.[alias], 'modules.'+alias);
  if (id === 'vegeta') {
    const tool=await resolveVegeta(cfg,options.projectDir,signal,offline);
    options.output(`${alias}: ${tool.version} (${tool.source})`);
    return;
  }
  if (cfg.path !== undefined && typeof cfg.path !== 'string') throw new TypeError(`${id} path must be a string`);
  if (id === 'locust' || id === 'molotov') {
    const tool = await resolveLoadPython(id, {...cfg, ...(offline ? {'downloads-disabled':true} : {})}, process.env, options.projectDir, signal);
    try { options.output(`${alias}: ${tool.version} (${tool.source})`); }
    finally { if (tool.workDir) await rm(tool.workDir, {recursive:true, force:true}); }
    return;
  }
  if (isFunctionalTool(id)) {
    const dir = await mkdtemp(join(tmpdir(), 'miniperf-install-check-'));
    try {
      const tool = await resolveFunctionalTool(id, {...cfg, ...(offline ? {'downloads-disabled':true} : {})}, dir, signal, options.projectDir);
      options.output(`${alias}: ${tool.version} (${tool.source})`);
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
    mirror:opt('mirror'), proxy:opt('proxy'), downloadsDisabled:offline || cfg['downloads-disabled'] === true, signal});
  if (id === 'jmeter' && cfg.plugins !== undefined) {
    const dir=await mkdtemp(join(tmpdir(),'miniperf-jmeter-check-'));
    try {
      await prepareJmeterProtocolPlugins(dir,'',{...cfg,'downloads-disabled':offline || cfg['downloads-disabled']===true},resolved.env,signal,[],
        {launcher:resolved.prefixArgs.at(-1) ?? resolved.path});
    } finally { await rm(dir,{recursive:true,force:true}); }
  }
  options.output(`${alias}: ${resolved.version} (${resolved.source})`);
}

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
      const tools = new Map(Object.entries(options.installTools ?? {}));
      const toolsDir = settings['tools-dir'];
      if (toolsDir !== undefined && (typeof toolsDir !== 'string' || !toolsDir)) throw new TypeError('install-checker tools-dir must be a folder');
      // With a folder, every listed engine (name or name@version) is installed there from its pinned files.
      if (typeof toolsDir === 'string') {
        for (const spec of include) tools.set(spec, async () => {
          for (const tool of await installEngine(spec, {toolsDir, signal: context.signal, offline})) if (tool.name === spec.split('@')[0]) options.output(`${spec}: installed ${tool.version} in ${toolsDir}`);
        });
      } else if (!options.installTools) {
        for (const [alias,id] of installableModules(options.toolSettings))
          tools.set(alias,()=>checkBuiltinTool(alias,id,options,context.signal,offline));
      }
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
      const missing=[...new Set(include)].filter(id => !tools.has(id) && !exclude.includes(id));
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

async function writeReport(path:string|undefined, directory:string, contents:string):Promise<void> {
  if (path) {await writeFile(path,contents); return;}
  for(let n=0;;n++) {
    try {const file=await open(join(directory,`xunit${n ? `-${n}` : ''}.xml`),'wx',0o600); try {await file.writeFile(contents);} finally {await file.close();} return;}
    catch(e) {if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;}
  }
}
function junitLabelBody(summary:ResultSummary, assertions:Map<string,number>) {
  if (!summary.knownFailures) return summary.unknownVerdicts ? '<skipped message="Sample verdict unavailable"/>' : '';
  let body='', reported=0, asserted=0;
  function issue(type:'failure'|'error',count:number,code='',message='Sample failed') {
    if (count<=0) return;
    reported+=count;
    if (type==='failure') asserted+=count;
    const details=xml(`${message}\n(status code is ${code})\n(total errors of this type: ${count})`);
    body+=`<${type} message="${xml(message)}" type="${type==='failure'?'Assertion Failure':'Error'}">${details}</${type}>`;
  }
  // An assertion and a generic error can share a response code and message.
  for (const {code,message,count} of summary.errors) {
    const failures=assertions.get(JSON.stringify([code,message])) ?? 0;
    issue('failure',failures,code,message);
    issue('error',count-failures,code,message);
  }
  // Some recorded populations include failure counts without diagnostic text.
  issue('failure',summary.outcomes.failed_assertion-asserted);
  issue('error',summary.knownFailures-reported);
  return body;
}

/** Built-in reporter consumers share the canonical aggregator with the session. */
export function createBuiltinReporter(name:string, spec:Record<string,unknown>, options:BuiltinOptions):Reporter|undefined {
  if (name==='influxdb-reporter') return createInfluxReporter(spec,options.moduleSettings ?? {},options.results,fetch,options.percentiles);
  if (name === 'final-stats' || name === 'final_stats') return createFinalStats(spec,options);
  if (name === 'junit-xml') {
    const source=spec['data-source'] ?? 'sample-labels';
    if (source !== 'sample-labels' && source !== 'pass-fail') throw new Error(`Unsupported JUnit data source: ${String(source)}`);
    if (spec.filename !== undefined && typeof spec.filename !== 'string') throw new TypeError('JUnit filename must be a path');
    type Functional = {suite:string; label:string; status:'passed'|'failed'|'broken'|'skipped'; timestamp:number; elapsed:number|null; message:string};
    const functional:Functional[]=[];
    return {onSample(event) {
      // A criteria report consumes the completed gate results at flush time.
      if (source==='pass-fail' || event.kind !== 'functional-case') return;
      const elapsed=event.elapsedMs;
      if (typeof event.label !== 'string' || typeof event.timestamp !== 'number' || !Number.isFinite(event.timestamp) ||
          (elapsed !== null && (typeof elapsed !== 'number' || !Number.isFinite(elapsed) || elapsed < 0)) ||
          !['passed','failed','broken','skipped','unknown'].includes(String(event.status))) throw new Error('Invalid functional case');
      const unknown=event.status==='unknown';
      functional.push({
        suite:typeof event.scenarioRef==='string' ? event.scenarioRef : 'functional',
        label:event.label, status:unknown ? 'broken' : event.status as Functional['status'],
        timestamp:event.timestampAtEnd ? event.timestamp-(elapsed ?? 0) : event.timestamp, elapsed,
        message:typeof event.message==='string' && event.message ? event.message : unknown ? 'Unknown test outcome' : '',
      });
    }, async flush() {
      if (options.terminationSignal?.aborted) return;
      let suites:string;
      if (functional.length) {
        const names=[...new Set(functional.map(x=>x.suite))];
        suites=names.map(name=>{
          const cases=functional.filter(item=>item.suite===name);
          const start=cases.reduce((min,item)=>Math.min(min,item.timestamp),Infinity);
          const last=cases.reduce((a,b)=>a.timestamp>b.timestamp ? a:b);
          // A missing duration is distinct from a measured zero, including on skipped cases.
          const suiteTime=cases.some(item=>item.elapsed===null) ? '' : ` time="${(last.timestamp+last.elapsed!-start)/1000}"`;
          const body=cases.map(item=>{
            const tag=item.status==='failed'?'failure':item.status==='broken'?'error':item.status==='skipped'?'skipped':'';
            const child=tag ? `<${tag}${tag==='skipped'?'':` message="${xml(item.message)}"`}/>`:'';
            const time=item.elapsed===null ? '' : ` time="${item.elapsed/1000}"`;
            return `<testcase classname="${xml(name)}" name="${xml(item.label)}"${time}>${child}</testcase>`;
          }).join('');
          return `<testsuite name="${xml(name)}" tests="${cases.length}" errors="${cases.filter(x=>x.status==='broken').length}" failures="${cases.filter(x=>x.status==='failed').length}" skipped="${cases.filter(x=>x.status==='skipped').length}"${suiteTime}>${body}</testsuite>`;
        }).join('');
      } else if (source==='pass-fail') {
        if (!options.criteriaResults) throw new Error('Pass/fail results are unavailable');
        const criteria=options.criteriaResults();
        const body=criteria.map(rule=>`<testcase classname="pass_fail" name="${xml(rule.name)}">${rule.skipped ? '<skipped/>' : rule.unavailable ? '<error message="Criterion data unavailable"/>' : rule.triggered && rule.fail ? `<error message="${xml(rule.message ?? rule.name)}" type="pass/fail criteria triggered"/>` : ''}</testcase>`).join('');
        suites=`<testsuite name="pass_fail" tests="${criteria.length}">${body}</testsuite>`;
      } else {
        const cases = new Map<string,string>();
        for (const {label,summary,assertions} of options.results.transactionGroups(options.results.cumulativeStartMs)) {
          cases.set(label,`<testcase classname="sample_labels" name="${xml(label)}">${junitLabelBody(summary,assertions)}</testcase>`);
        }
        if (!cases.size) {options.output('No samples available for JUnit report'); return;}
        const body = [...cases.keys()].sort().map(label=>cases.get(label)).join('');
        suites=`<testsuite name="sample_labels" tests="${cases.size}">${body}</testsuite>`;
      }
      const contents=`<?xml version="1.0" encoding="UTF-8"?>\n<testsuites>${suites}</testsuites>\n`;
      const path=typeof spec.filename === 'string' && spec.filename ? resolve(options.projectDir,spec.filename) : undefined;
      await writeReport(path,options.artifactsDir,contents);
    }};
  }
  return undefined;
}
