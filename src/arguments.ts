import {builtinAliases} from './cli-aliases.js';
import {longOption} from './cli-options.js';
import {miniperf} from './command.js';
import {k6References} from './executors/load/k6-modules.js';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import {bundledDefaultsFilename, installedPackageDefaults} from './package-defaults.js';

export class CliArgumentError extends Error {
  readonly exitCode = 2;
  constructor(message: string) {
    super(message);
    this.name = 'CliArgumentError';
  }
}

export interface Arguments {
  configFiles: string[];
  monitorPermissions?: string[];
  aliases: string[];
  overrides: string[];
  logFile: string | null;
  quiet: boolean;
  verbose: boolean;
  noSystemConfigs: boolean;
  help: boolean;
  version: boolean;
}

export const shortHelp = `Usage: miniperf COMMAND [options]

  run FILE|URL     Run a test file, or send requests to a URL
  check [FILE]     Report problems in a test file with line and column
  init             Write a starting test file
  compile [FILE]   Turn English steps into reviewed actions
  inspect [DIR]    Show the last or a saved result
  cloud            Run reviewed projects on MaxoPerf
                   miniperf cloud run FILE   Run a file on MaxoPerf after one approval

Example: ${miniperf} run https://demo.maxoperf.com --users 10 --duration 30s
In CI: ${miniperf} ci
English steps use AI. MiniPerf finds your provider the first time. Change it: ${miniperf} ai use
More: ${miniperf} --help --all
`;

export const helpText = `Usage: miniperf [options] [configs] [-aliases]

Run performance tests from configuration files, URLs, scripts, or result files.

  miniperf sdk scaffold|check                 Create or check an extension with the bundled SDK
  miniperf cloud push|pull|diff|sync|upload-results  Exchange projects and external reports
  miniperf cloud share|unshare|claim|evidence        Manage stored MaxoPerf reports
  miniperf cloud review                    Recover a validated launch review without starting load
  miniperf cloud sources                   List uploaded and restored project revisions
  miniperf cloud compile|compile-status    Generate a separate frozen copy or check its receipt
  miniperf cloud cancel                    Preview and confirm cancellation of a reviewed run
  miniperf cloud status                    Check a reviewed run without starting work
  miniperf cloud run FILE                    Run a file on MaxoPerf after one approval
  miniperf cloud register|run               Review and launch a managed project revision
  miniperf project schema [project|lock|bundle]  Print offline JSON Schema
  miniperf project import-ai                Convert indented instructions to a new journey
  miniperf project import-mcp               Review and import selected workspace methods
  miniperf project tools                    Inspect tools, MCP resources and AI permissions
  miniperf project pin-flows                Review or pin scenario dependencies
  miniperf project freeze [project.yaml]     Preview or save a frozen copy of reviewed AI actions
  miniperf project pack|inspect|diff|unpack  Review and exchange projects offline
  miniperf run URL [--users N] [--duration D] Send requests to a URL with the built-in engine
  miniperf init [--type api|browser|login|load] [--url URL]
                                             Write miniperf.yaml without sending traffic
  miniperf ci                                Run the project files a change could affect
  miniperf ai use                            Choose the AI provider for English steps
  miniperf bench                             Measure API load engines on this machine
  miniperf judge                             Judge an answer with AI (see judge --help)
  miniperf import                            Convert recorded traffic and other test files
  miniperf plugin                            Manage plugins
  miniperf doctor [project.yaml]            Check a journey's local prerequisites
  miniperf ai discover                       Find installed agent commands
  miniperf ai probe                          Preview a synthetic provider check
  miniperf record URL --output FILE          Record a browser journey
  miniperf browser list|install|serve        Manage local browser sessions
  miniperf browser sessions PROVIDER ACTION  Discover or control remote sessions
  miniperf secret set|list|rm NAME            Store local secret values for NAME references
  miniperf project.yaml [run options]        Run a versioned scenario steps project
  miniperf plan|compile|run [project.yaml]   Prepare and execute native journeys
  miniperf runtime serve --frozen FILE      Host and run a reviewed native export
  miniperf connect [connect.yaml]          Expose explicitly allowed local apps and MCP tools
  miniperf check [project.yaml]             Report project problems with line and column
  miniperf watch [check|plan] [project.yaml] Repeat an offline check after each save
  miniperf flow extract project.yaml        Move scenario steps into a reusable flow
  miniperf lsp                              Serve editor completion and diagnostics over stdio
  miniperf monitor replay FILE  Evaluate recorded monitor checks offline
  miniperf inspect --formats  List result file formats and import limits
  miniperf inspect [DIR] [--compare [DIR]] [--html FILE]
                         Inspect the last or a saved run. --compare shows the change.
                         Select samples with --tier=transaction|step|request
  miniperf assistant     Author tests and inspect results
  miniperf tool          Run a command from an installed plugin (see tool --help)
  miniperf mcp           Serve MCP tools over stdio (see mcp --help for workspace and plugin options)

Long options and built-in aliases accept one or two dashes unless noted.
  -install-tools, --install-tools  Check and install configured tools
  --install-tools LIST --tools-dir DIR  Install the engines in LIST (name or name@version, comma separated) into DIR

Options:
  -h, --help               Show the short help and exit
      --all                With --help: show every command
      --version            Show version and exit
      --exclude-failed-transactions  Show percentiles for passing transactions
      --allow-monitor NAME     Authorize a trusted monitor kind (repeatable)
      --allow-unsigned-plugin  Trust reviewed unsigned plugins for this invocation (two dashes only)
  -l, --log PATH           Log file location
  -o, --option PATH=VALUE  Override a configuration value (repeatable)
  -locations               List eligible cloud locations and exit
  -q, --quiet              Print only warnings and errors
  -v, --verbose            Print detailed messages
  -n, --no-system-configs  Skip system and user config files

Journey syntax:   https://miniperf.io/library/docs-journey-syntax.html
Failure criteria: https://miniperf.io/library/docs-failure-criteria.html
`;

