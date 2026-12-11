#!/usr/bin/env node
import {displayNames} from './display-names.js';
import {consolidatorPercentiles} from './consolidator-percentiles.js';
import { randomUUID } from 'node:crypto';
import { ActiveControlRegistry, FileRevisionStore } from './controls/registry.js';
import { serveControlIpc, type ControlIpcOptions } from './controls/ipc.js';
import { bindScenarioManifest } from './scenario-manifest.js';
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { CliArgumentError, defaultConfigLayers, ensurePersonalConfig, expandShorthands, helpText, parseArguments } from './arguments.js';
import { createEarlyLogger, createRunArtifacts, saveProviderReports, type RunArtifacts } from './artifacts.js';
import {cloudPreflight} from './services/hosted.js';
import { compileConfig } from './config.js';
import { defaults } from './defaults.js';
import { lintConfig } from './lint.js';
import { compilePlan, mapping } from './plan.js';
import { createRunOutput, captureEnabled } from './run-output.js';
import { attachTerminal, terminalFilters, type TerminalPanel, type TerminalFilter } from './terminal/index.js';
import { attachPlainTerminal } from './terminal/plain.js';
import {beginSavedVerdict} from './saved-verdict.js';
import type {RunVerdict} from './schemas/run-verdict.js';
import { RunCriteria, CriteriaExit } from './run-criteria.js';
import { KeyboardInterrupt, runSession, resolveBuiltinPlan, resultSources } from './session.js';

function takeControlOptions(): (ControlIpcOptions & {sessionId?:string}) | undefined {
  const {MINIPERF_CONTROL_SOCKET:path, MINIPERF_CONTROL_TOKEN:token, MINIPERF_CONTROL_RUN_ID:expected, MINIPERF_CONTROL_SESSION_ID:sessionId,
    MAXOPERF_RUN_ID:managedRun, MAXOPERF_RUNNER_ID:runnerId} = process.env;
  delete process.env.MINIPERF_CONTROL_TOKEN;
  delete process.env.MINIPERF_CONTROL_SOCKET;
  delete process.env.MINIPERF_CONTROL_SESSION_ID;
  if (path === undefined && token === undefined) return undefined;
  const runId=expected ?? managedRun;
  if (!path || !token || !runnerId || !runId || (managedRun && managedRun !== runId)) throw new Error('Incomplete or conflicting managed control configuration');
  if (sessionId!==undefined && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(sessionId)) throw Error('Invalid control session identifier');
  return {path, token, runId,runnerId,sessionId};
}

