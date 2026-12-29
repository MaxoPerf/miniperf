import {miniperf} from './command.js';
import {K6Exit,reportK6Exit} from './executors/load/k6-exit.js';
import {k6Snapshot} from './executors/load/k6-shortcuts.js';
import {isJourneyDocument} from './journey/dispatch.js';
import {takeControlOptions} from './controls/environment.js';
import {consolidatorPercentiles} from './consolidator-percentiles.js';
import { randomUUID } from 'node:crypto';
import { ActiveControlRegistry, FileRevisionStore } from './controls/registry.js';
import { serveControlIpc } from './controls/ipc.js';
import { bindScenarioManifest } from './scenario-manifest.js';
import { createReadStream, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, relative, resolve } from 'node:path';
import { CliArgumentError, defaultConfigLayers, ensurePersonalConfig, expandShorthands, type Arguments } from './arguments.js';
import { createEarlyLogger, createRunArtifacts, saveProviderReports, type RunArtifacts } from './artifacts.js';
import {cloudPreflight} from './services/maxoperf-provider.js';
import { compileConfig, merge } from './config.js';
import { defaults } from './defaults.js';
import { lintConfig } from './lint.js';
import { compilePlan, durationMs, isObject, mapping, type RunPlan } from './plan.js';
import { createRunOutput, captureEnabled } from './run-output.js';
import { attachTerminal, terminalFilters, type TerminalPanel, type TerminalFilter } from './terminal/index.js';
import { attachPlainTerminal } from './terminal/plain.js';
import { detectLook } from './terminal/chart.js';
import { runSummary, type ReportOutcome } from './terminal/report.js';
import { closingLines, criteriaTable, criterionLines, shellQuote, writeLastRun, writeRunSummary, type SummaryCriterion } from './journey/failures.js';
import {beginSavedVerdict,publishCriteriaResults} from './saved-verdict.js';
import {platformResults} from './result-profile.js';
import {importedSourceVerdict} from './source-verdict.js';
import type {RunVerdict} from './schemas/run-verdict.js';
import { RunCriteria, CriteriaExit, criteriaResults } from './run-criteria.js';
import {noteError,noteRun,noteStopped,sendUsage} from './usage.js';
import { KeyboardInterrupt, runSession, resolveBuiltinPlan, resultSources } from './session.js';
const FORCE_EXIT_MS = 15_000;

// Inline scripts already have effective names here. Keep each shared definition
// and its execution references in sync without changing the execution schedule.
async function expandSoapProjects(config:Record<string,unknown>, plan:RunPlan,
    findScript:(name:string)=>string|undefined, signal:AbortSignal) {
  if(plan.provisioning!=='local' || plan.services.some(service=>service.module==='install-checker'))return;
  const rows=Array.isArray(config.execution)?config.execution:[config.execution];
  const scenarios=mapping(config.scenarios,'scenarios');
  const names=new Map<string,string>();
  for(const [index,entry] of plan.executions.entries()) {
    if(!['jmeter','gatling','k6','locust','ab','siege','tsung','vegeta','apiritif','selenium'].includes(entry.executor))continue;
    const script=entry.scenario.script;
    if(typeof script!=='string' || !/\.xml$/i.test(script))continue;
    const row=mapping(rows[index],'execution');
    const original=row.scenario;
    if(typeof original!=='string')continue;
    let name=names.get(original);
    if(!name) {
      const file=findScript(script);
      // A native XML file may be supplied later by a preparation service.
      if(!file)continue;
      const limit=16*1024*1024;
      const chunks:Buffer[]=[];
      for await(const chunk of createReadStream(file,{end:limit,signal}))chunks.push(chunk);
      const data=Buffer.concat(chunks);
      if(!data.includes('<con:soapui-project'))continue;
      if(data.length>limit)throw Error('SoapUI project exceeds 16 MiB');
      const source=new TextDecoder('utf-8',{fatal:true}).decode(data);
      const selector=entry.scenario['test-case'];
      if(selector!==undefined && (typeof selector!=='string'||!selector.trim()))throw Error('SoapUI test-case must be a nonempty string');
      const {convertSoap}=await import('./converters/soap.js');
      const warnings:string[]=[];
      const converted=convertSoap(source,selector,warnings);
      if(warnings.length)throw Error('SoapUI conversion omitted project content. Review the project with soapui2yaml before running.');
      if(selector!==undefined && converted.execution.length===1)throw Error('SoapUI project has no matching executable test-case. Check the case name.');
      if(selector!==undefined && converted.execution.length>2)throw Error('SoapUI test-case is ambiguous. Use a unique case name.');
      // The converter lists the project interface first, then matching cases.
      const [project,...cases]=converted.execution as {scenario:string}[];
      const base=(selector===undefined ? project : cases[0]).scenario;
      if(!base || ['__proto__','prototype','constructor'].includes(base) || cases.some(e=>e.scenario===project.scenario))
        throw Error('SoapUI project and case names must be distinct and valid scenario names');
      const target=converted.scenarios[base];
      if(!target.requests.length)throw Error('SoapUI project has no interface requests. Specify test-case.');
      merge(target,entry.scenario);
      delete target.script;
      delete target['test-case'];
      name=base;
      for(let n=1;Object.hasOwn(scenarios,name);n++)name=base+'-'+n;
      scenarios[name]=target;
      names.set(original,name);
    }
    entry.scenario=mapping(scenarios[name],'converted SoapUI scenario');
    row.scenario=entry.settings.scenario=name;
  }
}

