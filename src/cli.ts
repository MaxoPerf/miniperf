#!/usr/bin/env node
import './installers/playwright-platform.js';
import {existsSync, readFileSync, statSync} from 'node:fs';
import {CliArgumentError, helpText, parseArguments, scriptEngine, shortHelp} from './arguments.js';
import {wrapWords} from './terminal/chart.js';
import {withErrorLink} from './error-docs.js';
import {enginePluginsRan} from './journey/part-limits.js';
import {miniperf} from './command.js';
import {nodeWarning} from './node-version.js';
import {noteError,sendUsage,startUsage} from './usage.js';

const commands = ['assistant','bench','browser','check','ci','cloud','compile','connect','doctor','flow','import','init','inspect','judge','lsp','mcp','monitor','plan','plugin','project','record','run','runtime','sdk','secret','tool','watch'];

async function main(argv: string[]): Promise<number> {
  if(argv.includes('--allow-unsigned-plugin')){
    // Env is inherited by plugin worker processes.
    process.env.MINIPERF_ALLOW_UNSIGNED_PLUGINS='1';
    argv=argv.filter(value=>value!=='--allow-unsigned-plugin');
  }
  const helpFlags=['--help','-help','-h'];
  // Alone, or with only help flags: the short list, and nothing is created.
  if(argv.every(arg=>helpFlags.includes(arg)||arg==='--all')&&(!argv.length||argv.some(arg=>helpFlags.includes(arg)))){
    process.stdout.write(argv.includes('--all')?helpText:shortHelp);return 0;
  }
  const first=argv[0];
  if(process.env.MAXOPERF_MCP_RESOURCE_GRANT!==undefined&&first!=='run'){
    delete process.env.MAXOPERF_MCP_RESOURCE_GRANT;
    throw new CliArgumentError('Managed MCP resource grants require a frozen journey run');
  }
  const positional=first&&!first.startsWith('-')&&/\.(?:ya?ml|json)$/i.test(first);
  if(positional&&(await import('./journey/dispatch.js')).isJourneyFile(first)){
    const {journeyCommand}=await import('./journey/cli.js');
    return journeyCommand('run',argv);
  }
  if (process.env.MAXOPERF_TUNNEL_ORIGINS !== undefined && first !== 'run') {
    delete process.env.MAXOPERF_TUNNEL_ORIGINS;
    throw new CliArgumentError('Managed tunnel origins require a frozen journey run');
  }
  if (first === 'monitor') {
    const usage='Usage: miniperf monitor replay FILE [--timeline]\n       miniperf monitor sources [--plugin PACKAGE]...';
    if (argv.length===2 && ['--help','-help','-h'].includes(argv[1])) {
      process.stdout.write(usage+'\n');
      return 0;
    }
    if (argv[1]==='sources') {
      const plugins:string[]=[];
      for (let i=2;i<argv.length;i+=2) {
        if (!['--plugin','-plugin'].includes(argv[i]) || !argv[i+1]) throw new CliArgumentError(usage);
        plugins.push(argv[i+1]);
      }
      const {monitorSourceRegistry}=await import('./monitor-registry.js');
      process.stdout.write(JSON.stringify(await monitorSourceRegistry(process.cwd(),plugins))+'\n');
      return 0;
    }
    const text=argv.length===4 && ['--timeline','-timeline'].includes(argv[3]);
    if (argv[1]!=='replay' || (argv.length!==3 && !text) || !argv[2]) throw new CliArgumentError(usage);
    const {replayMonitoring}=await import('./monitor-replay.js');
    const report=await replayMonitoring(argv[2]);
    if (text) {
      const {formatBreach}=await import('./monitor-criteria.js');
      process.stdout.write((report.timeline.length ? report.timeline.map(formatBreach).join('\n') : 'No monitor breaches')+'\n');
    } else process.stdout.write(JSON.stringify(report)+'\n');
    return report.exitCode;
  }
  if (first === 'sdk') {
    const commands = new URL('../bin/commands.mjs', import.meta.resolve('@maxoperf/miniperf-sdk'));
    const {sdkCommand} = await import(commands.href);
    await sdkCommand(argv.slice(1), true);
    return 0;
  }
  if (argv[0] === 'connect') return (await import('./connect.js')).connectCommand(argv.slice(1));
  if (argv[0] === 'cloud') return (await import('./journey/cloud.js')).cloudCommand(argv.slice(1));
  if (argv[0] === 'project') return (await import('./journey/exchange.js')).exchangeCommand(argv.slice(1));
  if (argv[0] === 'secret') return (await import('./journey/secret-defaults.js')).secretCommand(argv.slice(1));
  if (argv[0] === 'init') return (await import('./journey/starter.js')).initCommand(argv.slice(1));
  if (argv[0] === 'record') return (await import('./journey/record.js')).recordCommand(argv.slice(1));
  if (argv[0] === 'browser') return (await import('./journey/session-cli.js')).browserCommand(argv.slice(1));
  if (argv[0] === 'runtime') return (await import('./journey/runtime-serve.js')).runtimeCommand(argv.slice(1));
  if (argv[0] === 'doctor') return (await import('./journey/doctor.js')).doctorCommand(argv.slice(1));
  if (argv[0] === 'ai' && argv[1] === 'discover') return (await import('./journey/doctor.js')).discoverCommand(argv.slice(2));
  if (argv[0] === 'ai' && argv[1] === 'use') return (await import('./journey/provider-defaults.js')).useCommand(argv.slice(2));
  if (argv[0] === 'ai' && argv[1] === 'probe') return (await import('./journey/probe.js')).probeCommand(argv.slice(2));
  if (argv[0] === 'ai') {
    const usage='miniperf ai discover    Find installed agent commands\nminiperf ai use PROVIDER [--model NAME] [--endpoint URL] [--api-key-env NAME] [--compile-only|--runtime-only]  Save the AI provider for compile and run\nminiperf ai use NAME --provider PROVIDER [settings] [--compile-only|--runtime-only]  Save an AI profile\nminiperf ai use NAME [--compile-only|--runtime-only]  Make a saved AI profile the default\nminiperf ai use --show [NAME] | --reset [NAME]\nminiperf ai probe       Preview a synthetic provider check';
    if (argv.length === 1 || argv.length === 2 && ['--help','-help','-h'].includes(argv[1])) { process.stdout.write(usage+'\n'); return 0; }
    throw new CliArgumentError('Unknown ai command "'+argv[1]+'".\n'+usage);
  }
  // A bare word that is no file is a mistyped command, not a project to run.
  if (first && /^[a-z]{3,}$/.test(first) && !existsSync(first) && !commands.includes(first)) {
    const close = commands.map(name => [distance(first, name), name] as const).sort((a, b) => a[0] - b[0])[0]!;
    throw new CliArgumentError('Unknown command "'+first+'".'+(close[0] <= 2 ? ' Did you mean "'+close[1]+'"?' : '')+' Run '+miniperf+' --help --all for the list.');
  }
  if (argv[0] === 'ci') return (await import('./journey/ci.js')).ciCommand(argv.slice(1));
  if (['plan','compile','run'].includes(argv[0]) && !argv.some(arg=>['--help','-help','-h'].includes(arg))) {
    // A workload file has no journey. `run` does with it what `miniperf FILE` does.
    const {projectKind,refuseJourneyOptions,takesNoValue}=await import('./journey/dispatch.js');
    // The value of an option is not a file name.
    const args=argv.slice(1), bare=args.filter((_,at)=>!['-o','--option','-l','--log'].includes(args[at-1]!)), named=bare.filter(arg=>/\.(?:ya?ml|json)$/i.test(arg)&&statSync(arg,{throwIfNoEntry:false})?.isFile());
    const files=named.length?named:bare.every(arg=>arg.startsWith('-'))&&existsSync('miniperf.yaml')?['miniperf.yaml']:[];
    const kinds=files.map(file=>{try{return projectKind(readFileSync(file,'utf8'));}catch{return undefined;}});
    // A named journey wins. Otherwise a JMeter plan or a k6 script is the workload, unless it may be the value of an option.
    const workload=kinds.includes('journey')?undefined:files[kinds.indexOf('workload')]??
      args.find((arg,at)=>(!args[at-1]?.startsWith('-')||takesNoValue(args[at-1]!))&&scriptEngine(arg));
    if(workload!==undefined){
      const {shellQuote}=await import('./journey/failures.js');
      if(argv[0]!=='run')throw new Error(workload+' is a workload file with no steps to plan or compile. Run it with: '+miniperf+' run '+shellQuote(workload));
      refuseJourneyOptions(args,workload);
      return nativeCommand(named.length?args:[...files,...args]);
    }
  }
  if (['plan','compile','run'].includes(argv[0])) {
    const {journeyCommand}=await import('./journey/cli.js');
    return journeyCommand(argv[0],argv.slice(1));
  }
  if (argv[0] === 'bench') return (await import('./bench-cli.js')).benchCommand(argv.slice(1));
  if (argv[0] === 'judge') {const {judgeCommand}=await import('./journey/judge-cli.js');return judgeCommand(argv.slice(1));}
  if (argv[0] === 'check') return (await import('./editor/cli.js')).checkCommand(argv.slice(1));
  if (argv[0] === 'watch') return (await import('./editor/cli.js')).watchCommand(argv.slice(1));
  if (argv[0] === 'flow') return (await import('./editor/cli.js')).flowCommand(argv.slice(1));
  if (argv[0] === 'lsp') {
    if (argv.length === 2 && ['--help','-help','-h'].includes(argv[1])) { process.stdout.write('Usage: miniperf lsp [--stdio]\n'); return 0; }
    if (argv.slice(1).some(value=>value!=='--stdio'&&value!=='-stdio')) throw new CliArgumentError('Usage: miniperf lsp [--stdio]');
    return (await import('./editor/lsp.js')).serveLanguage();
  }
  if (argv[0] === 'plugin') return (await import('./plugin-registry.js')).runPluginCommand(argv.slice(1), process.cwd());
  if (argv[0] === 'tool') {
    const { runPluginTool } = await import('./plugin-tool.js');
    return runPluginTool(argv.slice(1), process.cwd());
  }
  if (argv[0] === 'import') {
    const {runImport,importUsage}=await import('./import-cli.js');
    if (argv.length === 2 && ['--help','-help','-h'].includes(argv[1])) { process.stdout.write(importUsage+'\n'); return 0; }
    return runImport(argv.slice(1));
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
    if (argv.length === 2 && ['--help','-help','-h'].includes(argv[1])) { process.stdout.write(mcpUsage+'\nRead miniperf://skill for workflows and miniperf://tools for the built-in reference. Use tools/list for enabled tools.\n'); return 0; }
    await runMcpServer(parseMcpOptions(argv.slice(1)));
    return 0;
  }
  return nativeCommand(argv,positional);
}
/** `miniperf [options] [configs]`: workloads, URLs for JMeter, scripts and result files. */
async function nativeCommand(argv: string[], positional?: boolean|''): Promise<number> {
  const options = parseArguments(argv);
  if (options.help) { process.stdout.write(shortHelp); return 0; }
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  if (options.version) {
    process.stdout.write(`miniperf ${pkg.version}\n`); return 0;
  }
  const rest=positional?options.configFiles.slice(1):options.configFiles;
  if(rest.length&&rest.some((await import('./journey/dispatch.js')).isJourneyFile))
    throw new CliArgumentError('Supply only one native project, followed by its run options.');
  // Here, because the log of a run hides the path of the address in this error.
  options.configFiles.forEach(scriptEngine);
  const {runCli} = await import('./run-cli.js');
  return runCli(options,pkg.version);
}
// Edit distance, for "did you mean" on a mistyped command.
function distance(a: string, b: string): number {
  let row = [...Array(b.length+1).keys()];
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j-1]!+1, row[j]!+1, row[j-1]! + (a[i-1] === b[j-1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}
const argv = process.argv.slice(2);
startUsage(argv, commands);
const oldNode = nodeWarning(process.versions.node);
if (oldNode) process.stderr.write('Warning: ' + oldNode + '\n');
// On a terminal, help and checklists wrap between words. Piped output is left alone.
const wrapped = (stream: NodeJS.WriteStream, text: string) => stream.isTTY ? wrapWords(text, Math.max(40, stream.columns || 80)).join('\n') : text;
if (process.stdout.isTTY && !argv.includes('--json') && (argv[0] === 'doctor' || argv.some(arg => ['--help','-help','-h'].includes(arg)))) {
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: unknown, ...rest: never[]) => write(typeof chunk === 'string' ? wrapped(process.stdout, chunk) : chunk as Uint8Array, ...rest)) as typeof process.stdout.write;
}
try {
  process.exitCode = await main(argv);
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  noteError(message);
  process.stderr.write(wrapped(process.stderr, withErrorLink(`miniperf: ${message}`)) + '\n');
  // A --json caller reads stdout: give it the failure there too.
  if ((argv[0] === 'run' || argv[0] === 'runtime') && (argv.includes('--json') || argv.includes('-json'))) {
    const {published} = await import('./schemas/index.js');
    process.stdout.write(JSON.stringify(published('run-error', {schemaVersion:'1.0.0', error:message})) + '\n');
  }
  // A failed criterion is a verdict (3), not a tool failure.
  const usageError = error instanceof CliArgumentError || String((error as {code?:unknown})?.code).startsWith('ERR_PARSE_ARGS');
  process.exitCode = usageError ? 2 : (error as {exitCode?:unknown})?.exitCode === 3 ? 3 : 1;
}
// The command is over: one anonymous usage event, which waits one second at most.
await sendUsage(Number(process.exitCode ?? 0));
// Only now, after every file of the command ran. It fires only if something still keeps the process open.
if (enginePluginsRan) setTimeout(() => { process.stderr.write('A plugin left work running. Closing.\n'); process.exit(); }, 5000).unref();