async function main(argv: string[]): Promise<number> {
  if (argv[0] === 'tool') {
    const { runPluginTool } = await import('./plugin-tool.js');
    return runPluginTool(argv.slice(1), process.cwd());
  }
  if (argv[0] === 'inspect') {
    const {runInspect}=await import('./inspect.js');return runInspect(argv.slice(1));
  }
  if (argv[0] === 'assistant') {
    const {runAssistantCommand} = await import('./assistant/cli.js');
    const controller = new AbortController();
    const interrupt = () => controller.abort();
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', interrupt);
    try { return await runAssistantCommand(argv.slice(1),process.cwd(),{signal:controller.signal}); }
    finally { process.off('SIGINT', interrupt); process.off('SIGTERM', interrupt); }
  }
  if (argv[0] === 'mcp') {
    const {parseMcpOptions,runMcpServer,mcpUsage} = await import('./mcp.js');
    if (argv.length === 2 && ['--help','-h'].includes(argv[1])) { process.stdout.write(mcpUsage+'\n'); return 0; }
    await runMcpServer(parseMcpOptions(argv.slice(1)));
    return 0;
  }
  const options = parseArguments(argv);
  if (options.help) { process.stdout.write(helpText); return 0; }
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  if (options.version) {
    process.stdout.write(`miniperf ${pkg.version}\n`); return 0;
  }
  const ipcOptions=takeControlOptions();
  const logger = createEarlyLogger({logPath:options.logFile ?? undefined, consoleLevel:options.verbose ? 'debug' : options.quiet ? 'warning' : 'info', verbose: options.verbose});
  const controller = new AbortController();
  const termination = new AbortController();
  const interrupt = (signal: NodeJS.Signals) => {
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
  let ipc: Awaited<ReturnType<typeof serveControlIpc>> | undefined;
  let terminal: ReturnType<typeof attachTerminal> | undefined;
  let output: Awaited<ReturnType<typeof createRunOutput>> | undefined;
  try {
    logger.write('info', `miniperf ${pkg.version}`);
    logger.write('debug', 'Loading configuration');
    const personal = ensurePersonalConfig({noSystemConfigs:options.noSystemConfigs, homeDir:homedir()});
    const {before,after} = defaultConfigLayers({noSystemConfigs:options.noSystemConfigs});
    const input = expandShorthands(options.configFiles);
    const locationsRequested=options.aliases.includes('locations');
    const standaloneDefaults=locationsRequested ? {'cli-aliases':{locations:defaults['cli-aliases'].locations}} : {};
    const compiled = await compileConfig([...(personal ? [personal] : []), ...input.files], {
      defaults:options.noSystemConfigs ? standaloneDefaults : defaults, baseFilesBeforeDefaults:before, baseFiles:after,
      generated:input.generated.map(item => item.config), aliases:options.aliases, overrides:options.overrides,
    });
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
    let plan = resolveBuiltinPlan(compilePlan(config,findScript),config);
    artifacts.capture('effective',config);
    if (process.env.MAXOPERF_SCENARIO_MANIFEST) plan = await bindScenarioManifest(plan, process.env.MAXOPERF_SCENARIO_MANIFEST);
    const runId = ipcOptions?.runId ?? process.env.MAXOPERF_RUN_ID ?? randomUUID();
    const runnerId = process.env.MAXOPERF_RUNNER_ID ?? runId;
    const sessionId = ipcOptions?.sessionId ?? randomUUID();
    const controls = new ActiveControlRegistry({runId, sessionId, store:new FileRevisionStore(resolve(artifacts.directory,`control-${runId}`))});
    if (ipcOptions) ipc=await serveControlIpc(controls,ipcOptions);
    // The provider evaluates criteria in the uploaded workload.
    const remoteCriteria = plan.provisioning === 'cloud' && plan.executions.length > 0;
    const criteria = new RunCriteria(remoteCriteria ? {...plan,executions:[],services:[],reporting:[]} : plan, verdict => controller.abort(verdict), consolidatorPercentiles(config));
    const replay = plan.executions.every(entry => entry.executor === 'external-results-loader');
    const sources = plan.provisioning === 'local' ? resultSources(plan) : undefined;
    output = await createRunOutput(artifacts.directory, settings, criteria, runnerId, replay, Boolean(process.env.MAXOPERF_RUN_ID), sources);
    publishVerdict = await beginSavedVerdict(output.writer.kpiPath,output.writer.errorPath);
    if (plan.provisioning === 'cloud' && criteria.reports().length) {
      throw new Error('Local criteria require per-second observations. Configure criteria on the saved hosted test.');
    }
    const panels: TerminalPanel[] = [];
    const terminalSettings = mapping(mapping(config.modules,'modules').console,'console');
    if (plan.provisioning==='local' && !plan.consoleReporterExcluded && !options.quiet && terminalSettings.disable !== true) {
      const initialFilter = terminalSettings.filter === undefined ? 'all' : terminalSettings.filter as TerminalFilter;
      if (!terminalFilters.includes(initialFilter)) throw new Error(`modules.console.filter must be one of ${terminalFilters.join(', ')}`);
      terminal=terminalSettings.mode === 'plain' ? attachPlainTerminal(output.aggregate,process.stdout,initialFilter) : attachTerminal({aggregator:output.aggregate,initialFilter,panels,controls, evidence:()=>output!.evidence.items(),
        evidenceEnabled:captureEnabled(settings), onStop:()=>controller.abort(new KeyboardInterrupt())});
      terminal.refresh();
    }
    let providerReports: string[] | undefined;
    const result = await runSession(plan, config, {
      terminationSignal:termination.signal,
      onRemoteResults: reports => { providerReports = saveProviderReports(artifacts!.directory,reports); },
      controls, runId, sessionId, runnerId, onSourceComplete:index => output!.writer.completeSource(index),
      onSourceWatermark:(index,before)=>output!.writer.advanceSource(index,before),
      criteriaResults:()=>criteria.reports(), beforeReportFlush:async()=>{await output!.finish(); if (!termination.signal.aborted) criteria.finish(output!.aggregate.cumulativeStartMs);}, artifactsDir:artifacts.directory, aggregate:output.aggregate, captureErrorBodies:captureEnabled(settings), onSample:async event => { await output!.accept(event); terminal?.refresh(); },
      explicitUserConfig:input.files.length > 0 && input.files.every(path=>!/^https?:\/\//i.test(path)), log:line=>artifacts!.write('info',line), warning:line=>artifacts!.write('warning',line), onPanels:registered=>panels.push(...registered),
      fileSearchPaths:input.files.filter(file=>!/^https?:\/\//i.test(file)).map(file=>dirname(resolve(file))),
      onConfigChange:()=>artifacts!.capture('effective',config),
      entrypoint:projectFile ? resolve(projectFile) : undefined, projectDir: projectFile ? dirname(resolve(projectFile)) : process.cwd(), signal:controller.signal,
    });
    if (termination.signal.aborted) return exitCode;
    terminal?.finish('completed');
    if (plan.provisioning === 'cloud') {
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
    exitCode = error instanceof CriteriaExit ? error.exitCode : 1;
    if (error instanceof CriteriaExit) {
      verdict = error.exitCode === 3 ? {status:'failed',exit_code:3,reason:'criterion_failed',criterion:error.position}
        : {status:'completed',exit_code:0,reason:'criterion_stop',criterion:error.position};
    } else if (error instanceof KeyboardInterrupt) verdict = {status:'interrupted',exit_code:1,reason:'interrupt'};
    if (!termination.signal.aborted) {
      terminal?.finish(exitCode ? 'failed' : 'completed');
      logger.write(exitCode ? 'error' : 'info',message);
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
      } finally { terminal?.dispose(); logger.close(); await ipc?.close(); }
      if (output && publishVerdict) {
        const streams = output.writer.streamHashes();
        // A termination signal can also arrive during metadata publication.
        try {
          if (!termination.signal.aborted) await publishVerdict(verdict,streams);
          if (termination.signal.aborted) await publishVerdict({status:'interrupted',exit_code:null,reason:'termination',signal:'SIGTERM'},streams);
        } catch { process.stderr.write('Could not retain the original run verdict.\n'); }
      }
    } finally {
      // Keep both handlers installed while resources and partial results drain.
      process.off('SIGINT', interrupt); process.off('SIGTERM', interrupt);
      if (termination.signal.aborted) process.kill(process.pid,'SIGTERM');
    }
  }
}
try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`miniperf: ${displayNames(error instanceof Error ? error.message : String(error))}\n`);
  process.exitCode = error instanceof CliArgumentError ? 2 : 1;
}