/** What the project declares, for the dashboard header and its time axis. */
function runMeta(plan:RunPlan, projectFile:string|undefined) {
  const lengths=plan.executions.map(entry=>{
    const hold=entry.settings['hold-for'], ramp=entry.settings['ramp-up'];
    try { return hold===undefined ? undefined : entry.delayMs+durationMs(ramp)+durationMs(hold); } catch { return undefined; }
  });
  const users=plan.executions.map(entry=>entry.settings.concurrency);
  const first=plan.executions[0]?.scenario.requests;
  const request=Array.isArray(first) ? first[0] : undefined;
  const url=typeof request==='string' ? request : isObject(request) && typeof request.url==='string' ? request.url : undefined;
  const target=url===undefined ? undefined : URL.parse(url)?.host;
  return {...(projectFile && {title:basename(projectFile)}),
    ...(lengths.length && lengths.every(value=>value!==undefined && value>0) && {durationMs:Math.max(...lengths as number[])}),
    ...(users.length && users.every(value=>typeof value==='number') && {users:(users as number[]).reduce((a,b)=>a+b,0)}),
    ...(target && {target})};
}

export async function runCli(options: Arguments, version: string): Promise<number> {
  const ipcOptions=takeControlOptions();
  const reportNativeExit = process.env.MAXOPERF_K6_EXIT_IPC === '1' &&
    !!process.env.MAXOPERF_SCENARIO_MANIFEST && !ipcOptions?.sessionId;
  delete process.env.MAXOPERF_K6_EXIT_IPC;
  // Log lines wait while the dashboard owns the screen, so they never draw over it.
  let held: string[] | undefined;
  const logger = createEarlyLogger({logPath:options.logFile ?? undefined, consoleLevel:options.verbose ? 'debug' : options.quiet ? 'warning' : 'info', verbose: options.verbose,
    console: line => { if (held) held.push(line); else process.stdout.write(line); }});
  const controller = new AbortController();
  const termination = new AbortController();
  let forced = false;
  const interrupt = (signal: NodeJS.Signals) => {
    noteStopped();
    if (signal === 'SIGTERM' && process.platform !== 'win32') termination.abort();
    controller.abort(signal === 'SIGINT' ? new KeyboardInterrupt() : new Error('Interrupted'));
  };
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  if (ipcOptions?.sessionId && process.send) {
    const {watchLocalRunOwner}=await import('./assistant/local-run.js');
    await watchLocalRunOwner(ipcOptions.path,ipcOptions.token);
  }
  let artifacts: RunArtifacts | undefined;
  let exitCode = 1;
  let verdict:RunVerdict = {status:'failed',exit_code:1,reason:'run_error'};
  let publishVerdict:Awaited<ReturnType<typeof beginSavedVerdict>> | undefined;
  let sourceVerdict:RunVerdict | undefined;
  let ipc: Awaited<ReturnType<typeof serveControlIpc>> | undefined;
  let terminal: ReturnType<typeof attachTerminal> | undefined;
  let after = '';
  let report: string | undefined, closing: ((ending: {outcome: ReportOutcome; exitCode: number}) => string) | undefined;
  let output: Awaited<ReturnType<typeof createRunOutput>> | undefined;
  // A managed runner's output is a saved log: it gets no table, summary file, pointer or closing lines.
  let criteriaRun: RunCriteria | undefined;
  let local:{startedAt:Date; project:string; users?:number; target?:string; criteria?:RunCriteria}|undefined;
  const measured=()=>(['transaction','request','step'] as const).reduce((n,sampleKind)=>
    n+(output?.aggregate.snapshot({outcome:'all',sampleKind}).count??0),0);
  const criteriaRows=():SummaryCriterion[]=>criterionLines(local?.criteria?.reports()??[],{stopped:verdict.status==='interrupted'});
  // The table goes before the Result section, which stays the only verdict.
  const finishSummary=(ending:{outcome:ReportOutcome;exitCode:number})=>{
    const table=local&&terminal&&verdict.status!=='interrupted'&&measured() ? criteriaTable(criteriaRows()) : '';
    if(!closing)return table;
    report=table+closing(ending);
  };
  try {
    const platform = platformResults();
    logger.write('info', `miniperf ${version}`);
    logger.write('debug', 'Loading configuration');
    const personal = ensurePersonalConfig({noSystemConfigs:options.noSystemConfigs, homeDir:homedir()});
    if (!personal && !options.noSystemConfigs) logger.write('warning', 'Personal configuration ~/.miniperf-rc could not be created; continuing without it');
    const {before,after} = defaultConfigLayers({noSystemConfigs:options.noSystemConfigs});
    const input = expandShorthands(options.configFiles);
    const locationsRequested=options.aliases.includes('locations');
    const standaloneDefaults=locationsRequested ? {'cli-aliases':{locations:defaults['cli-aliases'].locations}} : {};
    const compiled = await compileConfig([...(personal ? [personal] : []), ...input.files], {
      defaults:options.noSystemConfigs ? standaloneDefaults : defaults, baseFilesBeforeDefaults:before, baseFiles:after,
      generated:input.generated.map(item => item.config), aliases:options.aliases, overrides:options.overrides,
    });
    if(isJourneyDocument(compiled.config))
      throw Error('Supply only one native project. Use '+miniperf+' run with the journey file directly.');
    const settings = mapping(compiled.config.settings, 'settings');
    const directory = settings['artifacts-dir'];
    if (directory !== undefined && typeof directory !== 'string') throw new Error('settings.artifacts-dir must be a path');
    artifacts = createRunArtifacts({directory, effective:compiled.config, merged:compiled.merged, logger});
    const config = compiled.applyEnvironment(process.env, artifacts.directory);
    artifacts.capture('effective', config);
    artifacts.write('info', `Artifacts dir: ${artifacts.directory}`);
    if(await cloudPreflight(config,locationsRequested,text=>artifacts!.write('warning',text),controller.signal)) {exitCode=0;return exitCode;}
    const lint = lintConfig(config);
    for (const problem of lint.problems) artifacts.write('warning', `${problem.identifier} ${problem.path.join('.')}: ${problem.message}`);
    if (lint.exitCode !== null) {
      exitCode = lint.exitCode;
      if (exitCode) logger.write('error','Errors were found in the configuration');
      return exitCode;
    }
    const projectFile = input.files.find(path => !/^https?:\/\//i.test(path));
    const scriptRoots=[process.cwd(),...compiled.sources.filter(source=>['file','include'].includes(source.kind) && !source.id.startsWith('remote:')).map(source=>dirname(source.id))];
    const findScript=(name:string) => {
      if(!name || /^https?:\/\//i.test(name)) return undefined;
      const path=name.startsWith('~/') ? resolve(homedir(),name.slice(2)) : name;
      for(const root of scriptRoots) {
        const candidate=resolve(root,path);
        if(statSync(candidate,{throwIfNoEntry:false})?.isFile()) return candidate;
      }
    };
    let plan = resolveBuiltinPlan(compilePlan(config,findScript),config,line=>artifacts!.write('warning',line));
    noteRun(plan.provisioning==='cloud' ? {cloud:true} : {script:input.generated[0]?.kind ?? 'yaml', executors:plan.executions.map(entry=>entry.executor),
      users:runMeta(plan,projectFile).users});
    await expandSoapProjects(config,plan,findScript,controller.signal);
    artifacts.capture('effective',config);
    if (process.env.MAXOPERF_SCENARIO_MANIFEST) plan = await bindScenarioManifest(plan, process.env.MAXOPERF_SCENARIO_MANIFEST);
    const checkingTools = plan.services.some(service => service.module === 'install-checker');
    // Later aliases, placement rules or -o overrides can remove the service.
    // An explicit preflight must never fall through to a workload in that case.
    if (options.aliases.includes('install-tools') && !checkingTools)
      throw Error('--install-tools requires an active install-checker service');
    // As in the reference: a local run with nothing to do is a configuration mistake, not a pass.
    if (plan.provisioning === 'local' && !plan.executions.length && plan.services.every(service => service.module === 'monitoring'))
      throw Error("No 'execution' is configured. Did you forget to pass config files?");
    const runId = ipcOptions?.runId ?? process.env.MAXOPERF_RUN_ID ?? randomUUID();
    const runnerId = process.env.MAXOPERF_RUNNER_ID ?? runId;
    const sessionId = ipcOptions?.sessionId ?? randomUUID();
    const controls = new ActiveControlRegistry({runId, sessionId, store:new FileRevisionStore(resolve(artifacts.directory,`control-${runId}`))});
    if (ipcOptions) ipc=await serveControlIpc(controls,ipcOptions);
    // The provider evaluates criteria in the uploaded workload.
    const remoteCriteria = plan.provisioning === 'cloud' && plan.executions.length > 0;
    const criteria = new RunCriteria(remoteCriteria ? {...plan,executions:[],services:[],reporting:[]} : plan, verdict => controller.abort(verdict), consolidatorPercentiles(config), line=>artifacts!.write('warning',line), Boolean(process.env.MAXOPERF_RUN_ID) || platform);
    criteriaRun = criteria;
    if(plan.provisioning==='local' && !process.env.MAXOPERF_RUN_ID) {
      const scenario=plan.executions[0]?.scenario, first=Array.isArray(scenario?.requests) ? scenario.requests[0] : undefined;
      const url=typeof first==='string' ? first : isObject(first) && typeof first.url==='string' ? first.url : undefined;
      const address=[url,scenario?.['default-address']].find(value=>typeof value==='string' && /^https?:\/\/[^/?#$]+($|[/?#])/.test(value));
      const target=typeof address==='string' ? URL.parse(address)?.origin : undefined;
      const file=input.files[0];
      const users=runMeta(plan,projectFile).users;
      local={startedAt:new Date(), project:file ? basename(file).replace(/\.(ya?ml|json)$/,'') : 'workload', criteria,
        ...(users!==undefined && {users}), ...(target && {target})};
    }
    const replay = plan.executions.every(entry => entry.executor === 'external-results-loader');
    const sources = plan.provisioning === 'local' ? resultSources(plan) : undefined;
    output = await createRunOutput(artifacts.directory, settings, criteria, runnerId, replay, Boolean(process.env.MAXOPERF_RUN_ID), sources, platform);
    publishVerdict = await beginSavedVerdict(output.writer.kpiPath,output.writer.errorPath);
    if (replay) sourceVerdict = await importedSourceVerdict(plan.executions.map(entry=>entry.settings),projectFile ? dirname(resolve(projectFile)) : process.cwd());
    if (plan.provisioning === 'cloud' && criteria.reports().length) {
      throw new Error('Local criteria require per-second observations. Configure criteria on the saved hosted test.');
    }
    const panels: TerminalPanel[] = [];
    const terminalSettings = mapping(mapping(config.modules,'modules').console,'console');
    if (plan.provisioning==='local' && !plan.consoleReporterExcluded && !options.quiet && terminalSettings.disable !== true) {
      const initialFilter = terminalSettings.filter === undefined ? 'all' : terminalSettings.filter as TerminalFilter;
      if (!terminalFilters.includes(initialFilter)) throw new Error(`modules.console.filter must be one of ${terminalFilters.join(', ')}`);
      const meta=runMeta(plan,projectFile);
      // A local run names its folder once, in the closing lines.
      const directory=local ? undefined : artifacts && (relative(process.cwd(),artifacts.directory) || '.');
      const described={title:meta.title, meta, ...(directory && {directory:/^[./]/.test(directory) ? directory : './'+directory})};
      // Without a terminal on both ends there is no dashboard: print the rows and the summary instead.
      const dashboard=terminalSettings.mode !== 'plain' && Boolean(process.stdin.isTTY && process.stdout.isTTY);
      terminal=!dashboard ? attachPlainTerminal(output.aggregate,process.stdout,initialFilter,described) : attachTerminal({aggregator:output.aggregate,initialFilter,panels,controls,handoff:{project:projectFile}, evidence:()=>output!.evidence.items(),
        meta, evidenceEnabled:captureEnabled(settings), onStop:()=>{noteStopped();controller.abort(new KeyboardInterrupt());},
        // A second Ctrl+C while the run is still stopping closes the dashboard but lets teardown hooks, child servers and the saved verdict finish; only a bounded wait ends the process.
        onExit:()=>{noteStopped();terminal?.dispose();forced=true;setTimeout(()=>process.exit(130),FORCE_EXIT_MS).unref();}});
      if (terminal.interactive) {
        held = [];
        // The same report a piped run prints, left in the scrollback after the dashboard closes.
        const look=detectLook(process.stdout), columns=Math.max(60,Math.min(process.stdout.columns || 120,120));
        closing=ending=>runSummary(output!.aggregate,{look,columns,filter:initialFilter,meta},{...ending,directory:described.directory});
      }
      terminal.refresh();
    }
    let providerReports: string[] | undefined;
    const result = await runSession(plan, config, {
      terminationSignal:termination.signal,
      onRemoteResults: reports => { providerReports = saveProviderReports(artifacts!.directory,reports); },
      controls, runId, sessionId, runnerId, resultsFile:output.writer.kpiPath, onSourceComplete:index => output!.writer.completeSource(index),
      onSourceWatermark:(index,before)=>output!.writer.advanceSource(index,before),
      monitorPermissions:options.monitorPermissions, runCriteria:criteria,
      beforeReportFlush:()=>output!.finish(), artifactsDir:artifacts.directory, aggregate:output.aggregate, captureErrorBodies:captureEnabled(settings), onSample:async event => { await output!.accept(event); terminal?.refresh(); },
      explicitUserConfig:input.files.length > 0 && input.files.every(path=>!/^https?:\/\//i.test(path)), log:line=>artifacts!.write('info',line), warning:line=>artifacts!.write('warning',line), onPanels:registered=>panels.push(...registered),
      fileSearchPaths:input.files.filter(file=>!/^https?:\/\//i.test(file)).map(file=>dirname(resolve(file))),
      onConfigChange:()=>artifacts!.capture('effective',config),
      entrypoint:projectFile ? resolve(projectFile) : undefined, projectDir: projectFile ? dirname(resolve(projectFile)) : process.cwd(), signal:controller.signal,
    });
    if (termination.signal.aborted) return exitCode;
    const snapshot=k6Snapshot(config,plan);
    if(snapshot!==config)artifacts.capture('effective',snapshot);
    const table=finishSummary({outcome:{}, exitCode:0});
    terminal?.finish('completed',{exitCode:0},table);
    if (checkingTools) {
      artifacts.write('info', 'Tool checks completed');
    } else if (plan.provisioning === 'cloud') {
      artifacts.write('info', providerReports ? `Remote test completed · saved ${providerReports.join(', ')}` : 'Detached · remote run continues');
    } else {
      artifacts.write('info', `Completed · ${result.samples} samples`);
    }
    const stopped = controller.signal.reason;
    verdict = stopped instanceof CriteriaExit && stopped.exitCode === 0
      ? {status:'completed',exit_code:0,reason:'criterion_stop',criterion:stopped.position}
      : {status:'completed',exit_code:0,reason:'completed'};
    exitCode = 0;
    return exitCode;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    noteError(message);
    exitCode = error instanceof CriteriaExit ? error.exitCode : forced ? 130 : error instanceof CliArgumentError ? 2 : 1;
    if (error instanceof CriteriaExit) {
      verdict = error.exitCode === 3 ? {status:'failed',exit_code:3,reason:'criterion_failed',criterion:error.position}
        : {status:'completed',exit_code:0,reason:'criterion_stop',criterion:error.position};
    } else if (error instanceof KeyboardInterrupt) verdict = {status:'interrupted',exit_code:1,reason:'interrupt'};
    if (!termination.signal.aborted) {
      if (reportNativeExit && error instanceof K6Exit) await reportK6Exit(error);
      const ending=verdict.status === 'interrupted' ? {label:'STOPPED', notice:'Stopped before the run finished.'} :
        {...(exitCode && {label:'FAILED · exit '+exitCode}), notice:message, failed:exitCode !== 0};
      const table=finishSummary({outcome:ending, exitCode});
      terminal?.finish(exitCode ? 'failed' : 'completed', {...ending, exitCode}, table);
      logger.write(exitCode ? 'error' : 'info',message);
      // `miniperf URL` needs Java and `miniperf run URL` does not. Not logged: the log hides paths, so the command would not run.
      const address = message.startsWith('Java 8 or newer is required') ? options.configFiles.find(value => /^https?:/i.test(value)) : undefined;
      const parsed = address ? URL.parse(address) : null;
      if (parsed && !parsed.username && !parsed.password) process.stderr.write('To test a URL without Java: '+miniperf+' run ' + shellQuote(address!) + '\n');
    }
    return exitCode;
  } finally {
    try {
      try {
        await output?.finish();
        if (!termination.signal.aborted) {
          if (!artifacts) logger.write('info',`Log file: ${logger.logPath ?? ''}`);
          logger.write(exitCode ? 'warning' : 'info',`Done performing with code: ${exitCode}`);
        }
        if (output && publishVerdict) {
          const streams = output.writer.streamHashes();
          if (!termination.signal.aborted && criteriaRun) {
            try { await publishCriteriaResults(output.writer.kpiPath, criteriaResults(criteriaRun.reports(), {finished:['completed','criterion_stop','criterion_failed'].includes(verdict.reason)})); }
            catch { process.stderr.write('Could not save the rule results.\n'); }
          }
          // A termination signal can also arrive during metadata publication.
          try {
            if (!termination.signal.aborted) await publishVerdict(verdict,streams,sourceVerdict);
            if (termination.signal.aborted) await publishVerdict({status:'interrupted',exit_code:null,reason:'termination',signal:'SIGTERM'},streams);
          } catch { process.stderr.write('Could not retain the original run verdict.\n'); }
        }
        if(local && output && artifacts) {
          const samples=measured();
          await writeRunSummary(artifacts.directory,{schemaVersion:'1.0.0', project:local.project,
            ...(local.target && {target:local.target}), ...(local.users!==undefined && {users:local.users}),
            startedAt:local.startedAt.toISOString(), durationMs:Date.now()-local.startedAt.getTime(),
            criteria:criteriaRows(),
          }).catch(()=>process.stderr.write('Could not save the run summary.\n'));
          const pointer=samples ? await writeLastRun(process.cwd(),artifacts.directory) : undefined;
          const directory=artifacts.directory;
          if(terminal && (samples || verdict.status==='interrupted'))
            after=closingLines({directory, samples, startedAt:local.startedAt.toISOString(), compare:!!pointer?.previous,
              inspect:pointer ? miniperf+' inspect' : miniperf+' inspect '+shellQuote(directory),
              end:verdict.status==='interrupted' ? 'stopped' : exitCode ? 'failed' : 'passed'});
        }
        // Results are saved: the final figures can now stay on screen.
        if (!termination.signal.aborted && !ipcOptions?.sessionId && !process.env.MAXOPERF_RUN_ID) await terminal?.hold();
      } finally {
        terminal?.dispose();
        for (const line of held ?? []) process.stdout.write(line);
        held = undefined;
        if (report) process.stdout.write(report);
        if (after) process.stdout.write(after);
        logger.close(); await ipc?.close();
      }
    } finally {
      // Keep both handlers installed while resources and partial results drain.
      process.off('SIGINT', interrupt); process.off('SIGTERM', interrupt);
      if (termination.signal.aborted) {await sendUsage(exitCode); process.kill(process.pid,'SIGTERM');}
    }
  }
}
