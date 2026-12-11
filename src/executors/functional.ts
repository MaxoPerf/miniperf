import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join, relative, resolve } from 'node:path';
import { readJUnitCases, readPlaywrightCases, readTrxCases, caseEvents, type FunctionalCase } from './functional/readers.js';
import { observedFailures } from './functional/trace.js';
import { stringify as stringifyYaml } from 'yaml';
import type { LifecycleContext, LifecycleInstance, LifecycleModule } from '@maxoperf/miniperf-sdk';

type Execution = { scenario: Record<string, unknown>; scenarioName?: string; scenarioId?: string; projectDir?: string; moduleSettings?: Record<string, unknown>; settings?: Record<string, unknown>; captureErrorBodies?: boolean; runId?: string; sessionId?: string; runnerId?: string };
function asExecution(config: unknown, executor: string): Execution {
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Functional execution requires a configuration');
  const value = config as Execution;
  if (!value.scenario || typeof value.scenario !== 'object' || (!(typeof value.scenario.script === 'string' && value.scenario.script) && !(['apiritif', 'selenium'].includes(executor) && Array.isArray(value.scenario.requests) && value.scenario.requests.length))) throw new Error('Functional execution requires scenario.script or supported generated requests');
  return value;
}
function moduleFor(executor: 'pytest' | 'playwright' | 'mocha' | 'newman' | 'robot' | 'junit' | 'testng' | 'nunit' | 'xunit' | 'selenium' | 'apiritif' | 'wdio'): LifecycleModule {
  return { create(config): LifecycleInstance | Promise<LifecycleInstance> {
    const execution = asExecution(config, executor);
    const generated = (executor === 'apiritif' || executor === 'selenium') && !execution.scenario.script;
    const isolated = executor === 'pytest' && execution.moduleSettings?.caseIsolation === true;
    if (generated && isolated) throw new Error('Generated requests cannot use isolated case dispatch');
    if (isolated && (!execution.runId || !execution.sessionId || !execution.runnerId || !execution.scenarioId)) throw new Error('Isolated case dispatch requires run, session, runner and scenario scope');
    const load = execution.settings ?? (execution as unknown as Record<string, unknown>);
    for (const key of ['iterations', 'concurrency', 'throughput', 'ramp-up', 'hold-for', 'steps']) {
      const value = load[key];
      if (value !== undefined && value !== null && !((key === 'iterations' || key === 'concurrency') ? (key === 'concurrency' && isolated ? Number.isSafeInteger(value) && (value as number) > 0 : value === 1) : value === 0)) throw new Error(`${executor} unsupported execution setting ${key}`);
    }
    if ((executor === 'selenium' || executor === 'apiritif') && !generated && !(execution.scenario.script as string).endsWith('.py')) throw new Error(`${executor} currently supports Python pytest scripts only`);
    const settings = execution.moduleSettings ?? {};
    if (settings.command !== undefined && typeof settings.command !== 'string') throw new Error('command must be a string');
    const command = (settings.command as string | undefined) ?? (['junit', 'testng'].includes(executor) ? 'java' : ['nunit', 'xunit'].includes(executor) ? 'dotnet' : ['selenium', 'apiritif'].includes(executor) ? 'pytest' : executor);
    if (['nunit','xunit'].includes(executor) && settings.testFilter !== undefined && typeof settings.testFilter !== 'string') throw new Error('testFilter must be a string');
    if (executor === 'junit' && typeof settings.consoleJar !== 'string') throw new Error('JUnit requires moduleSettings.consoleJar');
    if (executor === 'testng' && (typeof settings.testngClasspath !== 'string' || typeof settings.testClass !== 'string')) throw new Error('TestNG requires moduleSettings.testngClasspath and testClass');
    const cwd = resolve(execution.projectDir ?? process.cwd());
    let script = generated ? '' : resolve(cwd, execution.scenario.script as string);
    const scenarioId = execution.scenarioId ?? execution.scenarioName ?? 'local';
    if (isolated) return import('./functional/cohort.js').then(({isolatedPytestModule}) => isolatedPytestModule({script,projectDir:cwd,command,isolated:true,runId:execution.runId!,sessionId:execution.sessionId!,runnerId:execution.runnerId!,scenarioId,scenarioRef:execution.scenarioName,initialConcurrency:typeof load.concurrency === 'number' ? load.concurrency : 1}));
    let robotVariables: string | undefined;
    let dir = '', child: ChildProcess | undefined, close: Promise<{ code: number | null; signal: NodeJS.Signals | null }> | undefined;
    let failure = '', processed = false, done = false;
    let launchError: Error | undefined;
    return {
      async prepare() {
        dir = await mkdtemp(join(tmpdir(), 'miniperf-functional-'));
        if (executor === 'robot' && execution.scenario.variables !== undefined) {
          const vars = execution.scenario.variables;
          if (typeof vars === 'string') robotVariables = resolve(cwd, vars);
          else if (vars && typeof vars === 'object' && !Array.isArray(vars)) { robotVariables = join(dir, 'robot-variables.yaml'); await writeFile(robotVariables, stringifyYaml(vars)); }
          else throw new Error('Robot variables must be a file path or mapping');
        }
        if (executor === 'robot' && execution.scenario.tags !== undefined && typeof execution.scenario.tags !== 'string') throw new Error('Robot tags must be a string');
        if (generated) {
          const unsupported = Object.keys(execution.scenario).filter(key => key !== 'requests');
          if (unsupported.length) throw new Error(`Unsupported generated scenario option: ${unsupported.join(', ')}`);
          if (executor === 'selenium') {
            const urls = (execution.scenario.requests as unknown[]).map((value,index) => {
              if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) throw new Error(`Unsupported Selenium navigation at ${index}`);
              return value;
            });
            for (const key of ['chromeBinary','driverPath']) if (settings[key] !== undefined && typeof settings[key] !== 'string') throw new Error(`Invalid ${key}`);
            for (const key of ['headless','noSandbox']) if (settings[key] !== undefined && typeof settings[key] !== 'boolean') throw new Error(`Invalid ${key}`);
            script = join(dir, 'test_generated.py');
            const payload = JSON.stringify(JSON.stringify({urls,chromeBinary:settings.chromeBinary ?? null,driverPath:settings.driverPath ?? null,headless:settings.headless === true,noSandbox:settings.noSandbox === true}));
            await writeFile(script, `import json\nfrom selenium import webdriver\nfrom selenium.webdriver.chrome.service import Service\ndef test_browser():\n    config = json.loads(${payload})\n    options = webdriver.ChromeOptions()\n    if config['chromeBinary']: options.binary_location = config['chromeBinary']\n    if config['headless']: options.add_argument('--headless=new')\n    if config['noSandbox']: options.add_argument('--no-sandbox')\n    driver = webdriver.Chrome(options=options, service=Service(config['driverPath']) if config['driverPath'] else Service())\n    try:\n        for url in config['urls']: driver.get(url)\n    finally:\n        driver.quit()\n`);
          } else {
          const requests = (execution.scenario.requests as unknown[]).map((value, index) => {
            const item = typeof value === 'string' ? {url:value} : value;
            if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`Invalid request ${index}`);
            const req = item as Record<string, unknown>;
            if (Object.keys(req).some(key => !['url','method','headers','body'].includes(key))) throw new Error(`Unsupported generated request option at ${index}`);
            if (typeof req.url !== 'string' || !/^https?:\/\//i.test(req.url) || (req.method !== undefined && typeof req.method !== 'string') || (req.body !== undefined && typeof req.body !== 'string') || (req.headers !== undefined && (!req.headers || typeof req.headers !== 'object' || Array.isArray(req.headers) || Object.values(req.headers).some(value => typeof value !== 'string')))) throw new Error(`Invalid generated request ${index}`);
            return {url:req.url,method:req.method ?? 'GET',headers:req.headers ?? {},body:req.body ?? null};
          });
          script = join(dir, 'test_generated.py');
          const encoded = JSON.stringify(JSON.stringify(requests));
          await writeFile(script, `import apiritif, json\ndef test_requests():\n    requests = json.loads(${encoded})\n    for request in requests:\n        apiritif.http.request(request['method'], request['url'], headers=request['headers'], data=request['body']).assert_ok()\n`);
          }
        }
      },
      startup(context) {
        if (context.signal.aborted) throw context.signal.reason;
        const args = (executor === 'pytest' || executor === 'selenium' || executor === 'apiritif') ? [script, `--junitxml=${join(dir, 'junit.xml')}`, ...(generated ? [`--rootdir=${dir}`] : []), '-q'] : executor === 'wdio' ? ['run', script] : executor === 'nunit' || executor === 'xunit' ? ['test', script, '--logger', 'trx;LogFileName=results.trx', '--results-directory', dir, ...(typeof settings.testFilter === 'string' ? ['--filter', settings.testFilter] : [])] : executor === 'testng' ? ['-cp', `${settings.testngClasspath as string}${delimiter}${script}`, 'org.testng.TestNG', '-d', join(dir, 'testng'), '-testclass', settings.testClass as string] : executor === 'junit' ? ['-jar', resolve(cwd, settings.consoleJar as string), 'execute', '--class-path', script, '--scan-class-path', '--reports-dir', dir, '--disable-banner'] : executor === 'robot' ? ['--outputdir', dir, '--output', 'NONE', '--log', 'NONE', '--report', 'NONE', '--xunit', 'junit.xml', ...(robotVariables ? ['--variablefile', robotVariables] : []), ...(typeof execution.scenario.tags === 'string' ? ['--include', execution.scenario.tags] : []), script] : executor === 'playwright' ? ['test', script, '--reporter=json', '--output', join(dir, 'artifacts'), ...(execution.captureErrorBodies === false ? [] : ['--trace', 'on'])] : executor === 'mocha' ? [script, '--reporter', 'json', '--reporter-option', `output=${join(dir, 'native.json')}`] : ['run', script, '--reporters', 'json', '--reporter-json-export', join(dir, 'native.json')];
        child = spawn(command, args, { cwd, env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_NAME: join(dir, 'playwright.json'), MINIPERF_REPORT_DIR: dir }, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
        child.stdout?.on('data', data => { if (failure.length < 8192) failure += String(data).slice(0, 8192 - failure.length); });
        child.stderr?.on('data', data => { if (failure.length < 8192) failure += String(data).slice(0, 8192 - failure.length); });
        close = new Promise((resolveClose) => { child!.once('error', error => { launchError = error; done = true; resolveClose({ code: null, signal: null }); }); child!.once('close', (code, signal) => { done = true; resolveClose({ code, signal }); }); });
        void close.catch(() => {});
      },
      async check(context) {
        if (!child || !close) throw new Error('Functional process was not started');
        if (!done) return false;
        const result = await close;
        if (launchError) throw new Error(`Unable to launch ${executor}: ${launchError.message}`);
        if (!processed) {
          processed = true;
          const cases: FunctionalCase[] = [];
          const traces: { path: string; label: string }[] = [];
          if (executor === 'pytest' || executor === 'selenium' || executor === 'apiritif' || executor === 'robot' || executor === 'playwright' || executor === 'junit' || executor === 'testng' || executor === 'nunit' || executor === 'xunit' || executor === 'wdio') {
            try {
              const path = join(dir, executor === 'playwright' ? 'playwright.json' : 'junit.xml');
              if (executor === 'nunit' || executor === 'xunit') { const trx = join(dir, 'results.trx'); if ((await stat(trx)).size > 16 * 1024 * 1024) throw new Error('TRX report exceeds 16 MiB processing budget'); cases.push(...readTrxCases(await readFile(trx, 'utf8')));
              } else if (executor === 'junit' || executor === 'testng' || executor === 'wdio') {
                const reports = executor === 'testng' ? join(dir, 'testng', 'junitreports') : dir;
                const files = (await readdir(reports)).filter(file => file.endsWith('.xml'));
                for (const file of files) { const xml = join(reports, file); if ((await stat(xml)).size > 16 * 1024 * 1024) throw new Error('JUnit report exceeds 16 MiB processing budget'); cases.push(...readJUnitCases(await readFile(xml, 'utf8'))); }
              } else {
              if ((await stat(path)).size > 16 * 1024 * 1024) throw new Error(`${executor} report exceeds 16 MiB processing budget`);
              const text = await readFile(path, 'utf8');
              if (executor !== 'playwright') {
                const parsed = readJUnitCases(text);
                cases.push(...new Map(parsed.map(item => [item.label, item])).values());
              } else {
                const parsed = readPlaywrightCases(text);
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
          if (executor === 'mocha' || executor === 'newman') {
            try {
              const path = join(dir, 'native.json');
              if ((await stat(path)).size > 16 * 1024 * 1024) throw new Error(`${executor} report exceeds 16 MiB processing budget`);
              const report = JSON.parse(await readFile(path, 'utf8'));
              if (executor === 'mocha') {
                const key = (v: any) => `${v.file ?? ''}::${v.fullTitle}`;
                const failed = new Set((report.failures ?? []).map(key));
                const skipped = new Set((report.pending ?? []).map(key));
                for (const item of report.tests ?? []) cases.push({ label: item.fullTitle, status: failed.has(key(item)) ? 'failed' : skipped.has(key(item)) ? 'skipped' : 'passed', timestampMs: Date.parse(report.stats?.start) || Date.now(), elapsedMs: item.duration ?? 0, message: item.err?.message });
              } else {
                for (const item of report.run?.executions ?? []) {
                  const failures = (item.assertions ?? []).filter((a: any) => a.error);
                  const status = item.error ? 'broken' : failures.length ? 'failed' : 'passed';
                  cases.push({ label: item.item?.name ?? 'request', status, timestampMs: report.run?.timings?.started ?? Date.now(), elapsedMs: item.response?.responseTime ?? 0, responseCode: item.response?.code === undefined ? undefined : String(item.response.code), message: item.error?.message ?? failures[0]?.error?.message });
                }
              }
            } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
          }
          if (result.code === 0 && cases.length === 0) throw new Error(`${executor} produced no native result report: ${failure.trim()}`);
          for (const event of caseEvents(cases, {scenarioId, ...(execution.scenarioName ? {scenarioRef:execution.scenarioName} : {}), executor})) await context.emit(event);
          for (const trace of traces) for (const evidence of await observedFailures(trace.path, trace.label, scenarioId, execution.scenarioName ?? scenarioId)) await context.emit({ kind: 'failed-exchange', timestamp: evidence.timestamp as number, evidence });
        }
        if (result.code !== 0) throw new Error(`${executor} exited ${result.code ?? result.signal}: ${failure.trim() || 'native test run failed'}`);
        return true;
      },
      async shutdown() {
        if (!child || !close) return;
        if (child.exitCode === null && child.signalCode === null && child.pid) {
          try { if (process.platform !== 'win32') process.kill(-child.pid, 'SIGTERM'); else child.kill('SIGTERM'); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
          const timer = setTimeout(() => { try { if (child?.pid && process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL'); else child?.kill('SIGKILL'); } catch {} }, 3000);
          try { await close; } finally { clearTimeout(timer); }
        }
      },
      async postProcess() { if (dir) await rm(dir, { recursive: true, force: true }); },
    };
  } };
}
export const functionalExecutors: Record<string, LifecycleModule> = { pytest: moduleFor('pytest'), playwright: moduleFor('playwright'), mocha: moduleFor('mocha'), newman: moduleFor('newman'), robot: moduleFor('robot'), junit: moduleFor('junit'), testng: moduleFor('testng'), nunit: moduleFor('nunit'), xunit: moduleFor('xunit'), selenium: moduleFor('selenium'), apiritif: moduleFor('apiritif'), wdio: moduleFor('wdio') };