const flags = {
  '--quiet':'quiet', '--verbose':'verbose', '--no-system-configs':'noSystemConfigs',
  '--help':'help', '--version':'version',
} as const;
const legacyNames = ['--log','--option',...Object.keys(flags).filter(name=>name!=='--version')];
const fullNames = new Set([...legacyNames,'--allow-monitor','--tools-dir','--version','--exclude-failed-transactions']);

/** Parse argv excluding the executable and script names. */
export function parseArguments(argv: readonly string[]): Arguments {
  const result: Arguments = { configFiles: [], aliases: [], overrides: [], logFile: null, quiet: false, verbose: false, noSystemConfigs: false, help: false, version: false };
  let deferredAlias:string|undefined;
  let positionalOnly = false;
  // A list after --install-tools is an engine list only when --tools-dir names the folder; otherwise it is a config file.
  const hasToolsDir = argv.some(arg => arg !== '--' && /^--tools-dir(=|$)/.test(longOption(arg)));
  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i];
    if (positionalOnly) { result.configFiles.push(arg); continue; }
    if (arg === '--') { positionalOnly = true; continue; }
    const canonical=longOption(arg);
    const option=canonical.split('=',1)[0];
    if(fullNames.has(option))arg=canonical;
    if(canonical==='--tools-dir' || canonical.startsWith('--tools-dir=')){
      const value=canonical==='--tools-dir' ? argv[++i] : canonical.slice(12);
      if(!value)throw new CliArgumentError('--tools-dir requires a folder');
      result.overrides.push(`modules.install-checker.tools-dir=${value}`);
      continue;
    }
    if(canonical.startsWith('--') && Object.hasOwn(builtinAliases,canonical.slice(2))){
      result.aliases.push(canonical.slice(2));
      if(canonical==='--install-tools' && hasToolsDir && argv[i+1] && !argv[i+1].startsWith('-')) result.overrides.push(`modules.install-checker.include=${argv[++i]}`);
      continue;
    }
    if (arg === '--exclude-failed-transactions') {
      result.overrides.push('modules.console.filter=passed');
      continue;
    }
    if (arg.startsWith('--')) {
      const split = arg.indexOf('=');
      const supplied = split < 0 ? arg : arg.slice(0, split);
      const matches = legacyNames.filter(candidate => candidate.startsWith(supplied));
      // Version is an explicit extension; existing abbreviations keep their historical meaning.
      const name = supplied === '--version' ? supplied : matches.length === 1 ? matches[0] : supplied;
      const attached = split < 0 ? undefined : arg.slice(split + 1);
      if (name==='--allow-monitor') {
        const value=attached ?? argv[++i];
        if(!value||!/^[a-z0-9][a-z0-9._:-]*$/.test(value))throw new CliArgumentError('Expected a monitor kind after --allow-monitor');
        (result.monitorPermissions??=[]).push(value);
        continue;
      }
      if (name === '--log' || name === '--option') {
        const value = attached ?? argv[++i];
        if (value === undefined) throw new CliArgumentError(`${name} requires a value`);
        if (name === '--log') result.logFile = value; else result.overrides.push(value);
      } else {
        if (!Object.hasOwn(flags,name)) {
          // A project may define this alias in an included file. compileConfig
          // validates every requested alias before running services or executors.
          if(attached!==undefined || !/^--[a-zA-Z][a-zA-Z0-9._-]+$/.test(name))throw new CliArgumentError(`Unknown option: ${name}`);
          deferredAlias??=name;
          result.aliases.push(name.slice(2));
          continue;
        }
        const flag = flags[name as keyof typeof flags];
        if (attached !== undefined) throw new CliArgumentError(`${name} does not take a value`);
        result[flag] = true;
      }
    } else if (arg.startsWith('-') && arg.length > 2) {
      result.aliases.push(arg.slice(1));
    } else if (arg === '-l' || arg === '-o') {
      const value = argv[++i];
      if (value === undefined) throw new CliArgumentError(`${arg} requires a value`);
      if (arg === '-l') result.logFile = value; else result.overrides.push(value);
    } else if (arg === '-q') result.quiet = true;
    else if (arg === '-v') result.verbose = true;
    else if (arg === '-n') result.noSystemConfigs = true;
    else if (arg === '-h') result.help = true;
    else if (arg.startsWith('-') && arg !== '-') throw new CliArgumentError(`Unknown option: ${arg}`);
    else result.configFiles.push(arg);
  }
  if(hasToolsDir && !result.aliases.includes('install-tools'))throw new CliArgumentError('--tools-dir needs --install-tools');
  if(deferredAlias && (!result.configFiles.length||result.help||result.version))throw new CliArgumentError(`Unknown option: ${deferredAlias}`);
  return result;
}

