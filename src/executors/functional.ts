import type {Readable} from 'node:stream';
import {pytestArgs} from './functional/pytest-options.js';
import {playwrightOptions} from './functional/playwright-options.js';
import { newmanOptions } from './functional/newman-options.js';
import { wdioConfig, type WdioAttempts } from './functional/wdio.js';
import {seleniumFeederRun, seleniumMissingSourceScript, type FeederRow} from './functional/selenium-feeders.js';
import {fileURLToPath} from 'node:url';
import { recordingEnvironment, seleniumEnvironment } from '../services/proxy-recorder.js';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join, relative, resolve } from 'node:path';
import { newmanExchange, newmanReporter, prepareNewmanReporter, readNewmanLive } from './functional/newman-evidence.js';
import { liveCases, livePytestPlugin, loadsPytestLive, preparePytestLive } from './functional/live-cases.js';
import { dotnetEnvironment, prepareDotnetLoad, standaloneAssembly, usesDotnetLoad } from './functional/dotnet-load.js';
import {prepareJunit} from './functional/junit-source.js';
import {prepareTestng,saveTestngReport} from './functional/testng-source.js';
import { prepareRobotIterations, robotLoad } from './functional/robot-iterations.js';
import { newmanItems, readNewmanCase, readJUnitCases, readPlaywrightCases, readTrxCases, caseEvents, type FunctionalCase } from './functional/readers.js';
import { preparePytestSelection, pytestSelectionEnv, selectionPluginArgs, type PytestCase, type PytestFramework } from './functional/pytest-discovery.js';
import { caseFilePattern, isolationReporter, literalPattern, type PlaywrightCase } from './functional/playwright-discovery.js';
import { readMochaCases } from './import-mocha.js';
import { mochaLoad, prepareMochaIterations } from './functional/mocha-iterations.js';
import { selectedMochaArgs, selectedMochaResult, type MochaCase } from './functional/mocha-discovery.js';
import { metricsReporter, playwrightMetricsEnv } from './functional/playwright-metrics.js';
import { apiritifPlugin, collectApiritifCapture, prepareApiritifCapture } from './functional/apiritif-evidence.js';
import { apiritifCases, drainApiritif, finishApiritif, prepareApiritif } from './functional/apiritif-iterations.js';
import { platformResults } from '../result-profile.js';
import { withSeleniumIdentity, seleniumRunner, seleniumRunnerSettings, type SeleniumRunner } from './functional/selenium-dispatch.js';
import { checkSafariCapabilities, seleniumScenario } from './functional/selenium-actions.js';
import { seleniumScript } from './functional/selenium-runtime.js';
import {allocateSeleniumSession, type SeleniumSession} from './functional/selenium-provider.js';
import { readSeleniumTransactions, seleniumRequestLabel, type SeleniumResult } from './functional/selenium-results.js';
import { observedFailures } from './functional/trace.js';
import { stringify as stringifyYaml } from 'yaml';
import { durationMs } from '../plan.js';
import { pythonChildEnvironment } from '../prerequisites/python-environment.js';
import { ensureBrowser, ensureJunitJar, ensureRuntime } from '../installers/runtimes.js';
import { installPlaywrightBrowsers, seleniumBrowsers, seleniumBrowserSetup, withPathFirst } from './functional/browser-names.js';
import { functionalCommand, isFunctionalTool, resolveFunctionalTool, resolvePytestPackages, windowsScript } from '../prerequisites/functional.js';
import { stableLabelCatalogId, errorSignature, reasonPhrase } from '../error-identity.js';
import type { LifecycleContext, LifecycleInstance, LifecycleModule } from '@maxoperf/miniperf-sdk';

const seleniumRow = Symbol('Selenium feeder row');
type Execution = { [seleniumRunnerSettings]?:(runner:SeleniumRunner)=>Record<string,unknown>; [seleniumRow]?:FeederRow; fileSearchPaths?:readonly string[]; publishUrl?:unknown; scenario: Record<string, unknown>; scenarioName?: string; scenarioId?: string; projectDir?: string; artifactsDir?: string; moduleSettings?: Record<string, unknown>; settings?: Record<string, unknown>; captureErrorBodies?: boolean; functionalMode?: boolean; artifactStem?: string; onApiritifWatermark?: (before:number)=>Promise<void>; onSeleniumWatermark?: (before:number)=>Promise<void>; runId?: string; sessionId?: string; runnerId?: string };
function asExecution(config: unknown, executor: string): Execution {
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Functional execution requires a configuration');
  const value = config as Execution;
  if (!value.scenario || typeof value.scenario !== 'object' || (!(typeof value.scenario.script === 'string' && value.scenario.script) && !(['apiritif', 'selenium'].includes(executor) && Array.isArray(value.scenario.requests) && value.scenario.requests.length))) throw new Error('Functional execution requires scenario.script or supported generated requests');
  return value;
}
// Keep independent, bounded streams so a verbose test cannot crowd out its
// error output. Decode chunks across UTF-8 boundaries and drain after the cap.
function diagnostics(stream:Readable|null) {
  let text='';
  stream?.setEncoding('utf8').on('data',(chunk:string)=>{
    if(text.length<=8192) text+=chunk.slice(0,8193-text.length);
  });
  return ()=>text;
}

function formatDiagnostics(stdout:string,stderr:string){
  const excerpt=(label:string,text:string,other:string)=>{
    const limit=8192-Math.min(other.trim().length,4096);
    const value=text.trim();
    if(!value) return '';
    if(value.length<=limit) return label+':\n'+value;
    const end=/[\uD800-\uDBFF]/.test(value[limit-1])?limit-1:limit;
    return label+':\n'+value.slice(0,end)+' [truncated]';
  };
  return [excerpt('STDOUT',stdout,stderr),excerpt('STDERR',stderr,stdout)].filter(Boolean).join('\n');
}

