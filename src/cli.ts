#!/usr/bin/env node
import {readFileSync} from 'node:fs';
import {CliArgumentError, helpText, parseArguments} from './arguments.js';
import {displayNames} from './display-names.js';

async function main(argv: string[]): Promise<number> {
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
    const usage='Usage: miniperf monitor replay FILE';
    if (argv.length===2 && ['--help','-help','-h'].includes(argv[1])) {
      process.stdout.write(usage+'\n');
      return 0;
    }
    if (argv[1]!=='replay' || argv.length!==3 || !argv[2]) throw new CliArgumentError(usage);
    const {replayMonitoring}=await import('./monitor-replay.js');
    const report=await replayMonitoring(argv[2]);
    process.stdout.write(JSON.stringify(report)+'\n');
    return report.exitCode;
  }
  if (first === 'sdk') {
    const commands = new URL('../bin/commands.mjs', import.meta.resolve('@maxoperf/miniperf-sdk'));
    const {sdkCommand} = await import(commands.href);
    await sdkCommand(argv.slice(1), true);
    return 0;
  }
  if (argv[0] === 'cloud') return (await import('./journey/cloud.js')).cloudCommand(argv.slice(1));
  if (argv[0] === 'project') return (await import('./journey/exchange.js')).exchangeCommand(argv.slice(1));
  if (argv[0] === 'init') return (await import('./journey/starter.js')).initCommand(argv.slice(1));
  if (argv[0] === 'record') return (await import('./journey/record.js')).recordCommand(argv.slice(1));
  if (argv[0] === 'doctor') return (await import('./journey/doctor.js')).doctorCommand(argv.slice(1));
  if (argv[0] === 'ai' && argv[1] === 'discover') return (await import('./journey/doctor.js')).discoverCommand(argv.slice(2));
  if (argv[0] === 'ai' && argv[1] === 'probe') return (await import('./journey/probe.js')).probeCommand(argv.slice(2));
  if (['plan','compile','run'].includes(argv[0])) {
    const {journeyCommand}=await import('./journey/cli.js');
    return journeyCommand(argv[0],argv.slice(1));
  }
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
    if (argv.length === 2 && ['--help','-help','-h'].includes(argv[1])) { process.stdout.write(mcpUsage+'\nRead miniperf://skill for workflows and miniperf://tools for the built-in reference. Use tools/list for enabled tools.\n'); return 0; }
    await runMcpServer(parseMcpOptions(argv.slice(1)));
    return 0;
  }
  const options = parseArguments(argv);
  if (options.help) { process.stdout.write(helpText); return 0; }
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  if (options.version) {
    process.stdout.write(`miniperf ${pkg.version}\n`); return 0;
  }
  const rest=positional?options.configFiles.slice(1):options.configFiles;
  if(rest.length&&rest.some((await import('./journey/dispatch.js')).isJourneyFile))
    throw new CliArgumentError('Supply only one native project, followed by its run options.');
  const {runCli} = await import('./run-cli.js');
  return runCli(options,pkg.version);
}
try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`miniperf: ${displayNames(error instanceof Error ? error.message : String(error))}\n`);
  process.exitCode = error instanceof CliArgumentError ? 2 : 1;
}