export interface DefaultConfigOptions {
  projectDir?: string;
  homeDir?: string;
  systemDir?: string;
  noSystemConfigs?: boolean;
}

/** System and installed package documents in basename order, followed by the personal configuration. */
export function defaultConfigLayers(options: DefaultConfigOptions = {}) {
  const before:string[] = [], after:string[] = [];
  if (options.noSystemConfigs) return {before,after,personal:null};
  const systemDir = options.systemDir ?? (process.platform === 'darwin' ? '/usr/local/etc/miniperf.d' : join(process.platform === 'win32' ? process.execPath.slice(0, 2) + '/' : '/', 'etc', 'miniperf.d'));
  const homeDir = options.homeDir ?? homedir();
  let names: string[];
  try { names = readdirSync(systemDir).sort(); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    names = [];
  }
  const files = names.map(name => join(systemDir, name)).filter(path => statSync(path).isFile());
  // Stable sort preserves system, bundled, then installed-package order for equal basenames.
  const entries = [...files, null, ...installedPackageDefaults(options.projectDir ?? process.cwd())];
  const key = (file:string|null) => file===null ? bundledDefaultsFilename : basename(file);
  entries.sort((a,b) => key(a)<key(b) ? -1 : key(a)>key(b) ? 1 : 0);
  let group = before;
  for (const file of entries) {
    if (file===null) group=after;
    else group.push(file);
  }
  const personal = join(homeDir, '.miniperf-rc');
  try { if (statSync(personal).isFile()) return {before,after,personal}; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  return {before,after,personal:null};
}

export function defaultConfigFiles(options: DefaultConfigOptions = {}): string[] {
  const {before,after,personal} = defaultConfigLayers(options);
  return [...before,...after,...(personal ? [personal] : [])];
}

/** Initialize the personal configuration only when absent, preserving concurrent edits. */
export function ensurePersonalConfig(options: Pick<DefaultConfigOptions, 'homeDir' | 'noSystemConfigs'> = {}): string | null {
  if (options.noSystemConfigs) return null;
  const path = join(options.homeDir ?? homedir(), '.miniperf-rc');
  try { writeFileSync(path, '{}\n', { flag: 'wx', mode: 0o600 }); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') return path;
    // An unwritable home (read-only, no permission, missing) must not block a run: continue without a personal file.
    if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS' || code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw error;
  }
  return path;
}

export interface GeneratedConfig {
  kind: 'url' | 'jmx' | 'jtl' | 'k6';
  config: Record<string, unknown>;
}

export function urlRampAction() {
  return { action: 'pause', 'pause-duration': 0, jsr223: [{ language: 'javascript', execute: 'before', 'script-text': `const now = Math.floor(Date.now() / 1000);
const started = Number(props.get('startTime'));
if (!started) props.put('startTime', String(now));
else if (now - started < 60) props.put('throughput', String(Math.max((now - started) * 10, 10)));` }] };
}

/** The engine of a file that runs without YAML. Undefined for any other file and for a missing one. A .js file that
 * does not import or require k6 is refused. */
export function scriptEngine(path:string):'jmeter'|'k6'|undefined{
  if(!/\.(?:jmx|js)$/i.test(path)||!statSync(path,{throwIfNoEntry:false})?.isFile())return;
  if(/\.jmx$/i.test(path))return 'jmeter';
  const text=readFileSync(path,'utf8');
  let k6:boolean;
  // A script that does not parse is k6's to report.
  try{k6=k6References(text,true).imports.some(name=>name==='k6'||name.startsWith('k6/'));}
  catch{k6=/['"`]k6(?:\/[^'"`]*)?['"`]/.test(text);}
  if(!k6)throw Error(path+' is not a k6 script. Name it and its executor in a YAML file: https://miniperf.io/library/ref-executors.html');
  return 'k6';
}

/** Return ordinary inputs and generated configurations in their merge order. */
export function expandShorthands(inputs: readonly string[]): { files: string[]; generated: GeneratedConfig[] } {
  const files: string[] = [], urls: string[] = [], jmx: string[] = [], jtl: string[] = [], k6: string[] = [];
  for (const input of inputs) {
    if (/^https?:/i.test(input)) urls.push(input);
    else if (/\.jmx$/i.test(input)) jmx.push(input);
    else if (/\.jtl$/i.test(input)) jtl.push(input);
    else if (scriptEngine(input) === 'k6') k6.push(input);
    else files.push(input);
  }
  const generated: GeneratedConfig[] = [];
  if (urls.length) generated.push({ kind: 'url', config: {
    execution: [{ concurrency: '${__tstFeedback(Throughput_Limiter,1,${__P(concurrencyCap,1)},2)}', 'hold-for': '2m', throughput: '${__P(throughput,600)}', scenario: 'linear-growth' }],
    scenarios: { 'linear-growth': { 'retrieve-resources': false, timeout: '5s', keepalive: false, requests: [
      urlRampAction(), ...urls,
    ] } },
    modules: { jmeter: { properties: { throughput: 1, concurrencyCap: 500 } } },
  } });
  if (jmx.length) generated.push({ kind: 'jmx', config: { execution: jmx.map(script => ({ executor: 'jmeter', scenario: { script } })) } });
  if (k6.length) generated.push({ kind: 'k6', config: { execution: k6.map(script => ({ executor: 'k6', 'load-source': 'script', scenario: { script } })) } });
  if (jtl.length) generated.push({ kind: 'jtl', config: { execution: jtl.map(file => ({ executor: 'external-results-loader', 'data-file': file })) } });
  return { files, generated };
}