function moduleFor(requestedExecutor: 'pytest' | 'playwright' | 'mocha' | 'newman' | 'robot' | 'junit' | 'testng' | 'nunit' | 'xunit' | 'selenium' | 'apiritif' | 'wdio', selectedCase?: PlaywrightCase, pytestCase?: PytestCase, mochaCase?: MochaCase): LifecycleModule {
  return { create(config, context) {
    const execution = asExecution(config, requestedExecutor);
    const load = execution.settings ?? (execution as unknown as Record<string, unknown>);
    if (requestedExecutor !== 'selenium' || pytestCase) return create(execution,load,requestedExecutor);
    return seleniumRunner(execution.scenario.script,load,execution.projectDir ?? process.cwd(),context?.signal).then(async runner => {
      const moduleSettings = {...execution.moduleSettings,...execution[seleniumRunnerSettings]?.(runner)};
      // Apiritif in browser mode uses our Selenium generator and pytest lifecycle, not HTTP generation.
      if (runner === 'apiritif') {
        // A single authored Python script goes through Apiritif so that each request is a result.
        const single = platformResults() && !execution.functionalMode && !moduleSettings.caseIsolation &&
          Number(load.concurrency ?? 1) === 1 && Number(load.iterations ?? 1) === 1 &&
          durationMs(load['hold-for'] ?? 0) === 0 && durationMs(load['ramp-up'] ?? 0) === 0 &&
          String(execution.scenario.script ?? '').toLowerCase().endsWith('.py');
        if (single) return withSeleniumIdentity(await create({...execution,moduleSettings},load,'apiritif'));
        return create({...execution,moduleSettings},load,'selenium');
      }
      return withSeleniumIdentity(await create({...execution,moduleSettings},load,runner));
    });
  } };

  function create(execution:Execution, load:Record<string,unknown>, executor:typeof requestedExecutor): LifecycleInstance | Promise<LifecycleInstance> {
    if (executor === 'testng' && typeof execution.scenario.script !== 'string') throw new Error('TestNG requires scenario.script');
    const wrappedTestng = executor === 'testng' && (requestedExecutor === 'selenium' || String(execution.scenario.script).endsWith('.java') ||
      typeof execution.moduleSettings?.testngClasspath !== 'string' ||
      !execution.moduleSettings?.testClass || (load.iterations !== undefined && load.iterations !== 1) || load['hold-for'] !== undefined || load['testng-xml'] !== undefined);
    const platform = platformResults();
    const generated = (executor === 'apiritif' || executor === 'selenium') && !execution.scenario.script;
    const python = executor === 'pytest' || executor === 'selenium' || executor === 'apiritif';
    const isolated = (python || executor === 'playwright' || executor === 'mocha') && execution.moduleSettings?.caseIsolation === true;
    // Apiritif's own load scheduler runs generated requests, and authored scripts when the host asks for results per request.
    const apiritifLoad = executor === 'apiritif' && !isolated && (generated || (platform && String(execution.scenario.script).endsWith('.py') &&
      (!execution.functionalMode || Number(load.concurrency ?? 1) > 1 || Number(load.iterations ?? 1) > 1 || durationMs(load['hold-for'] ?? 0) > 0 || durationMs(load['ramp-up'] ?? 0) > 0)));
    if (isolated && (generated || ((executor === 'selenium' || executor === 'apiritif') && execution.scenario.requests !== undefined))) throw new Error('Generated requests cannot use isolated case dispatch');
    if (isolated && (!execution.runId || !execution.sessionId || !execution.runnerId || !execution.scenarioId)) throw new Error('Isolated case dispatch requires run, session, runner and scenario scope');
    // Isolated cases already have an outer scheduler. Never fan them out again.
    const wholePytest = executor === 'pytest' && !isolated && !pytestCase;
    if (executor==='pytest' && isolated && execution.scenario['additional-args']!==undefined)
      throw Error('pytest selection requires whole-suite execution');
    const pytestOptions=wholePytest ? pytestArgs(load.concurrency,execution.scenario['additional-args']) : [];
    const playwright = executor === 'playwright' ? playwrightOptions(execution.scenario,isolated ? {} : load) : undefined;
    const sources = execution.scenario['data-sources'];
    const feedsSelenium = generated && executor === 'selenium' && sources !== undefined && !(Array.isArray(sources) && !sources.length);
    const robot = executor === 'robot' ? robotLoad(load) : undefined;
    const mocha = executor==='mocha' && !isolated && !mochaCase ? mochaLoad(load,execution.scenario,execution.moduleSettings ?? {}) : undefined;
    const scheduledDotnet=usesDotnetLoad(executor,load);
    // Generated journeys and Python suites get their users and repeats from one pytest process per journey.
    const holdMs = executor === 'selenium' ? durationMs(load['hold-for'] ?? 0) : 0, rampMs = executor === 'selenium' ? durationMs(load['ramp-up'] ?? 0) : 0;
    const users = load.concurrency ?? 1, repeats = load.iterations ?? (holdMs ? Infinity : 1);
    if (generated && executor === 'selenium' && String(execution.scenario.browser).toLowerCase() === 'safari') {
      // Safari permits a single, visible WebDriver session. Reject before creating a user cohort.
      checkSafariCapabilities(execution.scenario.capabilities ?? {});
      if (users !== 1) throw new Error('Safari supports only one user at a time');
      const options = execution.moduleSettings ?? {};
      for (const key of ['headless', 'noSandbox', 'chromeBinary', 'chromedriver', 'driverPath', 'firefoxBinary', 'geckodriver', 'geckodriverPath']) {
        if (key === 'headless' || key === 'noSandbox' ? options[key] === true : options[key] !== undefined)
          throw new Error(`Safari does not support modules.selenium.${key}`);
      }
      if (process.platform !== 'darwin') throw new Error('Safari requires macOS and safaridriver with Remote Automation enabled');
    }
    const seleniumLoad = executor === 'selenium' && !isolated && !pytestCase &&
      (feedsSelenium || users !== 1 || repeats !== 1 || rampMs !== 0 || holdMs !== 0);
    if (seleniumLoad) for (const key of ['concurrency', 'iterations']) {
      const value = load[key];
      if (value !== undefined && value !== null && !(typeof value === 'number' && Number.isSafeInteger(value) && value > 0))
        throw new Error(`${executor} unsupported execution setting ${key}`);
    }
    for (const key of ['iterations', 'concurrency', 'throughput', 'ramp-up', 'hold-for', 'steps']) {
      if (seleniumLoad && key !== 'throughput' && key !== 'steps') continue;
      if (playwright && !isolated && (key === 'iterations' || key === 'concurrency')) continue;
      if (key === 'concurrency' && wholePytest) continue;
      if (executor === 'newman' && key === 'iterations') continue;
      if (scheduledDotnet && ['iterations','concurrency','ramp-up','hold-for'].includes(key)) continue;
      if ((wrappedTestng || executor === 'junit') && (key === 'iterations' || key === 'hold-for')) continue;
      if ((robot || mocha) && (key === 'iterations' || key === 'hold-for')) continue;
      const value = load[key];
      if (apiritifLoad && (key === 'ramp-up' || key === 'hold-for')) continue;
      if (apiritifLoad && ['concurrency','iterations'].includes(key) && typeof value === 'number' && Number.isSafeInteger(value) && value > 0) continue;
      if (robot && key === 'concurrency' && typeof value === 'number' && Number.isSafeInteger(value) && value > 0) continue;
      if (value !== undefined && value !== null && !((key === 'iterations' || key === 'concurrency') ? (key === 'concurrency' && isolated ? Number.isSafeInteger(value) && (value as number) > 0 : value === 1) : value === 0)) throw new Error(`${executor} unsupported execution setting ${key}`);
    }
    if (seleniumLoad) {
      const {'data-sources':_sources, ...rest} = execution.scenario;
      const scenario = feedsSelenium ? rest : execution.scenario;
      const options = {projectDir:execution.projectDir ?? process.cwd(), searchPaths:execution.fileSearchPaths ?? [], functionalMode:execution.functionalMode === true,
        advance:platform && holdMs > 0 && (generated || String(execution.scenario.script ?? '').toLowerCase().endsWith('.py') || load.runner === 'apiritif') ? execution.onSeleniumWatermark : undefined};
      // A journey that already has its row is the single-process form of this run.
      const single = {...load,concurrency:1,iterations:1,'hold-for':0,'ramp-up':0};
      return seleniumFeederRun(feedsSelenium ? sources : undefined, options,
        {concurrency:Number(users),iterations:Number(repeats),holdMs,rampMs},
        async (feederRow,ctx) => functionalExecutors.selenium.create({...execution, scenario, [seleniumRow]:feederRow, settings:single},ctx));
    }
    const settings = execution.moduleSettings ?? {};
    if (settings.command !== undefined && typeof settings.command !== 'string') throw new Error('command must be a string');
    if (settings.command !== undefined && settings.path !== undefined && isFunctionalTool(executor)) throw new Error('Specify either command or path for the functional executor');
    const robotInterpreter = robot ? settings.interpreter : undefined;
    if (robotInterpreter !== undefined && (typeof robotInterpreter !== 'string' || !robotInterpreter.trim())) throw new Error('Robot interpreter must be an executable name or path');
    if (robotInterpreter && (settings.command !== undefined || settings.path !== undefined)) throw new Error('Specify one Robot interpreter, command or path');
    let command = robotInterpreter ?? (settings.command as string | undefined) ?? (['junit', 'testng'].includes(executor) ? 'java' : ['nunit', 'xunit'].includes(executor) ? 'dotnet' : ['selenium', 'apiritif'].includes(executor) ? 'pytest' : executor);
    const prepareCommand = !robotInterpreter && settings.command === undefined && isFunctionalTool(executor)
      ? async (workDir: string, context: LifecycleContext) => (await resolveFunctionalTool(executor, settings, workDir, context.signal)).path
      : settings.command === undefined && (executor === 'selenium' || executor === 'apiritif')
        ? async (workDir: string, context: LifecycleContext) => (await resolvePytestPackages(executor, settings, workDir, context.signal)).path
        // The project's own Playwright and WebdriverIO are NAME.cmd on Windows, which spawn cannot start: Node runs the script behind it.
        : settings.command === undefined && process.platform === 'win32' && (executor === 'playwright' || executor === 'wdio')
          ? async () => await windowsScript(executor, process.env.PATH ?? '') ?? command
          : undefined;
    if (['nunit','xunit'].includes(executor) && settings.testFilter !== undefined && typeof settings.testFilter !== 'string') throw new Error('testFilter must be a string');
    // Without a console jar of the user's, MiniPerf brings JUnit's own.
    if (executor === 'junit' && settings.consoleJar !== undefined && typeof settings.consoleJar !== 'string') throw new Error('JUnit moduleSettings.consoleJar must be a path');
    if (executor === 'testng' && !wrappedTestng && (typeof settings.testngClasspath !== 'string' || typeof settings.testClass !== 'string')) throw new Error('TestNG requires moduleSettings.testngClasspath and testClass');
    const cwd = resolve(execution.projectDir ?? process.cwd());
    let script = generated ? '' : resolve(cwd, execution.scenario.script as string);
    const scenarioId = execution.scenarioId ?? execution.scenarioName ?? 'local';
    if (isolated) return import('./functional/cohort.js').then(({isolatedCaseModule}) => isolatedCaseModule({scenario:execution.scenario,executor: requestedExecutor === 'selenium' && python ? 'selenium' : executor as PytestFramework|'playwright'|'mocha',captureErrorBodies:execution.captureErrorBodies,script,projectDir:cwd,command,prepareCommand,isolated:true,runId:execution.runId!,sessionId:execution.sessionId!,runnerId:execution.runnerId!,scenarioId,scenarioRef:execution.scenarioName,initialConcurrency:typeof load.concurrency === 'number' ? load.concurrency : 1}));
    let dotnet: Awaited<ReturnType<typeof prepareDotnetLoad>> | undefined;
    let junit: Awaited<ReturnType<typeof prepareJunit>> | undefined;
    let testng: Awaited<ReturnType<typeof prepareTestng>> | undefined;
    let mochaIterations: Awaited<ReturnType<typeof prepareMochaIterations>> | undefined;
    let newmanArgs: string[] = [];
    let robotVariables: string | undefined;
    let robotIterations: Awaited<ReturnType<typeof prepareRobotIterations>> | undefined;
    // The host captures failed exchanges itself when it names a sink and an artifact stem.
    const apiritifCapture = executor === 'apiritif' && execution.captureErrorBodies === true && process.platform !== 'win32' &&
      !(platform && process.env.MAXOPERF_ERROR_BODY_SINK === '1' && execution.artifactStem);
    let captureDone: Promise<void> | undefined;
    let captureError: Error | undefined;
    let apiritifRun: Awaited<ReturnType<typeof prepareApiritif>> | undefined;
    const missingSource = execution[seleniumRow]?.missingPath;
    let observedMissingSource = false;
    let publishEnvironment:Record<string,string>|undefined;
    let missingCaptureBrowser: 'Firefox' | 'Safari' | undefined;
    let browserSetup: Awaited<ReturnType<typeof seleniumBrowserSetup>> | undefined;
      let seleniumTransactions: {path: string; labels: string[]} | undefined;
    let providerSession: SeleniumSession | undefined;
    let dir = '', child: ChildProcess | undefined, close: Promise<{ code: number | null; signal: NodeJS.Signals | null }> | undefined;
    let stdout=()=>'', stderr=()=>'', processed = false, done = false;
    let launchError: Error | undefined;
    let playwrightFailure=false, filteredPlaywright=false;
    let live: ReturnType<typeof liveCases> | undefined;
    let completedNewmanFailures = false, completedMochaFailure = false, completedPytestFailures = 0, reportedFailure = false;
    const identity = {scenarioId, ...(execution.scenarioName ? {scenarioRef:execution.scenarioName} : {}), executor:requestedExecutor};
    // Under the platform profile a failed case is a result, and a sample always names its users.
    const profiled = (outer: LifecycleContext): LifecycleContext => !platform ? outer : Object.assign(Object.create(outer), {emit: async (event: Parameters<LifecycleContext['emit']>[0]) => {
      if (event.kind === 'functional-case' && (event.status === 'failed' || event.status === 'broken')) reportedFailure = true;
      if ('sampleKind' in event && event.sampleKind && (event as {concurrency?: number}).concurrency === undefined)
        return outer.emit({...event, concurrency:Number(load.concurrency ?? 1), partitionId:'users'} as typeof event);
      return outer.emit(event);
    }});
    return {
      async prepare(context) {
        dir = await mkdtemp(join(tmpdir(), 'miniperf-functional-'));
        // A JDK (JUnit and TestNG compile) or the .NET SDK that is not on PATH comes from the MiniPerf cache.
        if (settings.command === undefined && ['junit', 'testng'].includes(executor)) await ensureRuntime('java', {signal: context.signal});
        if (settings.command === undefined && ['nunit', 'xunit'].includes(executor)) await ensureRuntime('dotnet', {signal: context.signal});
        // Browsers and drivers: the ones that a test names are installed on first use and run from the MiniPerf cache.
        if (executor === 'playwright' && settings.command === undefined) browserSetup = { dirs: [], env: await installPlaywrightBrowsers(command, cwd, process.env, context.signal) };
        if (requestedExecutor === 'selenium' && !generated && settings.remoteUrl === undefined && settings.provider === undefined) browserSetup = await seleniumBrowserSetup(await seleniumBrowsers(script), context.signal);
        if (executor === 'apiritif' && !generated && !script.endsWith('.py') && !(await stat(script)).isDirectory())
          throw new Error('Apiritif requires a Python pytest script or directory');
        if (executor === 'newman') {
          newmanArgs = await newmanOptions(execution.scenario,load.iterations,cwd,dir);
          await prepareNewmanReporter(dir,execution.captureErrorBodies !== false);
          live = liveCases(dir, line => readNewmanLive(line, {scenarioId,scenarioRef:execution.scenarioName,executor}, execution.captureErrorBodies !== false));
        }
        // Without the plugin, every case of pytest comes at the end.
        if (wholePytest && await preparePytestLive(dir).then(() => true, () => false)) {
          live = liveCases(dir, line => {
            const {timestamp, case:xml} = JSON.parse(line);
            const [item] = readJUnitCases(`<testsuite timestamp="${timestamp}">${xml}</testsuite>`);
            return {key:item.label, events:caseEvents([{...item, timestampAtEnd:true}], identity)};
          });
        }
        if (mocha) mochaIterations=await prepareMochaIterations(dir,cwd,script,mocha,{scenarioId,scenarioRef:execution.scenarioName,executor:requestedExecutor});
        if (pytestCase) await preparePytestSelection(dir);
        if (executor === 'junit') junit = await prepareJunit(dir,script,cwd,command,settings.consoleJar === undefined ? {...settings,consoleJar:await ensureJunitJar({signal:context.signal})} : settings,execution.scenario,load,context.signal);
        if (executor === 'testng') testng = await prepareTestng(dir,script,cwd,command,settings,execution.scenario,load,context.signal,!wrappedTestng);
        if (executor === 'apiritif' && execution.captureErrorBodies === true && process.platform === 'win32')
          await context.emit({kind:'diagnostic',timestamp:Date.now(),executor,scenarioId,message:'Apiritif transport evidence requires a POSIX worker pipe'});
        if (scheduledDotnet || (settings.testFilter === undefined && await standaloneAssembly(executor,script))) {
          if (settings.testFilter !== undefined) throw new Error('testFilter requires the single-run .NET test adapter');
          dotnet=await prepareDotnetLoad(dir,script,command,load,{scenarioId,scenarioRef:execution.scenarioName,executor},context.signal,execution.artifactsDir);
        }
        if (prepareCommand) command = await prepareCommand(dir, context);
        if (executor === 'wdio') script = await wdioConfig(script, dir);
        if (executor === 'robot' && execution.scenario.variables !== undefined) {
          const vars = execution.scenario.variables;
          if (typeof vars === 'string') robotVariables = resolve(cwd, vars);
          else if (vars && typeof vars === 'object' && !Array.isArray(vars)) { robotVariables = join(dir, 'robot-variables.yaml'); await writeFile(robotVariables, stringifyYaml(vars)); }
          else throw new Error('Robot variables must be a file path or mapping');
        }
        if (executor === 'robot' && execution.scenario.tags !== undefined && typeof execution.scenario.tags !== 'string') throw new Error('Robot tags must be a string');
        if (robot) {
          robotIterations = await prepareRobotIterations(dir, script, robot, robotVariables,
            typeof execution.scenario.tags === 'string' ? execution.scenario.tags.split(',') : [],
            {scenarioId,scenarioRef:execution.scenarioName,executor},
            {cmdline:settings.cmdline,interpreter:robotInterpreter,artifactsDir:execution.artifactsDir});
        }
        if (generated || apiritifLoad) {
          if (executor === 'selenium' && missingSource) {
            script = join(dir,'test_feeder_setup.py');
            await writeFile(script,seleniumMissingSourceScript(missingSource),{mode:0o600});
          } else if (executor === 'selenium') {
            const hostModule = process.env.MINIPERF_SELENIUM_ASSERT_HOST;
            const hostAction = process.env.MINIPERF_SELENIUM_ASSERT_ACTION;
            const identifier = /^[A-Za-z_][A-Za-z0-9_]*$/;
            if (hostModule !== undefined || hostAction !== undefined) {
              if (!hostModule || !identifier.test(hostModule) || !hostAction || !identifier.test(hostAction) || hostAction === 'go') {
                throw new Error('Invalid Selenium assertion host');
              }
            }
            const journey = seleniumScenario(execution.scenario, hostAction, settings['generate-flow-markers'], settings['skip-on-failure']);
            providerSession = await allocateSeleniumSession(settings, journey.browser, context.signal);
            const remoteUrl = providerSession?.remoteUrl ?? settings.remoteUrl, remoteCapabilities = providerSession ? {...(settings.remoteCapabilities as object | undefined), ...providerSession.remoteCapabilities} : settings.remoteCapabilities;
            if (remoteUrl !== undefined && (typeof remoteUrl !== 'string' || !/^https?:\/\//.test(remoteUrl))) throw new Error('Invalid remoteUrl');
            if (remoteCapabilities !== undefined && (typeof remoteCapabilities !== 'object' || remoteCapabilities === null || Array.isArray(remoteCapabilities))) throw new Error('Invalid remoteCapabilities');
            for (const key of ['chromeBinary','driverPath']) if (settings[key] !== undefined && typeof settings[key] !== 'string') throw new Error(`Invalid ${key}`);
            let driverPath = settings.driverPath;
            if (settings.chromedriver !== undefined) {
              const driver = settings.chromedriver;
              if (!driver || typeof driver !== 'object' || Array.isArray(driver) || Object.keys(driver).length !== 1 ||
                  !('path' in driver) || typeof driver.path !== 'string' || !driver.path.trim()) {
                throw new Error('Unsupported Selenium chromedriver settings: expected a path');
              }
              const imageDriverPath = process.env.SE_CHROMEDRIVER;
              if ((driverPath !== undefined && driverPath !== driver.path) || (imageDriverPath && imageDriverPath !== driver.path)) {
                throw new Error('Conflicting Selenium ChromeDriver paths');
              }
              driverPath = driver.path;
            }
            for (const key of ['headless','noSandbox']) if (settings[key] !== undefined && typeof settings[key] !== 'boolean') throw new Error(`Invalid ${key}`);
            script = join(dir, 'test_generated.py');
            seleniumTransactions = {path: join(dir, 'transactions.ldjson'), labels: journey.transactions.map(item => item.label)};
            const usesPublisher = journey.publishes;
            const firefox = journey.browser === 'firefox';
            missingCaptureBrowser = firefox ? 'Firefox' : journey.browser === 'safari' ? 'Safari' : undefined;
            let geckodriverPath = settings.geckodriverPath;
            if (settings.geckodriver !== undefined) {
              const driver = settings.geckodriver;
              if (!driver || typeof driver !== 'object' || Array.isArray(driver) || Object.keys(driver).length !== 1 ||
                  !('path' in driver) || typeof driver.path !== 'string' || !driver.path.trim())
                throw new Error('Unsupported Selenium geckodriver settings: expected a path');
              geckodriverPath = driver.path;
            }
            for (const [key,value] of [['firefoxBinary',settings.firefoxBinary],['geckodriverPath',geckodriverPath]])
              if (value !== undefined && typeof value !== 'string') throw new Error(`Invalid ${key}`);
            // The browser and the driver of its version come from the MiniPerf cache, unless the test names them.
            const browserPaths = remoteUrl !== undefined || journey.browser === 'safari' || process.env.SE_CHROMEDRIVER ? {}
              : await ensureBrowser(firefox ? 'firefox' : 'chrome', {binary: (firefox ? settings.firefoxBinary : settings.chromeBinary) as string | undefined, driver: (firefox ? geckodriverPath : driverPath) as string | undefined, signal: context.signal});
            if (usesPublisher) publishEnvironment = {MINIPERF_SELENIUM_PUBLISH_ENDPOINT:typeof execution.publishUrl === 'string' ? execution.publishUrl : ''};
            const publisherCommand=usesPublisher ? [process.execPath,fileURLToPath(new URL('./functional/selenium-publisher-worker.js',import.meta.url))] : undefined;
            const templateVariables = Object.keys(journey.variables).filter(key => !Object.hasOwn(execution[seleniumRow]?.variables ?? {}, key));
            const payload = JSON.stringify(JSON.stringify({...journey, screenshotRoot:execution.artifactsDir, templateVariables, variables:{...journey.variables,...execution[seleniumRow]?.variables}, feederIteration:execution[seleniumRow]?.iteration, publisherCommand, scenarioName:execution.scenarioName ?? scenarioId, transactionPath:seleniumTransactions.path, chromeBinary:(firefox ? settings.chromeBinary : browserPaths.binary ?? settings.chromeBinary) ?? null, remoteUrl:remoteUrl ?? null, capabilities:{...(journey as {capabilities?:object}).capabilities,...remoteCapabilities}, driverPath:(firefox ? geckodriverPath : driverPath) ?? browserPaths.driver ?? null, firefoxBinary:(firefox ? browserPaths.binary ?? settings.firefoxBinary : settings.firefoxBinary) ?? null, headless:settings.headless === true, noSandbox:settings.noSandbox === true, capture:execution.captureErrorBodies !== false, evidencePath:join(dir,'selenium-evidence.json'), hostModule:hostModule ?? null}));
            await writeFile(script, seleniumScript(payload));
          } else {
            apiritifRun = await prepareApiritif(dir, execution.scenario, Number(load.concurrency ?? 1), load.iterations === undefined ? undefined : Number(load.iterations),
              durationMs(load['ramp-up'] ?? 0), durationMs(load['hold-for'] ?? 0), generated ? undefined : script, execution.functionalMode === true, execution.artifactsDir);
            script = apiritifRun.script;
          }
        }
        if (apiritifCapture) await prepareApiritifCapture(dir, apiritifRun?.sensitive === true);
      },
      async startup(context) {
        if (context.signal.aborted) throw context.signal.reason;
        const args = junit ? junit.args : testng ? testng.args : dotnet ? dotnet.args : python ? [...pytestOptions, pytestCase?.selector ?? script, ...(apiritifCapture ? ['-p',apiritifPlugin] : []), ...(pytestCase ? ['--rootdir',pytestCase.root,...selectionPluginArgs] : []), `--junitxml=${join(dir, 'junit.xml')}`, ...(generated || apiritifRun ? [`--rootdir=${dir}`, ...(executor === 'selenium' && process.env.MINIPERF_SELENIUM_ASSERT_HOST ? ['--tb=line'] : [])] : []), '-q'] : executor === 'wdio' ? ['run', script] : executor === 'nunit' || executor === 'xunit' ? ['test', script, '--logger', 'trx;LogFileName=results.trx', '--results-directory', dir, ...(typeof settings.testFilter === 'string' ? ['--filter', settings.testFilter] : [])] : robotIterations ? robotIterations.args : executor === 'playwright' ? ['test', ...(selectedCase ? [caseFilePattern(selectedCase.file) + ':' + selectedCase.line + ':' + selectedCase.column, '--workers=1', '--reporter', 'json,' + metricsReporter + ',' + isolationReporter] : [existsSync(script) ? literalPattern(script) : script,...playwright!.args,'--reporter', 'json,' + metricsReporter]), '--output', join(dir, 'artifacts'), ...(execution.captureErrorBodies === false ? [] : ['--trace', 'on'])] : executor === 'mocha' ? mochaIterations ? mochaIterations.args : mochaCase ? selectedMochaArgs(script,dir,mochaCase) : [script, '--reporter', 'json', '--reporter-option', `output=${join(dir, 'native.json')}`] : ['run', script, '--reporters', 'json,' + newmanReporter, '--reporter-json-export', join(dir, 'native.json'), ...newmanArgs];
        const base = python || robot ? await pythonChildEnvironment(command,cwd,process.env,context.signal) : process.env;
        context.signal.throwIfAborted();
        const childEnv = generated && executor==='selenium'
          ? seleniumEnvironment(context,base) : recordingEnvironment(context,base);
        const nativeEnv = executor==='nunit' || executor==='xunit' ? dotnetEnvironment(childEnv) : childEnv;
        if (wholePytest && live) {
          const plugin = ['-p',livePytestPlugin], env = {...nativeEnv, PYTHONPATH:[dir,nativeEnv.PYTHONPATH].filter(Boolean).join(delimiter)};
          const probe = functionalCommand(executor, command, ['--help',...plugin], env);
          if (settings.command === undefined || await loadsPytestLive(probe.file, probe.args, {cwd, env:probe.env, signal:context.signal})) args.push(...plugin);
          else live = undefined;
          context.signal.throwIfAborted();
        }
        const invocation = functionalCommand(executor, command, args, nativeEnv);
        child = spawn(invocation.file, invocation.args, { cwd, env: { ...invocation.env, ...browserSetup?.env, ...withPathFirst(invocation.env, browserSetup?.dirs ?? []), ...(playwright && {MINIPERF_PLAYWRIGHT_STEPS:playwright.explicit?'1':'0'}), ...publishEnvironment, ...robotIterations?.env, ...((apiritifCapture || (wholePytest && live)) && {PYTHONPATH:[dir,invocation.env.PYTHONPATH].filter(Boolean).join(delimiter)}), ...(executor === 'newman' && {NODE_PATH:[dir,invocation.env.NODE_PATH].filter(Boolean).join(delimiter)}), ...(pytestCase && pytestSelectionEnv(dir,executor as PytestFramework,pytestCase.id,invocation.env)), ...(executor === 'playwright' && playwrightMetricsEnv(invocation.env.NODE_OPTIONS)), ...(selectedCase && {MINIPERF_PLAYWRIGHT_CASE_ID:selectedCase.id, MINIPERF_PLAYWRIGHT_DISCOVERY:''}), PLAYWRIGHT_JSON_OUTPUT_NAME: join(dir, 'playwright.json'), MINIPERF_REPORT_DIR: dir }, stdio: apiritifCapture ? ['ignore','pipe','pipe','pipe'] : [dotnet ? 'pipe' : 'ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
        if (apiritifCapture) {
          const stream = child.stdio[3];
          if (!stream || !('read' in stream)) throw new Error('Missing Apiritif capture pipe');
          captureDone = collectApiritifCapture(stream,context,{executor,scenarioId,scenarioRef:execution.scenarioName})
            .catch(error=>{ captureError=error; });
        }
        if (dotnet) { dotnet.bind(child); context.registerControl?.(dotnet.control); }
        else stdout=diagnostics(child.stdout);
        stderr=diagnostics(child.stderr);
        close = new Promise((resolveClose) => { child!.once('error', error => { launchError = error; done = true; resolveClose({ code: null, signal: null }); }); child!.once('close', (code, signal) => { done = true; resolveClose({ code, signal }); }); });
        void close.catch(() => {});
      },
      async check(outer) {
        const context = profiled(outer);
        if (!child || !close) throw new Error('Functional process was not started');
        const finished = done;
        if (platform && !finished && apiritifRun?.performance && execution.onApiritifWatermark) {
          for (const event of caseEvents(await drainApiritif(apiritifRun), identity)) await context.emit(event);
          if (apiritifRun.before) await execution.onApiritifWatermark(Math.floor(apiritifRun.before / 1000) * 1000);
        }
        if (platform && !finished && junit) for (const event of caseEvents(await junit.drain(), identity)) await context.emit(event);
        if (dotnet) await dotnet.drain(context);
        if (mochaIterations) await mochaIterations.drain(context,finished);
        if (robotIterations) await robotIterations.drain(context);
        if (!processed) await live?.drain(context);
        if (!finished) return false;
        const result = await close;
        let failure = formatDiagnostics(stdout(),stderr());
        await captureDone;
        if (captureError) throw captureError;
        if (launchError) throw new Error(`Unable to launch ${executor}: ${launchError.message}`);
        if (!processed) {
          processed = true;
          if (pytestCase) {
            try { await stat(join(dir,'collection.json')); }
            catch (error) {
              if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
              throw new Error(`${executor} did not confirm case ${pytestCase.id}: ${failure.trim()}`);
            }
          }
          const cases: FunctionalCase[] = [];
          const traces: { path: string; label: string }[] = [];
          const alreadySent = new Set<FunctionalCase>();
          let seleniumResults: SeleniumResult[] = [];
          if (junit) {
            if (result.code !== 0 && result.code !== 1) throw new Error(`JUnit exited ${result.code ?? result.signal}: ${failure.trim()}`);
            cases.push(...await junit.readCases());
          } else if (testng?.readCases) {
            if (result.code !== 0) throw new Error(`TestNG exited ${result.code ?? result.signal}: ${failure.trim()}`);
            const completed=await testng.readCases();
            if(execution.artifactsDir && resolve(execution.artifactsDir)!==cwd)
              await saveTestngReport(execution.artifactsDir,completed);
            cases.push(...completed);
          } else if (apiritifRun) {
            if (result.code !== 0) throw new Error(`Apiritif worker exited ${result.code ?? result.signal}${apiritifRun.sensitive ? '' : ': ' + failure.trim()}`);
            cases.push(...(apiritifRun.performance ? await finishApiritif(apiritifRun) : await apiritifCases(apiritifRun.report, apiritifRun.count, apiritifRun.authored)));
          } else if (seleniumTransactions) {
            try {
              seleniumResults = await readSeleniumTransactions(seleniumTransactions.path, seleniumTransactions.labels, result.code === 0);
              cases.push(...seleniumResults);
            } catch (error) {
              if (result.code === 0 || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
            }
          } else if (executor === 'pytest' || executor === 'selenium' || executor === 'apiritif' || executor === 'playwright' || executor === 'testng' || (!dotnet && (executor === 'nunit' || executor === 'xunit')) || executor === 'wdio') {
            try {
              const path = join(dir, executor === 'playwright' ? 'playwright.json' : 'junit.xml');
              if (executor === 'nunit' || executor === 'xunit') { const trx = join(dir, 'results.trx'); if ((await stat(trx)).size > 16 * 1024 * 1024) throw new Error('TRX report exceeds 16 MiB processing budget'); cases.push(...readTrxCases(await readFile(trx, 'utf8')));
              } else if (executor === 'testng' || executor === 'wdio') {
                const reports = executor === 'testng' ? join(dir, 'testng', 'junitreports') : dir;
                // WDIO's JUnit reporter names its XML .log unless outputFileFormat is set.
                const files = (await readdir(reports)).filter(file => file.endsWith('.xml') || (executor === 'wdio' && file.endsWith('-junit-reporter.log')));
                const attempts: WdioAttempts | undefined = executor === 'wdio' ? new Map() : undefined;
                for (const file of files) { const xml = join(reports, file); if ((await stat(xml)).size > 16 * 1024 * 1024) throw new Error('JUnit report exceeds 16 MiB processing budget'); cases.push(...readJUnitCases(await readFile(xml, 'utf8'), attempts)); }
              } else {
              if ((await stat(path)).size > 16 * 1024 * 1024) throw new Error(`${executor} report exceeds 16 MiB processing budget`);
              const text = await readFile(path, 'utf8');
              if (executor !== 'playwright') {
                const parsed = readJUnitCases(text);
                cases.push(...new Map(parsed.map(item => [item.label, item])).values());
                // The report has only the start of its suite. With seconds already written, that would be too early.
                const late = executor === 'pytest' && (!wholePytest || !!live?.sent.size);
                for (const item of cases) {
                  if (live?.sent.has(item.label)) alreadySent.add(item);
                  else if (late) Object.assign(item, {timestampMs:Date.now(), timestampAtEnd:true});
                }
              } else {
                const parsed = readPlaywrightCases(text,playwright);
                filteredPlaywright = !!playwright?.explicit && parsed.attempts>0;
                playwrightFailure = !!playwright?.explicit && parsed.completed && parsed.cases.length>0;
                // "No tests found" and errors of the config are only in the report, because the JSON reporter prints nothing.
                if (!failure.trim()) failure = parsed.errors;
                cases.push(...parsed.cases);
                if (execution.captureErrorBodies !== false) for (const attachment of parsed.traces) {
                  const path = resolve(attachment.path), rel = relative(dir, path);
                  if (rel.startsWith('..') || !rel) throw new Error('Playwright trace outside private artifact directory');
                  traces.push({path, label:attachment.label});
                }
              }
              }
            } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
          }
          if ((executor === 'mocha' && !mochaIterations) || executor === 'newman') {
            try {
              const path = join(dir, 'native.json');
              if ((await stat(path)).size > 16 * 1024 * 1024) throw new Error(`${executor} report exceeds 16 MiB processing budget`);
              const report = JSON.parse(await readFile(path, 'utf8'));
              if (mochaCase) {
                const sample = selectedMochaResult(report,mochaCase,result.code);
                cases.push(sample);
                completedMochaFailure = sample.status === 'failed';
              } else if (executor === 'mocha') {
                for (const sample of readMochaCases(report)) cases.push(sample);
              } else {
                for (const item of newmanItems(report.run?.executions ?? [])) {
                  const sample = readNewmanCase(item,report.run?.timings?.started ?? Date.now());
                  cases.push(sample);
                  if (live?.sent.has((item as {cursor?:{ref:string}}).cursor?.ref ?? '')) alreadySent.add(sample);
                  else if (execution.captureErrorBodies !== false) {
                    const evidence = newmanExchange(item,sample,{scenarioId,scenarioRef:execution.scenarioName,executor});
                    if (evidence) await context.emit({kind:'failed-exchange',timestamp:evidence.timestamp,evidence});
                  }
                }
                // Newman uses exit 1 for both reported case failures and a failed run.
                const run = report.run;
                completedNewmanFailures = run?.error === null && Number.isFinite(run.timings?.completed) &&
                  Array.isArray(run.failures) && run.failures.length > 0 &&
                  cases.some(sample => sample.status === 'failed' || sample.status === 'broken');
              }
            } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
          }
          if (result.code === 0 && dotnet) await dotnet.verifyComplete();
          else if (result.code === 0 && mochaIterations) await mochaIterations.verifyComplete();
          else if (result.code === 0 && robotIterations) await robotIterations.verifyComplete();
          else if (result.code === 0 && cases.length === 0 && !apiritifRun && !filteredPlaywright) throw new Error(`${executor} produced no native result report: ${failure.trim()}`);
          if (executor==='pytest' && execution.functionalMode && !isolated && !pytestCase && result.code===1) {
            // In functional mode the wrapper records ordinary pytest failures; criteria own the run verdict.
            completedPytestFailures=cases.filter(item=>item.status==='failed' || item.status==='broken').length;
            if (completedPytestFailures) await context.emit({kind:'diagnostic',timestamp:Date.now(),executor,scenarioId,nativeExitCode:1,
              message:`pytest native exit 1 with ${completedPytestFailures} failed or broken case${completedPytestFailures===1?'':'s'}`});
          }
          if (missingSource && result.code === 1 && cases.length === 1) {
            const setup = cases[0];
            observedMissingSource = setup.status === 'broken' && setup.label.endsWith('::test_source') &&
              (setup.stacktrace ?? '').includes('FileNotFoundError:');
            if (observedMissingSource) {
              const name = execution.scenarioName ?? scenarioId;
              setup.label = 'test_' + (name.startsWith('autogenerated') ? 'test_requests' : name.replace(/[^a-zA-Z0-9 -]/g,'').replace(/[ -]/g,'_'));
              setup.status = 'failed';
              setup.failureKind = 'unknown';
              setup.caseName = setup.label;
            }
          }
          if (junit) cases.splice(0, junit.sent);
          const events = caseEvents(cases.filter(item => !alreadySent.has(item)), {scenarioId, ...(execution.scenarioName ? {scenarioRef:execution.scenarioName} : {}), executor:requestedExecutor});
          for (const event of events) {
            // The native functional consolidator receives a setup case. Performance criteria read transaction samples.
            if (observedMissingSource && execution.functionalMode && event.kind !== 'functional-case') continue;
            await context.emit(event);
          }
          if (apiritifRun) {
            const failed = apiritifRun.performance ? undefined : cases.find(item => item.status === 'failed' || item.status === 'broken');
            if (failed) throw new Error(`Apiritif iteration failed: ${failed.message ?? failed.status}`);
          }
          if (missingCaptureBrowser && execution.captureErrorBodies !== false)
            await context.emit({kind:'diagnostic',timestamp:Date.now(),executor,scenarioId,message:`Failed response capture is unavailable for ${missingCaptureBrowser} journeys`});
          if (executor === 'selenium' && generated && execution.captureErrorBodies !== false) {
            try {
              const path = join(dir, 'selenium-evidence.json');
              if ((await stat(path)).size > 16 * 1024 * 1024) throw new Error('Selenium evidence exceeds processing budget');
              const captures = JSON.parse(await readFile(path, 'utf8')) as any[];
              for (const capture of captures) {
                const request = capture.request.request, response = capture.response.response;
                const status = Number(response.status), message = reasonPhrase(status, String(response.statusText ?? '')), timestamp = Math.round(Number(capture.request.wallTime) * 1000);
                if (!Number.isFinite(status) || !Number.isFinite(timestamp) || typeof request.url !== 'string') throw new Error('Invalid Selenium network evidence');
                const label = seleniumRequestLabel(seleniumResults, Number(capture.request.wallTime) * 1000);
                if (capture.bodyError) await context.emit({kind:'diagnostic',timestamp,executor,scenarioId,message:String(capture.bodyError)});
                const body = typeof capture.body64 === 'string' ? Buffer.from(capture.body64, 'base64') : null;
                const evidence = {scenario_id:scenarioId,scenario_ref:execution.scenarioName ?? scenarioId,executor,label_id:stableLabelCatalogId(label ?? ''),sample_label:label,timestamp,duration_ms:null,response_code:String(status),response_message:message,error_key:errorSignature(String(status),message),capture_source:'selenium-cdp',request:{method:request.method,url:request.url,headers:request.headers ?? {},body:typeof request.postData === 'string' ? request.postData : null,body_availability:typeof request.postData === 'string' ? (request.postData.length ? 'captured' : 'known_empty') : 'unavailable'},response:{status,headers:response.headers ?? {},body,body_content_type:response.mimeType ?? null,body_availability:body ? (body.length ? 'captured' : 'known_empty') : 'unavailable'}};
                await context.emit({kind:'failed-exchange',timestamp,evidence});
              }
            } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
          }
          for (const trace of traces) for (const evidence of await observedFailures(trace.path, trace.label, scenarioId, execution.scenarioName ?? scenarioId)) await context.emit({ kind: 'failed-exchange', timestamp: evidence.timestamp as number, evidence });
        }
        const reported = platform && reportedFailure && !execution.functionalMode && typeof result.code === 'number' &&
          (result.code === 1 || (['mocha', 'robot'].includes(executor) && result.code > 0 && result.code < 251));
        if (result.code !== 0 && !reported && !completedMochaFailure && !(result.code === 1 && (playwrightFailure || completedNewmanFailures || completedPytestFailures > 0 || observedMissingSource))) throw new Error(`${executor} exited ${result.code ?? result.signal}: ${failure.trim() || 'native test run failed'}`);
        return true;
      },
      async shutdown() {
        if (!child || !close) return;
        if (child.exitCode === null && child.signalCode === null && child.pid) {
          let stopError: unknown;
          if (dotnet) {
            await dotnet.stop();
            let timeout: NodeJS.Timeout | undefined;
            try {
              if (await Promise.race([close.then(()=>true),new Promise<false>(res=>{timeout=setTimeout(()=>res(false),3000);})])) return;
            } finally { clearTimeout(timeout); }
          }
          try { await robotIterations?.requestStop(); } catch (error) { stopError = error; }
          if ((robotIterations || (generated && executor === 'selenium')) && process.platform === 'win32') {
            // Windows console launchers can own both the interpreter and its driver.
            // Terminate the tree before the launcher exits and loses that relationship.
            const pid = child.pid;
            await new Promise<void>((resolveStop, rejectStop) => {
              execFile('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {windowsHide:true}, error => {
                if (error && child?.exitCode === null && child.signalCode === null) rejectStop(error);
                else resolveStop();
              });
            });
            await close;
            if (stopError) throw stopError;
            return;
          }
          try { if (process.platform !== 'win32') process.kill(-child.pid, 'SIGTERM'); else child.kill('SIGTERM'); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
          const timer = setTimeout(() => { try { if (child?.pid && process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL'); else child?.kill('SIGKILL'); } catch {} }, 3000);
          try { await close; } finally { clearTimeout(timer); }
          if (stopError) throw stopError;
        }
      },
      async postProcess(context) {
        try {
          await captureDone; await dotnet?.drain(context); await mochaIterations?.drain(context,true); await robotIterations?.drain(context);
          // A run that was stopped has no final check.
          if (!processed) await live?.drain(profiled(context));
        }
        finally {
          try { await robotIterations?.releaseEmptyFiles(); }
          finally { try { await providerSession?.release(); } finally { if (dir) await rm(dir, { recursive: true, force: true }); } }
        }
      },
    };
  }
}
export const functionalExecutors: Record<string, LifecycleModule> = { pytest: moduleFor('pytest'), playwright: moduleFor('playwright'), mocha: moduleFor('mocha'), newman: moduleFor('newman'), robot: moduleFor('robot'), junit: moduleFor('junit'), testng: moduleFor('testng'), nunit: moduleFor('nunit'), xunit: moduleFor('xunit'), selenium: moduleFor('selenium'), apiritif: moduleFor('apiritif'), wdio: moduleFor('wdio') };

/** Enter the normal Playwright report/trace lifecycle with one verified native case. */
export function selectedPlaywrightModule(selection: PlaywrightCase): LifecycleModule {
  return moduleFor('playwright', selection);
}

/** Preserve the framework's normal JUnit lifecycle after checking the exact native pytest node. */
export function selectedPytestModule(framework: PytestFramework, selection: PytestCase): LifecycleModule {
  return moduleFor(framework, undefined, selection);
}

export function selectedMochaModule(selection:MochaCase): LifecycleModule {
  return moduleFor('mocha', undefined, undefined, selection);
}
