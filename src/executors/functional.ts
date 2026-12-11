import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join, relative, resolve } from 'node:path';
import { readJUnitCases, readPlaywrightCases, readTrxCases, caseEvents, type FunctionalCase } from './functional/readers.js';
import { caseFilePattern, isolationReporter, type PlaywrightCase } from './functional/playwright-discovery.js';
import { observedFailures } from './functional/trace.js';
import { stringify as stringifyYaml } from 'yaml';
import { isFunctionalTool, resolveFunctionalTool } from '../prerequisites/functional.js';
import { stableLabelCatalogId, errorSignature } from '../error-identity.js';
import type { LifecycleContext, LifecycleInstance, LifecycleModule } from '@maxoperf/miniperf-sdk';

type Execution = { scenario: Record<string, unknown>; scenarioName?: string; scenarioId?: string; projectDir?: string; moduleSettings?: Record<string, unknown>; settings?: Record<string, unknown>; captureErrorBodies?: boolean; runId?: string; sessionId?: string; runnerId?: string };
function asExecution(config: unknown, executor: string): Execution {
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Functional execution requires a configuration');
  const value = config as Execution;
  if (!value.scenario || typeof value.scenario !== 'object' || (!(typeof value.scenario.script === 'string' && value.scenario.script) && !(['apiritif', 'selenium'].includes(executor) && Array.isArray(value.scenario.requests) && value.scenario.requests.length))) throw new Error('Functional execution requires scenario.script or supported generated requests');
  return value;
}
function moduleFor(executor: 'pytest' | 'playwright' | 'mocha' | 'newman' | 'robot' | 'junit' | 'testng' | 'nunit' | 'xunit' | 'selenium' | 'apiritif' | 'wdio', selectedCase?: PlaywrightCase): LifecycleModule {
  return { create(config): LifecycleInstance | Promise<LifecycleInstance> {
    const execution = asExecution(config, executor);
    const generated = (executor === 'apiritif' || executor === 'selenium') && !execution.scenario.script;
    const isolated = (executor === 'pytest' || executor === 'playwright') && execution.moduleSettings?.caseIsolation === true;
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
    if (settings.command !== undefined && settings.path !== undefined && isFunctionalTool(executor)) throw new Error('Specify either command or path for the functional executor');
    let command = (settings.command as string | undefined) ?? (['junit', 'testng'].includes(executor) ? 'java' : ['nunit', 'xunit'].includes(executor) ? 'dotnet' : ['selenium', 'apiritif'].includes(executor) ? 'pytest' : executor);
    const prepareCommand = settings.command === undefined && isFunctionalTool(executor)
      ? async (workDir: string, context: LifecycleContext) => (await resolveFunctionalTool(executor, settings, workDir, context.signal)).path
      : undefined;
    if (['nunit','xunit'].includes(executor) && settings.testFilter !== undefined && typeof settings.testFilter !== 'string') throw new Error('testFilter must be a string');
    if (executor === 'junit' && typeof settings.consoleJar !== 'string') throw new Error('JUnit requires moduleSettings.consoleJar');
    if (executor === 'testng' && (typeof settings.testngClasspath !== 'string' || typeof settings.testClass !== 'string')) throw new Error('TestNG requires moduleSettings.testngClasspath and testClass');
    const cwd = resolve(execution.projectDir ?? process.cwd());
    let script = generated ? '' : resolve(cwd, execution.scenario.script as string);
    const scenarioId = execution.scenarioId ?? execution.scenarioName ?? 'local';
    if (isolated) return import('./functional/cohort.js').then(({isolatedCaseModule}) => isolatedCaseModule({executor: executor as 'pytest'|'playwright',captureErrorBodies:execution.captureErrorBodies,script,projectDir:cwd,command,prepareCommand,isolated:true,runId:execution.runId!,sessionId:execution.sessionId!,runnerId:execution.runnerId!,scenarioId,scenarioRef:execution.scenarioName,initialConcurrency:typeof load.concurrency === 'number' ? load.concurrency : 1}));
    let robotVariables: string | undefined;
    let dir = '', child: ChildProcess | undefined, close: Promise<{ code: number | null; signal: NodeJS.Signals | null }> | undefined;
    let failure = '', processed = false, done = false;
    let launchError: Error | undefined;
    return {
      async prepare(context) {
        dir = await mkdtemp(join(tmpdir(), 'miniperf-functional-'));
        if (prepareCommand) command = await prepareCommand(dir, context);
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
            const hostModule = process.env.MINIPERF_SELENIUM_ASSERT_HOST;
            const hostAction = process.env.MINIPERF_SELENIUM_ASSERT_ACTION;
            const identifier = /^[A-Za-z_][A-Za-z0-9_]*$/;
            if (hostModule !== undefined || hostAction !== undefined) {
              if (!hostModule || !identifier.test(hostModule) || !hostAction || !identifier.test(hostAction) || hostAction === 'go') {
                throw new Error('Invalid Selenium assertion host');
              }
            }
            const actions: {kind:string; locator?:string; value?:string; by?:string}[] = [];
            const parseAction = (raw: unknown) => {
              if (hostModule && raw && typeof raw === 'object' && !Array.isArray(raw)) {
                const action = raw as Record<string, unknown>;
                if (action.type === hostAction && Object.keys(action).length === 3 && action.value === null &&
                    typeof action.param === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(action.param)) {
                  actions.push({kind: 'hostAssertion', value: action.param});
                  return;
                }
                if (action.type === 'go' && Object.keys(action).length === 2 &&
                    typeof action.param === 'string' && /^https?:\/\//i.test(action.param)) {
                  actions.push({kind: 'go', value: action.param});
                  return;
                }
              }
              const pair = typeof raw === 'string' ? [raw, undefined] : raw && typeof raw === 'object' && !Array.isArray(raw) && Object.keys(raw).length === 1 ? Object.entries(raw)[0] : [];
              if (typeof pair[0] !== 'string') throw new Error('Unsupported Selenium action');
              const match = /^(go|assertTitle|clickBy(?:ID|CSS|XPath)|typeBy(?:ID|CSS|XPath)|assertTextBy(?:ID|CSS|XPath)|assertValueBy(?:ID|CSS|XPath))\((.*)\)$/.exec(pair[0]);
              if (!match) throw new Error(`Unsupported Selenium action: ${pair[0]}`);
              const kind = match[1], argument = match[2];
              if (kind === 'go') { if (!/^https?:\/\//i.test(argument)) throw new Error('Invalid Selenium URL'); actions.push({kind:'go',value:argument}); return; }
              if (kind === 'assertTitle') { actions.push({kind:'assertTitle',value:argument}); return; }
              const named = /^(click|type|assertText|assertValue)By(ID|CSS|XPath)$/.exec(kind)!;
              if (!argument || (named[1] !== 'click' && typeof pair[1] !== 'string')) throw new Error('Invalid Selenium action arguments');
              actions.push({kind:named[1],by:named[2],locator:argument,...(named[1] === 'click' ? {} : {value:pair[1] as string})});
            };
            for (const [index, raw] of (execution.scenario.requests as unknown[]).entries()) {
              if (typeof raw === 'string') { parseAction(`go(${raw})`); continue; }
              if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`Unsupported Selenium navigation at ${index}`);
              const request = raw as Record<string,unknown>;
              if (Object.keys(request).some(key => !(hostModule ? ['url','actions','label'] : ['url','actions']).includes(key))) throw new Error(`Unsupported Selenium request option at ${index}`);
              if (request.label !== undefined && typeof request.label !== 'string') throw new Error('Invalid Selenium request label');
              if (request.url !== undefined) { if(typeof request.url !== 'string') throw new Error('Invalid Selenium URL'); parseAction(`go(${request.url})`); }
              if (request.actions !== undefined) { if (!Array.isArray(request.actions)) throw new Error('Selenium actions must be a list'); for (const action of request.actions) parseAction(action); }
              if (!request.url && !request.actions) throw new Error('Empty Selenium request');
            }
            for (const key of ['chromeBinary','driverPath']) if (settings[key] !== undefined && typeof settings[key] !== 'string') throw new Error(`Invalid ${key}`);
            for (const key of ['headless','noSandbox']) if (settings[key] !== undefined && typeof settings[key] !== 'boolean') throw new Error(`Invalid ${key}`);
            script = join(dir, 'test_generated.py');
            const payload = JSON.stringify(JSON.stringify({actions,chromeBinary:settings.chromeBinary ?? null,driverPath:settings.driverPath ?? null,headless:settings.headless === true,noSandbox:settings.noSandbox === true,capture:execution.captureErrorBodies !== false,evidencePath:join(dir,'selenium-evidence.json'),hostModule:hostModule ?? null}));
            await writeFile(script, `import json, base64, importlib\nfrom selenium import webdriver\nfrom selenium.webdriver.chrome.service import Service\nfrom selenium.webdriver.common.by import By\ndef test_browser():\n    config = json.loads(${payload})\n    host_assert = importlib.import_module(config['hostModule']).create_assert_only_host() if config['hostModule'] else None\n    options = webdriver.ChromeOptions()\n    if config['chromeBinary']: options.binary_location = config['chromeBinary']\n    if config['headless']: options.add_argument('--headless=new')\n    if config['noSandbox']: options.add_argument('--no-sandbox')\n    if config['capture']: options.set_capability('goog:loggingPrefs', {'performance':'ALL'})\n    driver = webdriver.Chrome(options=options, service=Service(config['driverPath']) if config['driverPath'] else Service())\n    try:\n        if config['capture']: driver.execute_cdp_cmd('Network.enable', {})\n        for action in config['actions']:\n            kind = action['kind']\n            if kind == 'go': driver.get(action['value']); continue\n            if kind == 'assertTitle': assert driver.title == action['value']; continue\n            if kind == 'hostAssertion': host_assert(driver, action['value']); continue\n            by = {'ID': By.ID, 'CSS': By.CSS_SELECTOR, 'XPath': By.XPATH}[action['by']]\n            element = driver.find_element(by, action['locator'])\n            if kind == 'click': element.click()\n            elif kind == 'type': element.clear(); element.send_keys(action['value'])\n            elif kind == 'assertText': assert element.text.strip() == action['value'].strip()\n            elif kind == 'assertValue': assert (element.get_attribute('value') or '').strip() == action['value'].strip()\n    finally:\n        try:\n            if config['capture']:\n                requests, responses = {}, []\n                for entry in driver.get_log('performance'):\n                    event = json.loads(entry['message'])['message']\n                    method, params = event.get('method'), event.get('params', {})\n                    if method == 'Network.requestWillBeSent': requests[params['requestId']] = params\n                    if method == 'Network.responseReceived' and params['response'].get('status', 0) >= 400: responses.append(params)\n                captured = []\n                for response in responses:\n                    request = requests.get(response['requestId'])\n                    if not request: continue\n                    try:\n                        body = driver.execute_cdp_cmd('Network.getResponseBody', {'requestId':response['requestId']})\n                        data = base64.b64decode(body['body']) if body.get('base64Encoded') else body['body'].encode('utf-8')\n                        if len(data) > 2097152: raise ValueError('Selenium response evidence exceeds processing budget')\n                        body64, bodyError = base64.b64encode(data).decode('ascii'), None\n                    except Exception:\n                        body64, bodyError = None, 'response body unavailable or exceeds evidence budget'\n                    captured.append({'request':request, 'response':response, 'body64':body64, 'bodyError':bodyError})\n                with open(config['evidencePath'], 'w', encoding='utf-8') as stream: json.dump(captured, stream)\n        finally:\n            driver.quit()\n`);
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
        const args = (executor === 'pytest' || executor === 'selenium' || executor === 'apiritif') ? [script, `--junitxml=${join(dir, 'junit.xml')}`, ...(generated ? [`--rootdir=${dir}`, ...(executor === 'selenium' && process.env.MINIPERF_SELENIUM_ASSERT_HOST ? ['--tb=line'] : [])] : []), '-q'] : executor === 'wdio' ? ['run', script] : executor === 'nunit' || executor === 'xunit' ? ['test', script, '--logger', 'trx;LogFileName=results.trx', '--results-directory', dir, ...(typeof settings.testFilter === 'string' ? ['--filter', settings.testFilter] : [])] : executor === 'testng' ? ['-cp', `${settings.testngClasspath as string}${delimiter}${script}`, 'org.testng.TestNG', '-d', join(dir, 'testng'), '-testclass', settings.testClass as string] : executor === 'junit' ? ['-jar', resolve(cwd, settings.consoleJar as string), 'execute', '--class-path', script, '--scan-class-path', '--reports-dir', dir, '--disable-banner'] : executor === 'robot' ? ['--outputdir', dir, '--output', 'NONE', '--log', 'NONE', '--report', 'NONE', '--xunit', 'junit.xml', ...(robotVariables ? ['--variablefile', robotVariables] : []), ...(typeof execution.scenario.tags === 'string' ? ['--include', execution.scenario.tags] : []), script] : executor === 'playwright' ? ['test', ...(selectedCase ? [caseFilePattern(selectedCase.file) + ':' + selectedCase.line + ':' + selectedCase.column, '--workers=1', '--reporter=json,' + isolationReporter] : [script,'--reporter=json']), '--output', join(dir, 'artifacts'), ...(execution.captureErrorBodies === false ? [] : ['--trace', 'on'])] : executor === 'mocha' ? [script, '--reporter', 'json', '--reporter-option', `output=${join(dir, 'native.json')}`] : ['run', script, '--reporters', 'json', '--reporter-json-export', join(dir, 'native.json')];
        child = spawn(command, args, { cwd, env: { ...process.env, ...(selectedCase && {MINIPERF_PLAYWRIGHT_CASE_ID:selectedCase.id, MINIPERF_PLAYWRIGHT_DISCOVERY:''}), PLAYWRIGHT_JSON_OUTPUT_NAME: join(dir, 'playwright.json'), MINIPERF_REPORT_DIR: dir }, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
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
                for (const item of report.tests ?? []) cases.push({ label: item.fullTitle, status: failed.has(key(item)) ? 'failed' : skipped.has(key(item)) ? 'skipped' : 'passed', timestampMs: Date.parse(report.stats?.start) || Date.now(), elapsedMs: item.duration ?? null, ...(failed.has(key(item)) ? {failureKind: item.err?.name === 'AssertionError' || item.err?.code === 'ERR_ASSERTION' ? 'assertion' as const : 'unknown' as const} : {}), message: item.err?.message });
              } else {
                for (const item of report.run?.executions ?? []) {
                  const failures = (item.assertions ?? []).filter((a: any) => a.error);
                  const status = item.error ? 'broken' : failures.length ? 'failed' : 'passed';
                  cases.push({ label: item.item?.name ?? 'request', status, timestampMs: report.run?.timings?.started ?? Date.now(), elapsedMs: item.response?.responseTime ?? null, responseCode: item.response?.code === undefined ? undefined : String(item.response.code), ...(status !== 'passed' ? {failureKind: !item.error && failures.length && failures.every((failure: any) => failure.error?.name === 'AssertionError') ? 'assertion' as const : 'unknown' as const} : {}), message: item.error?.message ?? failures[0]?.error?.message });
                }
              }
            } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
          }
          if (result.code === 0 && cases.length === 0) throw new Error(`${executor} produced no native result report: ${failure.trim()}`);
          for (const event of caseEvents(cases, {scenarioId, ...(execution.scenarioName ? {scenarioRef:execution.scenarioName} : {}), executor})) await context.emit(event);
          if (executor === 'selenium' && generated && execution.captureErrorBodies !== false) {
            try {
              const path = join(dir, 'selenium-evidence.json');
              if ((await stat(path)).size > 16 * 1024 * 1024) throw new Error('Selenium evidence exceeds processing budget');
              const captures = JSON.parse(await readFile(path, 'utf8')) as any[];
              const label = cases[0]?.label ?? 'test_browser';
              for (const capture of captures) {
                const request = capture.request.request, response = capture.response.response;
                const status = Number(response.status), message = String(response.statusText ?? ''), timestamp = Math.round(Number(capture.request.wallTime) * 1000);
                if (!Number.isFinite(status) || !Number.isFinite(timestamp) || typeof request.url !== 'string') throw new Error('Invalid Selenium network evidence');
                if (capture.bodyError) await context.emit({kind:'diagnostic',timestamp,executor,scenarioId,message:String(capture.bodyError)});
                const body = typeof capture.body64 === 'string' ? Buffer.from(capture.body64, 'base64') : null;
                const evidence = {scenario_id:scenarioId,scenario_ref:execution.scenarioName ?? scenarioId,executor,label_id:stableLabelCatalogId(label),sample_label:label,timestamp,duration_ms:null,response_code:String(status),response_message:message,error_key:errorSignature(String(status),message),capture_source:'selenium-cdp',request:{method:request.method,url:request.url,headers:request.headers ?? {},body:typeof request.postData === 'string' ? request.postData : null,body_availability:typeof request.postData === 'string' ? (request.postData.length ? 'captured' : 'known_empty') : 'unavailable'},response:{status,headers:response.headers ?? {},body,body_content_type:response.mimeType ?? null,body_availability:body ? (body.length ? 'captured' : 'known_empty') : 'unavailable'}};
                await context.emit({kind:'failed-exchange',timestamp,evidence});
              }
            } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
          }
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

/** Enter the normal Playwright report/trace lifecycle with one verified native case. */
export function selectedPlaywrightModule(selection: PlaywrightCase): LifecycleModule {
  return moduleFor('playwright', selection);
}
