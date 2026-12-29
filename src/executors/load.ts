import { createInterface } from 'node:readline';
import { MolotovGauge, molotovArgs } from './load/molotov.js';
import {hasPortableSteps} from '../portable-executors.js';
import {generatedTimer} from './load/jmeter-throughput.js';
import {LocustWorkers} from './load/locust-workers.js';
import {K6Exit} from './load/k6-exit.js';
import {maskFiles} from './load/mask-files.js';
import {platformResults} from '../result-profile.js';
import {locustPlan,locustTask,locustHook} from './load/locust.js';
import {jmeterServers,remoteGauge} from './load/jmeter-distributed.js';
import {shutdownJmeter} from './load/jmeter-shutdown.js';
import {nativeChildEnvironment,nativeTerminationSignal} from '../graceful-marker.js';
import {prepareLocustControl} from './load/locust-control.js';
import {stopChild} from '../stop-child.js';
import { pythonChildEnvironment } from '../prerequisites/python-environment.js';
import {isDeepStrictEqual} from 'node:util';
import {defaults} from '../defaults.js';
import {builtinClass,defaultJmeterProperties} from '../builtin-modules.js';
import {parseCsvRows} from '../csv.js';
import { recordingEnvironment, recordingProxy } from '../services/proxy-recorder.js';
import { bindRampJmeter } from '../services/jmx-rampup.js';
import { MqttCheckResults } from './load/jmeter-mqtt.js';
import { prepareJmeterProtocolPlugins } from './load/jmeter-protocol-plugins.js';
import {jmeterConcurrency} from './load/jmeter-concurrency.js';
import {jmeterIterations} from './load/jmeter-iterations.js';
import {jmeterScenarioOverrides} from './load/jmeter-overrides.js';
import { urlWorkload, type LocalUrlFeedback } from './load/jmeter-url-shorthand.js';
import { jmeterThroughputPlugin, jmeterCommonPlugin, jmeterConcurrencyPlugin, type JmeterPluginFile } from './load/jmeter-plugins.js';
import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { createReadStream, closeSync, openSync } from 'node:fs';
import { mkdir, mkdtemp, open, readFile, readdir, readlink, rm, stat, writeFile } from 'node:fs/promises';
import { StringDecoder } from 'node:string_decoder';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import type { LifecycleContext, LifecycleInstance, LifecycleModule } from '@maxoperf/miniperf-sdk';
import { durationMs, mapping } from '../plan.js';
import { JmeterXmlReader, jmeterFailedExchange, jmeterObservationMetrics, type JmeterSample } from './load/jmeter-xml.js';
import { emitFailedExchange, type CapturedExchange } from './load/failed-exchange.js';
import { resolveLoadPython } from '../prerequisites/load-python.js';
import { grpcCompilerBundled } from './load/jmeter-grpc.js';
import { downloadsDisabled, resolveNativeTool } from '../native-tools.js';
import { pythonEvidence } from './load/python-evidence.js';
import {k6CsvScript,k6Requests as requests} from './load/k6-csv.js';
import { type HttpRequest as Request } from './load/http-requests.js';
import { escapeJmx, jmeterHandlerNames, prepareJmeterRequestTree } from './jmeter-dsl.js';
import { K6Results, portableK6Header, perUserK6Header } from './load/k6-results.js';
import { K6Metrics } from './load/k6-metrics.js';
import { pinK6Schedule } from './load/k6-preflight.js';
import { k6BrowserEnvironment } from './load/k6-browser-chrome.js';
import { checkManagedK6Flags, k6GeneratedIterations, k6Imports, k6LiveEntry, k6NativeShortcuts } from './load/k6-shortcuts.js';
import { createK6Control } from './load/k6-control.js';
import { CohortK6 } from './load/cohort-k6.js';
import { createJmeterFileControl, StaleJmeterObservation } from './load/jmeter-control.js';
import { jmeterIterationBoundary, jmeterWorkerSetup, jmeterWorkerTarget } from './load/jmeter-workers.js';
import { validateLiveControlConfig } from '../schemas/control-config.js';

type Obj = Record<string, unknown>;
interface NativeObservation {
  timestampMs: number;
  elapsedMs: number;
  label: string;
  outcome: 'passed' | 'failed_error_code' | 'failed_assertion';
  kind?: 'request' | 'transaction';
  metrics?: ReturnType<typeof jmeterObservationMetrics>;
  workerId?: string;
  code?: string;
  message?: string;
}
function integer(value: unknown, fallback: number, name: string): number {
  const number = value ?? fallback;
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1) throw new Error(`${name} must be a positive integer`);
  return number;
}
function generatedJmeterConcurrency(value: unknown): number {
  if (value == null) return 1;
  if (typeof value === 'string') {
    const text = value.trim();
    if (!/^[+-]?[0-9](?:_?[0-9])*$/.test(text)) throw new Error('JMeter concurrency text must contain a decimal integer');
    value = Number(text.replaceAll('_', ''));
  } else if (typeof value === 'boolean') {
    value = Number(value);
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('JMeter concurrency must be finite');
  const workers = Math.trunc(value);
  if (workers < 0) throw new Error('JMeter concurrency would disable the workload thread group');
  if (workers > 2_147_483_647) throw new Error('JMeter concurrency exceeds the native integer range');
  // The generated standard thread group assigns one worker when truncation produces zero.
  return Math.max(1, workers);
}
function k6Script(reqs: Request[], concurrency: number, iterations: number, hold: unknown, capture: boolean, maxVUs?: number): string {
  const options = maxVUs !== undefined ? {scenarios:{miniperf:{executor:'externally-controlled',vus:concurrency,maxVUs,duration:`${durationMs(hold)}ms`}}} : hold === undefined ? {vus:concurrency,iterations} : {vus:concurrency,duration:`${durationMs(hold)}ms`};
  return `import http from 'k6/http';\nexport const options = ${JSON.stringify(options)};\nexport default function(){\n${reqs.map(r => `{ const result = http.request(${JSON.stringify(r.method)},${JSON.stringify(r.url)},${JSON.stringify(r.body ?? null)},{headers:${JSON.stringify(r.headers)},tags:{name:${JSON.stringify(r.label)}}}); ${capture ? `if (result.status === 0 || result.status >= 400) console.log('MP_CAPTURE:' + JSON.stringify({timestamp: Date.now(), duration:result.timings.duration,label:${JSON.stringify(r.label)},method:result.request.method,url:result.request.url,requestHeaders:result.request.headers,requestBody:result.request.body,responseHeaders:result.headers,responseBody:result.body,status:result.status,message:result.error || ('Response code: ' + result.status)}));` : ''} }`).join('\n')}\n}\n`;
}
function jmeterScript(samplers: string, concurrency: number, iterations: number | undefined, hold: unknown, threadGroup?:string, ramp?:unknown): string {
  const rampSeconds = durationMs(ramp)/1000;
  const holdSeconds = threadGroup === undefined ? durationMs(hold)/1000 : 0;
  const seconds = rampSeconds + holdSeconds;
  if (!Number.isSafeInteger(rampSeconds) || !Number.isSafeInteger(holdSeconds) || seconds > 2147483647)
    throw new Error('Generated JMeter ramp and hold must use whole seconds within the 32-bit duration limit');
  const scheduled = holdSeconds > 0 || (rampSeconds > 0 && iterations === undefined);
  const duration = scheduled ? `<boolProp name="ThreadGroup.scheduler">true</boolProp><stringProp name="ThreadGroup.duration">${seconds}</stringProp>` : '';
  const loops = String(iterations ?? (scheduled ? -1 : 1));
  const defaultGroup=`<ThreadGroup guiclass="ThreadGroupGui" testclass="ThreadGroup" testname="Load" enabled="true"><stringProp name="ThreadGroup.on_sample_error">continue</stringProp><elementProp name="ThreadGroup.main_controller" elementType="LoopController" guiclass="LoopControlPanel" testclass="LoopController" testname="Loop" enabled="true"><boolProp name="LoopController.continue_forever">false</boolProp><stringProp name="LoopController.loops">${loops}</stringProp></elementProp><stringProp name="ThreadGroup.num_threads">${concurrency}</stringProp><stringProp name="ThreadGroup.ramp_time">${rampSeconds}</stringProp>${duration}</ThreadGroup>`;
  return `<?xml version="1.0" encoding="UTF-8"?><jmeterTestPlan version="1.2" properties="5.0" jmeter="5.6.3"><hashTree><TestPlan guiclass="TestPlanGui" testclass="TestPlan" testname="Plan" enabled="true"><boolProp name="TestPlan.functional_mode">false</boolProp><boolProp name="TestPlan.serialize_threadgroups">false</boolProp><elementProp name="TestPlan.user_defined_variables" elementType="Arguments" guiclass="ArgumentsPanel" testclass="Arguments" testname="Variables" enabled="true"><collectionProp name="Arguments.arguments"/></elementProp></TestPlan><hashTree>${threadGroup ?? defaultGroup}<hashTree>${samplers}</hashTree></hashTree></hashTree></jmeterTestPlan>`;
}
function concurrencyGroup(target:string, hold:unknown):string {
  return `<com.blazemeter.jmeter.threads.concurrency.ConcurrencyThreadGroup guiclass="com.blazemeter.jmeter.threads.concurrency.ConcurrencyThreadGroupGui" testclass="com.blazemeter.jmeter.threads.concurrency.ConcurrencyThreadGroup" testname="Load" enabled="true"><elementProp name="ThreadGroup.main_controller" elementType="com.blazemeter.jmeter.control.VirtualUserController"/><stringProp name="ThreadGroup.on_sample_error">continue</stringProp><stringProp name="TargetLevel">${escapeJmx(target)}</stringProp><stringProp name="RampUp">0</stringProp><stringProp name="Steps">0</stringProp><stringProp name="Hold">${durationMs(hold)/1000}</stringProp><stringProp name="LogFilename"></stringProp><stringProp name="Iterations"></stringProp><stringProp name="Unit">S</stringProp></com.blazemeter.jmeter.threads.concurrency.ConcurrencyThreadGroup>`;
}
function jmeterControlScript(samplers:string, concurrency:number, hold:unknown):string {
  // A zero-duration flow action has no sample result and preserves the previous HTTP verdict.
  const boundary = (enter: boolean) => `<TestAction guiclass="TestActionGui" testclass="TestAction" testname="iteration boundary" enabled="true"><intProp name="ActionProcessor.action">1</intProp><intProp name="ActionProcessor.target">0</intProp><stringProp name="ActionProcessor.duration">0</stringProp></TestAction><hashTree><JSR223PreProcessor guiclass="TestBeanGUI" testclass="JSR223PreProcessor" testname="worker admission" enabled="true"><stringProp name="scriptLanguage">groovy</stringProp><stringProp name="script">${escapeJmx(jmeterIterationBoundary(enter))}</stringProp></JSR223PreProcessor><hashTree/></hashTree>`;
  const setup=`<SetupThreadGroup guiclass="SetupThreadGroupGui" testclass="SetupThreadGroup" testname="miniperf-control-setup" enabled="true"><elementProp name="ThreadGroup.main_controller" elementType="LoopController"><boolProp name="LoopController.continue_forever">false</boolProp><stringProp name="LoopController.loops">1</stringProp></elementProp><stringProp name="ThreadGroup.num_threads">1</stringProp><stringProp name="ThreadGroup.ramp_time">0</stringProp></SetupThreadGroup><hashTree><JSR223Sampler guiclass="TestBeanGUI" testclass="JSR223Sampler" testname="control watcher" enabled="true"><stringProp name="scriptLanguage">groovy</stringProp><stringProp name="script">${escapeJmx(jmeterWorkerSetup)}</stringProp></JSR223Sampler><hashTree/></hashTree>`;
  const group=concurrencyGroup(jmeterWorkerTarget,hold);
  return jmeterScript(boundary(true)+samplers+boundary(false),concurrency,undefined,hold,setup+group);
}
// Runs in each Molotov worker. Each small JSON record is appended as one write.
const MOLOTOV_HOOK = `import json, os, time
import molotov
_starts = {}
_requests = {}
_path = os.environ['MINIPERF_MOLOTOV_REPORT']
def _write(record):
    data = (json.dumps(record, ensure_ascii=False) + "\\n").encode('utf-8')
    fd = os.open(_path, os.O_CREAT | os.O_WRONLY | os.O_APPEND, 0o600)
    try: os.write(fd, data)
    finally: os.close(fd)
@molotov.events()
async def record(event, **info):
    if event == 'current_workers':
        _write(dict(kind='workers', workers=info['workers']))
    elif event == 'scenario_start':
        key = (info['wid'], info['scenario']['name'])
        _starts[key] = (time.time(), time.monotonic())
    elif event in ('scenario_success', 'scenario_failure'):
        key = (info['wid'], info['scenario']['name'])
        start = _starts.pop(key, None)
        if start is not None:
            exc = info.get('exception')
            _write(dict(workerId=str(os.getpid()), kind='transaction', label=key[1], timestampMs=int(start[0]*1000), elapsedMs=(time.monotonic()-start[1])*1000, outcome='passed' if exc is None else ('failed_assertion' if isinstance(exc, AssertionError) else 'failed_error_code'), code=type(exc).__name__ if exc is not None else '', message=str(exc) if exc is not None else ''))
    elif event == 'sending_request':
        _requests[id(info['request'])] = (time.time(), time.monotonic())
    elif event == 'response_received':
        request = info['request']
        start = _requests.pop(id(request), None)
        if start is not None:
            response = info['response']
            record = dict(workerId=str(os.getpid()), kind='request', label=str(request.url), timestampMs=int(start[0]*1000), elapsedMs=(time.monotonic()-start[1])*1000, outcome='failed_error_code' if response.status >= 400 else 'passed', code=str(response.status), message=str(response.reason or ''))
            _write(record)
            if response.status >= 400 and os.environ['MINIPERF_NATIVE_CAPTURE'] == '1':
                from miniperf_python_evidence import molotov_exchange
                molotov_exchange(_write, record, request, response)
`;
class NativeLoad implements LifecycleInstance {
  private child?: ChildProcess;
  private jmeterProperties?:string;
  private jmeterSystemProperties?:string;
  private servers:string[]=[];
  private done = false;
  private code: number | null = null;
  private childError?: Error;
  private signalName: NodeJS.Signals | null = null;
  private drained = false;
  private observationCount = 0;
  private readonly mqttChecks = new MqttCheckResults();
  private generatedCsv = false;
  private generatedDns = false;
  private evidenceDrained = false;
  private evidenceOffset = 0;
  private evidencePending = '';
  private evidenceDecoder = new StringDecoder('utf8');
  private evidenceDropLine = false;
  private offset = 0;
  private pending = '';
  private decoder = new StringDecoder('utf8');
  private csvHeader?: string[];
  private readonly jmeterPartitionId = randomUUID();
  private xmlReader?: JmeterXmlReader;
  private dir = '';
  private samplePath = '';
  private script = '';
  private preparedPlan?:string;
  private native = false;
  private readonly k6Results = new K6Results();
  private portableK6 = false;
  private portableLoad?: {name:string; expected:number; failed:number};
  private k6Args: string[] = [];
  private binary = '';
  private pythonWorkDir?: string;
  private nativeEnv: NodeJS.ProcessEnv = process.env;
  private executionEnv: NodeJS.ProcessEnv = {};
  private scenarioRef?: string;
  private maxControlVUs?: number;
  private molotovArgs:string[]=[];
  private molotovGauge?:MolotovGauge;
  private locustArgs:string[]=[];
  private locustLimit=0;
  private csvInput?:string;
  private workers?:LocustWorkers;
  private managedLocust=false;
  private readonly locustPartition=randomUUID();
  private locustControl?: Awaited<ReturnType<typeof prepareLocustControl>>;
  private controlPort?: number;
  private rampBinding?: Awaited<ReturnType<typeof bindRampJmeter>>;
  private jmeterPluginDir?: string;
  private pinSchedule = false;
  private urlFeedback?: LocalUrlFeedback;
  private jmeterControl?: {plugins:string; sourceDir?:string; target:string; ack:string; max:number; initial:number};
  constructor(private readonly id: 'k6'|'jmeter'|'molotov'|'locust', private readonly config: Obj, private readonly owner: LifecycleContext) {}
  async prepare(): Promise<void> {
    const accepted = ['executor','scenario','scenarioId','scenario-id','scenarioName','projectDir','artifactsDir','moduleSettings','captureErrorBodies','scenario-ref','scenarioRef','artifactStem','env','runId','sessionId','runnerId','live-control','delay','start-at','concurrency','iterations','hold-for','ramp-up','throughput'];
    if (this.id === 'jmeter') accepted.push('scenarioCatalog','fileSearchPaths','functionalMode','distributed');
    accepted.push('locations','locations-weighted');
    if (this.id === 'k6') accepted.push('steps','load-source','load-segment','k6-version','files');
    if (this.id === 'locust') accepted.push('master','workers');
    if (this.id === 'molotov') accepted.push('processes','fail-on-error');
    const unknown=Object.keys(this.config).filter(key => !accepted.includes(key));
    if (unknown.length) throw new Error(`Unsupported execution options: ${unknown.join(', ')}`);
    // Cloud placement has no meaning for a local engine. The reference ignores it; say so.
    if (this.config.locations !== undefined) await this.owner.emit({kind:'diagnostic',timestamp:Date.now(),executor:this.id,severity:'warning',
      message:'Cloud locations are ignored for a local run. All load comes from this machine.'});

    const env=mapping(this.config.env,'execution env');
    for (const [key,value] of Object.entries(env)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || !['string','number','boolean'].includes(typeof value)) throw new Error('Invalid execution environment entry');
      this.executionEnv[key]=String(value);
    }
    const ref=this.config['scenario-ref'] ?? this.config.scenarioRef ?? this.config.scenarioName;
    if (ref !== undefined && typeof ref !== 'string') throw new Error('scenario-ref must be a string');
    this.scenarioRef=ref as string|undefined;
    if (this.config.artifactStem !== undefined && typeof this.config.artifactStem !== 'string') throw new Error('artifactStem must be a string');
    const scenario = {...mapping(this.config.scenario,'scenario')};
    if (typeof this.config.scenarioId !== 'string' || !this.config.scenarioId) throw new Error('scenarioId is required');
    const settings = mapping(this.config.moduleSettings, 'moduleSettings');
    let portableFiles:Record<string,string>|undefined;
    if (hasPortableSteps(this.id) && Object.hasOwn(scenario,'steps')) {
      const name = this.id === 'jmeter' ? 'JMeter' : 'Locust';
      const {concurrency,iterations} = this.config;
      const conflicts = ['env','distributed','master','workers','live-control','delay','start-at','hold-for','ramp-up','throughput'];
      if (conflicts.some(key=>this.config[key] !== undefined) || this.config.functionalMode === true ||
          (this.config.executor !== undefined && this.config.executor !== this.id) ||
          typeof concurrency !== 'number' || !Number.isSafeInteger(concurrency) || concurrency < 1 ||
          typeof iterations !== 'number' || !Number.isSafeInteger(iterations) || iterations < 1)
        throw Error(`Portable ${name} requires fixed positive integer concurrency and iterations without scheduling or environment overrides`);
      // These settings are injected by MiniPerf defaults. A portable plan
      // cannot use custom plugins, handlers or JMeter property overrides.
      for (const [key,value] of Object.entries(defaults.modules[this.id])) {
        // The fixed terminal handler may be registered for a sibling scenario.
        // Generated HTTP steps never dispatch it or install user handlers.
        if (this.id==='jmeter' && key==='protocol-handlers' &&
            (isDeepStrictEqual(settings[key],{rte:'rte'}) ||
             isDeepStrictEqual(settings[key],{...mapping(value,key),rte:'rte'}))) continue;
        if (settings[key] !== undefined && !isDeepStrictEqual(settings[key],value))
          throw Error(`Portable ${name} requires the default ${name} module options`);
      }
      if (!Array.isArray(scenario.steps) || !scenario.steps.length) throw Error(`Portable ${name} requires request steps`);
      const {portableJmeterFiles,portableLocustFiles} = await import('../journey/api-portable-jmeter.js');
      const generate = this.id === 'jmeter' ? portableJmeterFiles : portableLocustFiles;
      const files = generate(scenario,this.scenarioRef ?? this.config.scenarioId,concurrency,iterations);
      const required = this.id === 'jmeter' ? ['main.jmx'] : ['locustfile.py','requests.json'];
      const plugin = this.id === 'jmeter' ? 'correlation.groovy' : 'miniperf_correlation.py';
      if (required.some(key=>!files[key]) || Object.keys(files).some(key=>key!==plugin && !required.includes(key)))
        throw Error(`Unexpected portable ${name} files`);
      portableFiles = files;
      this.portableLoad = {name,expected:concurrency*iterations*scenario.steps.length,failed:0};
    }
    const urlProfile=this.id==='jmeter' ? urlWorkload(scenario,this.config,settings) : undefined;
    const allowedSettings = ['path','java-path','cache-dir','mirror','proxy','downloads-disabled'];
    if (this.id === 'k6') {
      allowedSettings.push('cmdline');
      if (settings.cmdline !== undefined && typeof settings.cmdline !== 'string') throw new Error('k6 cmdline must be a string');
      if (settings.cmdline) this.k6Args = settings.cmdline.split(' ');
      if (process.env.MAXOPERF_RUN_ID) checkManagedK6Flags({moduleSettings:settings});
    }
    const propertyLines:string[] = [];
    const systemLines:string[] = [];
    let jmeterDefined:Obj = {};
    if (this.id === 'jmeter') {
      allowedSettings.push('plugins','properties','system-properties');
      this.servers=jmeterServers(this.config.distributed);
      let properties={...mapping(settings.properties,'JMeter properties')};
      if (this.servers.length && (this.config['live-control']!==undefined || urlProfile?.feedback)) throw Error('Distributed JMeter does not support local live control');
      if (!urlProfile) {
        properties={...properties,...mapping(scenario.properties,'JMeter scenario properties')};
        delete scenario.properties;
      }
      jmeterDefined=properties;
      for (const [key,value] of Object.entries(properties)) {
        if (urlProfile && (key === 'concurrencyCap' || key === 'throughput')) continue;
        if (!Object.hasOwn(defaultJmeterProperties,key) && (!/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(key) ||
            /^(?:server\.|client\.|jmeter|remote_hosts|mode$|sample_sender|user\.|search_paths|plugin_dependency_paths|beanshell|system\.)/i.test(key))) throw new Error(`Unsupported JMeter property: ${key}`);
        if (typeof value !== 'string' && typeof value !== 'boolean' && typeof value !== 'number') throw new Error(`JMeter property ${key} requires a string or boolean`);
        // A properties file preserves empty strings; JMeter removes an empty -J value.
        const escaped = String(value).replace(/[^a-zA-Z0-9._-]/g, c => '\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
        propertyLines.push(`${key}=${escaped}`);
      }
      for (const [key,value] of Object.entries(mapping(settings['system-properties'],'JMeter system-properties'))) {
        if (this.servers.length) throw Error('Distributed JMeter does not support system-properties');
        if (!/^[a-zA-Z_][a-zA-Z0-9_.-]*$/.test(key) || /^(?:java\.(?:class|library|home|security)|jdk\.|sun\.|user\.dir|log4j)/i.test(key) ||
            !['string','number','boolean'].includes(typeof value)) throw Error(`Unsupported JMeter system property: ${key}`);
        // Proxy passwords stay in a private file instead of the process arguments.
        systemLines.push(`${key}=${String(value).replace(/[^a-zA-Z0-9._-]/g, c => '\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'))}`);
      }
    }
    let protocolHandlers: string[] | undefined;
    if (this.id === 'jmeter') {
      if (builtinClass(String(settings.class)) === 'jmeter') allowedSettings.push('class');
      const alias = builtinClass(String(settings.class)) === 'jmeter' && this.config.executor !== 'jmeter';
      if (settings['protocol-handlers'] !== undefined || (alias && scenario.script === undefined)) {
        // The built-in executor inherits the default handlers. Class aliases declare their own.
        protocolHandlers = jmeterHandlerNames(settings['protocol-handlers'], !alias);
        allowedSettings.push('protocol-handlers');
      }
    }
    // Plugins are never detected from the script here, so only the reference's "off" is accepted.
    if (this.id === 'jmeter' && settings['detect-plugins'] === false) allowedSettings.push('detect-plugins');
    if (this.id === 'locust' || this.id === 'molotov') allowedSettings.push('version','python-path','auto-install');
    const unsupportedSettings=Object.keys(settings).filter(key => !allowedSettings.includes(key));
    if (unsupportedSettings.length) throw new Error(`Unsupported ${this.id} module options: ${unsupportedSettings.join(', ')}`);
    const selected = settings.path ?? process.env[`MINIPERF_${this.id.toUpperCase()}_PATH`] ?? this.id;
    if (typeof selected !== 'string' || !selected) throw new Error(`Invalid ${this.id} executable path`);
    this.binary = selected;
    const script = scenario.script;
    const k6Csv=this.id==='k6'&&scenario['data-sources']!==undefined;
    if(k6Csv){
      if(this.config['load-source']!=='yaml')throw Error('k6 CSV requires load-source: yaml');
      if(script!==undefined||this.k6Args.length||['hold-for','ramp-up','throughput','live-control','steps','files'].some(k=>this.config[k]!==undefined))
        throw Error('k6 CSV requires fixed generated iterations without scripts, live control or cmdline overrides');
      if(this.config.captureErrorBodies===true&&process.env.MAXOPERF_RUN_ID)
        throw Error('Managed k6 CSV cannot use captureErrorBodies');
    }
    if(this.id==='k6'&&this.config.files!==undefined){
      const files=this.config.files;
      if(typeof script!=='string'||!Array.isArray(files)||!files.length)
        throw Error('k6 execution.files requires a native script and a list of input files');
      const project=typeof this.config.projectDir==='string'?this.config.projectDir:this.owner.provenance?.source??process.cwd();
      for(const path of files){
        if(typeof path!=='string'||!path||!(await stat(resolve(project,path))).isFile())
          throw Error('Expected a regular k6 input file');
      }
    }
    const k6Iterations = this.id==='k6' && script===undefined && this.config['load-source']!==undefined
      ? k6GeneratedIterations(this.config,this.executionEnv) : undefined;
    const root = typeof this.config.artifactsDir === 'string' ? this.config.artifactsDir : tmpdir();
    await mkdir(root, {recursive:true}); this.dir = await mkdtemp(join(root, `${this.id}-`));
    if (propertyLines.length) {
      this.jmeterProperties = join(this.dir,'native.properties');
      await writeFile(this.jmeterProperties,propertyLines.join('\n')+'\n',{mode:0o600});
    }
    if (systemLines.length) {
      this.jmeterSystemProperties = join(this.dir,'system.properties');
      await writeFile(this.jmeterSystemProperties,systemLines.join('\n')+'\n',{mode:0o600});
    }
    if(this.id==='jmeter') this.rampBinding=await bindRampJmeter(this.owner.signal,this.dir);
    if(this.servers.length && this.rampBinding) throw Error('Distributed JMeter cannot use a local jmx-rampup controller');
    this.samplePath = join(this.dir, this.id === 'jmeter' ? 'samples.jtl' : 'samples.jsonl');
    if (this.config['live-control'] !== undefined) {
      const problems=validateLiveControlConfig({...this.config,executor:this.id});if(problems.length)throw new Error(problems.join('; '));
      if (!this.owner.registerControl) throw new Error('Live control requires a control registry');
      if (this.id === 'k6' && process.platform !== 'linux') throw new Error('k6 live control requires Linux child-listener verification');
      const control=mapping(this.config['live-control'],'live-control');
      if (Object.keys(control).some(key=>!['max-vus',...(this.id === 'jmeter' ? ['plugins-dir'] : [])].includes(key))) throw new Error('Unsupported live-control option');
      this.maxControlVUs=integer(control['max-vus'],1,'max-vus');
      const initial=integer(this.config.concurrency,1,'concurrency');
      if (this.maxControlVUs < initial || this.config['hold-for'] === undefined || durationMs(this.config['hold-for']) <= 0 || this.config.iterations !== undefined) throw new Error('Live control requires hold-for and max-vus at least concurrency');
      if (this.id === 'locust') this.locustControl=await prepareLocustControl(this.dir,initial,this.maxControlVUs);
      if (this.id === 'jmeter') {
        if (this.maxControlVUs > 1000) throw new Error('JMeter control maximum is 1000 virtual users');
        const plugins=join(this.dir,'control-plugins');
        this.jmeterControl={plugins,sourceDir:control['plugins-dir'] as string|undefined,target:join(this.dir,'control-target.json'),ack:join(this.dir,'control-ack.json'),max:this.maxControlVUs,initial};
        await writeFile(this.jmeterControl.target,JSON.stringify({target:initial,revision:0}),{mode:0o600});
      }
    }
    if (this.id === 'jmeter' && this.config.captureErrorBodies === true) this.xmlReader = new JmeterXmlReader();
    if (portableFiles) {
      if (this.rampBinding) throw Error('Portable JMeter does not support a jmx-rampup controller');
      for (const [name,text] of Object.entries(portableFiles))
        await writeFile(join(this.dir,name),text,{mode:0o600,flag:'wx'});
      if (this.id === 'locust') {
        // The exported LoadTestShape owns per-user iterations. Keep the
        // normal request listener without its shared request cap or timer.
        this.locustArgs = ['--headless','--only-summary','--exit-code-on-error','1'];
        this.script = join(this.dir,'locustfile.py');
        await this.prepareLocustHook();
      } else this.script = join(this.dir,'main.jmx');
      return;
    }
    if (this.config.captureErrorBodies === true && (this.id === 'k6' && script !== undefined)) await this.owner.emit({kind:'diagnostic',timestamp:Date.now(),executor:this.id,message:'Failed-exchange body capture is unavailable for this native script; observations remain enabled'});
    if (this.id==='locust') {
      const project=typeof this.config.projectDir==='string'?this.config.projectDir:this.owner.provenance?.source??process.cwd();
      const plan=await locustPlan(this.config,scenario,project);
      if(this.config.master){
        this.workers=new LocustWorkers(this.locustPartition);
        if(this.config.captureErrorBodies===true)await this.owner.emit({kind:'diagnostic',timestamp:Date.now(),executor:'locust',
          message:'Locust worker statistics do not include HTTP bodies. Failed-exchange capture is unavailable.'});
      }
      if(plan.csv){
        if(this.config.captureErrorBodies===true){
          if(process.env.MAXOPERF_RUN_ID)
            throw Error('Managed Locust CSV cannot use captureErrorBodies');
          await this.owner.emit({kind:'diagnostic',timestamp:Date.now(),executor:'locust',
            message:'Locust CSV disables failed-exchange capture to keep row values private. Request observations remain enabled.'});
        }
        this.csvInput=JSON.stringify(plan.csv);
      }
      this.locustArgs=plan.args;
      this.locustLimit=plan.limit;
      if(plan.requests) {
        this.script=join(this.dir,'generated_locust.py');
        await writeFile(this.script,locustTask,{mode:0o600});
        await writeFile(join(this.dir,'requests.json'),JSON.stringify(plan.requests),{mode:0o600});
      } else {
        if(typeof script!=='string'||!script)throw Error('Native script must be a nonempty path');
        this.script=resolve(project,script);
        this.native=true;
        await readFile(this.script);
      }
      await this.prepareLocustHook();
      return;
    }
    if (script !== undefined) {
      if (typeof script !== 'string' || !script) throw new Error('Native script must be a nonempty path');
      const planFields = this.id === 'jmeter' ? ['modifications','variables','headers','properties'] : [];
      const extra = Object.keys(scenario).filter(key => key !== 'script' && !planFields.includes(key) && !(this.id === 'molotov' && key === 'think-time'));
      if (extra.length) throw new Error(`Unsupported native scenario fields: ${extra.join(', ')}`);
      if (this.id === 'jmeter' && (this.config.throughput !== undefined || (this.servers.length && ['concurrency','hold-for','ramp-up'].some(k => this.config[k] !== undefined)))) throw new Error('Native script load overrides are unsupported; configure the native script directly');
      const projectDir = typeof this.config.projectDir === 'string' ? this.config.projectDir : (this.owner.provenance?.source ?? process.cwd());
      this.script = isAbsolute(script) ? script : resolve(projectDir, script); this.native = true;
      const source = await readFile(this.script);
      if (this.id === 'k6') {
        const warnings:string[]=[];
        const scriptText = source.toString('utf8');
        this.portableK6 = [portableK6Header,perUserK6Header].some(header=>scriptText.startsWith(header+'\n'));
        if (this.portableK6) {
          const reserved = 'MINIPERF_K6_SHARD_USERS';
          const internal = [reserved,'MINIPERF_K6_SCHEDULE'];
          if ([...Object.keys(this.executionEnv), ...Object.keys(process.env)].some(k => internal.includes(k.toUpperCase())) ||
              this.k6Args.some(arg => internal.some(key=>arg.toUpperCase().includes(key)) || /^--no-thresholds(?:=|$)/.test(arg)))
            throw Error('Remove portable k6 shard or threshold overrides');
          // Only a runner with a bound scenario manifest can partition the
          // reviewed YAML schedule. Never give other native scripts this flag.
          const {MAXOPERF_RUN_ID, MAXOPERF_RUNNER_ID, MAXOPERF_SCENARIO_MANIFEST} = process.env;
          const vus = this.config.concurrency;
          if (MAXOPERF_RUN_ID && MAXOPERF_RUNNER_ID && MAXOPERF_SCENARIO_MANIFEST &&
              this.config.runId === MAXOPERF_RUN_ID && this.config.runnerId === MAXOPERF_RUNNER_ID &&
              this.config.artifactStem && this.config['scenario-id'] === this.config.scenarioId &&
              this.config['load-source'] === 'yaml' && typeof vus === 'number' && Number.isSafeInteger(vus) && vus > 0)
            this.k6Args.push('--env', reserved + '=' + vus);
        }
        let schedule=k6NativeShortcuts(scriptText,this.config,message=>warnings.push(message),this.executionEnv);
        // Load flags would replace the one k6 executor that accepts live changes. Give it the billed users and time instead.
        if (process.env.MAXOPERF_RUN_ID && this.config['load-source']===undefined && /\.[cm]?[jt]s$/.test(this.script) && scriptText.includes('externally-controlled') &&
            schedule.length===4 && schedule[0]==='--vus' && schedule[2]==='--duration') {
          const entry=join(this.dir,'managed-live.js');
          await writeFile(entry,k6LiveEntry(this.script,Number(schedule[1]),schedule[3]!),{mode:0o600});
          this.script=entry;
          schedule=[];
        }
        this.k6Args.unshift(...schedule);
        this.pinSchedule=process.env.MAXOPERF_RUN_ID!==undefined && this.config['load-source']==='script';
        this.k6Results.metrics=new K6Metrics();
        this.k6Results.countIterations=!k6Imports(scriptText,'http');
        this.k6Results.platform=platformResults();
        if (process.env.MAXOPERF_RUN_ID && scriptText.startsWith(perUserK6Header+'\n')) {
          // Anyone can write the portable header. Own the scenario so a look-alike cannot choose its VUs.
          const entry=join(this.dir,'managed-portable.js');
          const scenario={executor:'per-vu-iterations',vus:this.config.concurrency,iterations:this.config.iterations};
          await writeFile(entry,`import main, {options as own} from ${JSON.stringify(this.script)};
export default main;
export const options = {...own, scenarios: {default: ${JSON.stringify(scenario)}}};
`,{mode:0o600});
          this.script=entry;
        }
        // Keep user flags, paths and environment values out of the diagnostics.
        for (const message of warnings)
          await this.owner.emit({kind:'diagnostic',timestamp:Date.now(),executor:'k6',severity:'warning',message});
        await this.owner.emit({kind:'diagnostic',timestamp:Date.now(),executor:'k6',
          message:schedule.length?'Native k6 schedule '+schedule.join(' '):'Native k6 schedule supplied by the script'});
      }
      if (this.id === 'jmeter') {
        const {iterations,concurrency}=this.config;
        let modified:string|undefined;
        const seconds=(key:'ramp-up'|'hold-for')=>{
          if(this.config[key]===undefined)return undefined;
          const value=durationMs(this.config[key])/1000;
          if(!Number.isSafeInteger(value)||value>2147483647)throw new Error('JMeter ramp and hold must use whole seconds within the 32-bit duration limit');
          return value;
        };
        const ramp=seconds('ramp-up'),hold=seconds('hold-for');
        const edited=['modifications','variables','headers'].some(key=>scenario[key]!==undefined);
        if(iterations!==undefined || concurrency!==undefined || ramp!==undefined || hold!==undefined || edited) {
          modified=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(source);
          if(edited) {
            const warnings:string[]=[];
            modified=jmeterScenarioOverrides(modified,scenario,message=>warnings.push(message));
            for(const message of warnings)await this.owner.emit({kind:'diagnostic',timestamp:Date.now(),executor:'jmeter',severity:'warning',message});
          }
          if(concurrency!==undefined) {
            const result=jmeterConcurrency(modified,concurrency);
            modified=result.xml;
            if(result.total!==concurrency) await this.owner.emit({kind:'diagnostic',timestamp:Date.now(),executor:'jmeter',
              severity:'warning',message:`JMeter concurrency requested ${concurrency} threads, independent group rounding assigned ${result.total}`});
          }
          if(iterations!==undefined || ramp!==undefined || hold!==undefined)
            modified=jmeterIterations(modified,iterations===undefined?undefined:integer(iterations,1,'iterations'),ramp,hold);
        }
        await this.prepareJmeterPlugins('',settings,[],modified ?? source.toString('utf8'));
        if(modified!==undefined) {
          // The native engine resolves CSV, includes and script-defined paths against its JMX directory.
          const path=join(dirname(this.script),`.miniperf-${randomUUID()}.jmx`);
          const file=await open(path,'wx',0o600);
          this.preparedPlan=path;
          try { await file.writeFile(modified); } finally { await file.close(); }
          this.script=path;
        }
      }
      if (this.id === 'molotov' && this.config.captureErrorBodies === true) {
        await writeFile(join(this.dir,'miniperf_python_evidence.py'),pythonEvidence,{mode:0o600});
      }
      if (this.id === 'molotov') {
        this.molotovArgs = molotovArgs(this.config,scenario);
        this.molotovGauge = new MolotovGauge();
        await writeFile(join(this.dir,'miniperf_molotov_hook.py'), MOLOTOV_HOOK);
      }
      return;
    }
    if (this.id === 'molotov') throw new Error(`${this.id} requires a native scenario script`);
    const ordinaryJmeter = this.id === 'jmeter' && !urlProfile && !this.jmeterControl;
    if ((!ordinaryJmeter && this.config['ramp-up'] !== undefined) || (this.config.throughput !== undefined && !urlProfile && (!ordinaryJmeter || this.servers.length))) throw new Error(`Unsupported generated load setting: ${this.config['ramp-up'] !== undefined && !ordinaryJmeter ? 'ramp-up' : 'throughput'} is not available for ${this.id}`);
    if (this.id === 'k6' && this.config['hold-for'] !== undefined && this.config.iterations !== undefined) throw new Error('Combining iterations and hold-for is unsupported for k6');
    const timer=ordinaryJmeter && this.config.throughput!==undefined ? generatedTimer(this.config) : undefined;
    const concurrency = ordinaryJmeter ? generatedJmeterConcurrency(this.config.concurrency)
      : urlProfile?.feedback ? 1 : integer(this.config.concurrency,1,'concurrency');
    const iterations = k6Iterations ?? integer(this.config.iterations,1,'iterations');
    this.script = join(this.dir, this.id === 'k6' ? 'generated.js' : 'generated.jmx');
    if(k6Csv){
      const project=typeof this.config.projectDir==='string'?this.config.projectDir:this.owner.provenance?.source??process.cwd();
      this.csvInput=await k6CsvScript(scenario,project,concurrency,iterations);
      if(this.config.captureErrorBodies===true)await this.owner.emit({kind:'diagnostic',timestamp:Date.now(),executor:'k6',
        message:'k6 CSV disables failed-exchange capture to keep row values private. Request observations remain enabled.'});
      // User config, URL and error tags can persist expanded query strings.
      const config=join(this.dir,'k6-config.json');
      await writeFile(config,'{}',{mode:0o600,flag:'wx'});
      this.k6Args.push('--config',config,'--address','','--no-summary','--system-tags','method,status,scenario,expected_response,name');
      this.script='-';
    } else if (this.id === 'k6') {
      await writeFile(this.script, k6Script(requests(scenario),concurrency,iterations,this.config['hold-for'],this.config.captureErrorBodies === true,this.maxControlVUs));
    } else {
      const searchPaths = this.config.fileSearchPaths ?? [];
      if (!Array.isArray(searchPaths) || searchPaths.some(dir => typeof dir !== 'string')) throw new Error('Invalid JMeter file search paths');
      // The local copy may have distributed properties stripped. Preserve
      // its catalog identity for include cycles independently of scenario-ref.
      const rootScenario=urlProfile?.scenario ?? scenario;
      const catalog={...mapping(this.config.scenarioCatalog,'scenarios')};
      for(const name of Object.keys(catalog))if(catalog[name]===this.config.scenario)catalog[name]=rootScenario;
      let samplers = await prepareJmeterRequestTree(rootScenario,catalog,{
        mqttMinimumChecks:this.mqttChecks,
        projectDir:typeof this.config.projectDir === 'string' ? this.config.projectDir : process.cwd(), fileSearchPaths:searchPaths,
        properties:jmeterDefined,
        artifactsDir:this.dir, protocolArtifactsDir:root, protocolHandlers, signal:this.owner.signal, functionalMode:this.config.functionalMode === true,
        requireGrpcDescriptor:!grpcCompilerBundled() && (settings['downloads-disabled']===true || downloadsDisabled({...process.env,...this.executionEnv})),
      });
      this.generatedDns = samplers.includes('<DNSCacheManager ');
      this.generatedCsv = samplers.includes('<CSVDataSet ') || /<[\w.]+\.RandomCSVDataSetConfig /.test(samplers);
      if (urlProfile) {
        this.urlFeedback=urlProfile.feedback;
        samplers=urlProfile.timer+urlProfile.pause+samplers;
      }
      if(timer) samplers=timer+samplers;
      await this.prepareJmeterPlugins(samplers, settings,timer ? [jmeterThroughputPlugin,jmeterCommonPlugin] : urlProfile?.plugins);
      const hold = this.config['hold-for'];
      const threadGroup=urlProfile?.feedback ? concurrencyGroup(String(this.config.concurrency),hold) : undefined;
      const plan=this.jmeterControl ? jmeterControlScript(samplers,concurrency,hold)
        : jmeterScript(samplers,concurrency,this.config.iterations === undefined ? undefined : iterations,hold,threadGroup,this.config['ramp-up']);
      await writeFile(this.script,plan);
    }
  }
  private async prepareLocustHook() {
    this.managedLocust=Boolean(process.env.MAXOPERF_RUN_ID);
    if(!this.csvInput&&this.config.captureErrorBodies===true)await writeFile(join(this.dir,'miniperf_python_evidence.py'),pythonEvidence,{mode:0o600});
    await writeFile(join(this.dir,'miniperf_locust.py'),(this.locustControl?.preamble??'')+locustHook,{mode:0o600});
  }
  private async prepareJmeterPlugins(generatedTree:string, settings:Obj, required:readonly JmeterPluginFile[]=[], plan=generatedTree) {
    const destination = this.jmeterControl?.plugins ?? join(this.dir,'protocol-plugins');
    const needed=this.jmeterControl ? [jmeterConcurrencyPlugin,jmeterCommonPlugin,...required] : required;
    if (await prepareJmeterProtocolPlugins(destination,generatedTree,settings,{...process.env,...this.executionEnv},this.owner.signal,needed,
      {plan,controlDir:this.jmeterControl?.sourceDir})) {
      this.jmeterPluginDir=destination;
    }
  }
  async startup(context: LifecycleContext): Promise<void> {
    let prefixArgs:readonly string[] = [];
    if (context.signal.aborted) throw context.signal.reason ?? new Error('Run aborted');
    if (this.id === 'k6' || this.id === 'jmeter') {
      const settings = mapping(this.config.moduleSettings, 'moduleSettings');
      const stringOption = (key:string) => { const value=settings[key]; if (value !== undefined && typeof value !== 'string') throw new Error(`${key} must be a string`); return value as string|undefined; };
      if (settings['downloads-disabled'] !== undefined && typeof settings['downloads-disabled'] !== 'boolean') throw new Error('downloads-disabled must be boolean');
      const major=this.id==='k6' && this.config['k6-version']!==undefined ? String(this.config['k6-version']) : undefined;
      if (major!==undefined && major!=='1' && major!=='2') throw new Error('k6-version must be 1 or 2');
      const versioned=major===undefined ? undefined : process.env[`MINIPERF_K6_V${major}_PATH`];
      const tool=await resolveNativeTool(this.id,{configuredPath:stringOption('path') ?? versioned,javaPath:stringOption('java-path'),cacheDir:stringOption('cache-dir'),mirror:stringOption('mirror'),proxy:stringOption('proxy'),downloadsDisabled:settings['downloads-disabled'] as boolean|undefined,env:{...process.env,...this.executionEnv},signal:context.signal});
      this.binary=tool.path; this.nativeEnv=tool.env; prefixArgs=tool.prefixArgs;
      // A k6 script that opens a browser gets a Chrome from the MiniPerf cache unless the user or the machine provides one.
      if (this.id==='k6') this.nativeEnv={...this.nativeEnv,...await k6BrowserEnvironment(this.script,{...process.env,...this.nativeEnv,...this.executionEnv},context.signal)};
      if (major!==undefined && tool.version.split('.')[0]!==major)
        throw new Error(`This run requires k6 ${major}.x but found ${tool.version}. Set MINIPERF_K6_V${major}_PATH or modules.k6.path.`);
      if (this.pinSchedule) {
        const hold=durationMs(this.config['hold-for']);
        this.script=await pinK6Schedule({binary:this.binary,script:this.script,args:this.k6Args,dir:this.dir,
          cwd:typeof this.config.projectDir === 'string' ? this.config.projectDir : process.cwd(),
          env:{...this.nativeEnv,...this.executionEnv},peak:Number(this.config.concurrency),holdMs:hold,signal:context.signal});
      }
    } else {
      const settings = mapping(this.config.moduleSettings, 'moduleSettings');
      // A worker must use its installed, version-checked executable even if the workload requests installation.
      if (this.managedLocust && settings['auto-install'] !== undefined && typeof settings['auto-install'] !== 'boolean')
        throw Error('auto-install must be boolean');
      const tool = await resolveLoadPython(this.id, this.managedLocust ? {...settings,'auto-install':false} : settings, {...process.env,...this.executionEnv},
        typeof this.config.projectDir === 'string' ? this.config.projectDir : process.cwd(), context.signal);
      this.binary = tool.path; prefixArgs = tool.prefix;
      this.pythonWorkDir = tool.workDir;
    }
    if (this.id === 'k6' && this.maxControlVUs !== undefined) {
      const socket=createServer();
      await new Promise<void>((resolve,reject)=>{socket.once('error',reject);socket.listen(0,'127.0.0.1',()=>resolve());});
      const address=socket.address(); if (!address || typeof address === 'string') throw new Error('Cannot reserve k6 control port');
      this.controlPort=address.port;
      await new Promise<void>((resolve,reject)=>socket.close(error=>error ? reject(error) : resolve()));
    }
    const args = this.id === 'locust' ? [...this.locustArgs,'-f',join(this.dir,'miniperf_locust.py')] : this.id === 'molotov' ? [...this.molotovArgs,this.script] : this.id === 'k6' ? ['run','--quiet',...(this.controlPort ? ['--address',`127.0.0.1:${this.controlPort}`] : []),'--out',`json=${this.samplePath}`,'--no-usage-report',...this.k6Args,this.script] : ['-n','-t',this.script,'-l',this.samplePath,'-j',join(this.dir,'jmeter.log'),`-Jjmeter.save.saveservice.output_format=${this.xmlReader ? 'xml' : 'csv'}`,'-Jjmeter.save.saveservice.assertion_results_failure_message=true',...(this.jmeterPluginDir ? [`-Jsearch_paths=${this.jmeterPluginDir}`] : []),...(this.jmeterControl ? [`-Jminiperf.target.file=${this.jmeterControl.target}`,`-Jminiperf.ack.file=${this.jmeterControl.ack}`] : []),...(this.xmlReader ? ['-Jjmeter.save.saveservice.assertion_results=all','-Jjmeter.save.saveservice.response_data.on_error=true','-Jjmeter.save.saveservice.samplerData=true','-Jjmeter.save.saveservice.responseHeaders=true','-Jjmeter.save.saveservice.requestHeaders=true','-Jjmeter.save.saveservice.url=true'] : [])];
    if (this.locustControl) args.push('--miniperf-local-users');
    if (this.generatedDns)
      args.push('-Dsun.net.inetaddr.ttl=0');
    if (this.jmeterProperties) args.push('-q',this.jmeterProperties);
      if (this.jmeterSystemProperties) args.push('-S',this.jmeterSystemProperties);
    if (this.servers.length) {
      args.push('-R'+this.servers.join(','),'-Jclient.continue_on_fail=false','-Jjmeter.save.saveservice.hostname=true');
      if (this.jmeterProperties) args.push('-G',this.jmeterProperties);
      if (this.xmlReader) args.push('-Jmode=Standard');
    }
    if (this.rampBinding) args.push(...this.rampBinding.args);
    // Match the native KPI listener: a parent transaction contributes one row in both JTL formats.
    if (this.urlFeedback) args.push(`-JconcurrencyCap=${this.urlFeedback.cap}`,`-Jthroughput=${this.urlFeedback.initial}`);
    if (this.id === 'jmeter' && !this.native && !this.xmlReader) args.push('-Jjmeter.save.saveservice.subresults=false');
    const out = openSync(join(this.dir,'stdout.log'),'w',0o600), err = openSync(join(this.dir,'stderr.log'),'w',0o600);
    try {
      const projectDir=typeof this.config.projectDir === 'string' ? this.config.projectDir : process.cwd();
      // A worker can point k6 at a directory it collects, for handleSummary and other script outputs.
      const outputs=this.id==='k6' ? process.env.MINIPERF_SCRIPT_OUTPUT_DIR : undefined;
      if (outputs) await mkdir(outputs,{recursive:true});
      const cwd=this.native ? outputs ? resolve(outputs) : projectDir : this.dir;
      let env=recordingEnvironment(context,this.nativeEnv);
      if(this.csvInput&&recordingProxy in context)throw Error(this.id+' CSV cannot use a recording proxy');
      if(this.csvInput&&this.id==='k6'){
        env={...env};
        for(const key of Object.keys(env))if(/^K6_/i.test(key))delete env[key];
      }
      if (this.id === 'molotov' || this.id === 'locust') {
        const base=await pythonChildEnvironment(this.binary,cwd,{...process.env,...this.executionEnv},context.signal);
        if(this.csvInput){
          // The generated task already runs in a fresh directory. Do not let
          // ~/.locust.conf or LOCUST_LOGFILE persist expanded CSV query values.
          for(const key of Object.keys(base))if(/^LOCUST_/i.test(key))delete base[key];
          base.HOME=cwd;
          base.USERPROFILE=cwd;
        }
        env={...recordingEnvironment(context,base), ...this.locustControl?.env, MINIPERF_NATIVE_CAPTURE:!this.csvInput&&this.config.captureErrorBodies === true ? '1' : '0',
          MINIPERF_LOCUST_CSV:this.csvInput?'1':'0',
          MINIPERF_LOCUST_PORTABLE:this.portableLoad?'1':'0', MINIPERF_LOCUST_MASTER:this.workers?'1':'0',
          ...(this.workers&&{LOCUST_MASTER_BIND_HOST:base.LOCUST_MASTER_BIND_HOST??'127.0.0.1',LOCUST_EXPECT_WORKERS_MAX_WAIT:base.LOCUST_EXPECT_WORKERS_MAX_WAIT??'60'}),
          MINIPERF_MOLOTOV_REPORT:this.samplePath, MINIPERF_LOCUST_REPORT:this.samplePath, MINIPERF_LOCUST_LIMIT:String(this.locustLimit), MINIPERF_LOCUST_SCRIPT:this.script,
          PYTHONPATH:[this.dir,base.PYTHONPATH].filter(Boolean).join(process.platform === 'win32' ? ';' : ':')};
      }
      context.signal.throwIfAborted();
      // Pass rows only through the child pipe. Native diagnostics can
      // include expanded URLs, so retain only the sanitized listener events.
      this.child = spawn(this.binary,[...prefixArgs,...args],{cwd,env:nativeChildEnvironment(env),
        stdio:this.csvInput?['pipe','ignore','ignore']:['ignore',out,err],detached:process.platform !== 'win32'});
      this.child.once('error', error => { this.childError = error; });
      this.child.once('close', (code, signal) => { this.code=code; this.signalName=signal; this.done=true; });
      if(this.csvInput){
        const stream=this.child.stdin!;
        stream.on('error',()=>{this.childError=Error(this.id+' CSV input failed');});
        stream.end(this.csvInput);
      }
    } finally { closeSync(out); closeSync(err); }
    if (this.locustControl) {
      context.registerControl!(await this.locustControl.registration(()=>this.done,context.signal));
      return;
    }
    if (this.jmeterControl) {
      const config=this.jmeterControl;
      const observe=async()=>{
        if (this.done) throw new Error('JMeter control child has exited');
        const value=JSON.parse(await readFile(config.ack,'utf8'));
        if (!Number.isSafeInteger(value.nativeActive) || value.nativeActive < 0 ||
            !Array.isArray(value.workerIds) || value.workerIds.length !== value.active || new Set(value.workerIds).size !== value.active ||
            !Array.isArray(value.drainingIds) || value.drainingIds.length !== value.draining || new Set(value.drainingIds).size !== value.draining ||
            !value.drainingIds.every((id: unknown) => value.workerIds.includes(id))) throw new Error('Invalid JMeter worker observation');
        const now = Date.now();
        if (!Number.isFinite(value.updatedAt) || value.updatedAt > now + 1000) throw new Error('Invalid JMeter observation timestamp');
        if (now - value.updatedAt > 2000) throw new StaleJmeterObservation('JMeter native observation is stale');
        return value;
      };
      const deadline=Date.now()+20000; let last:unknown;
      while (Date.now()<deadline && !this.done) {
        context.signal.throwIfAborted();
        try {
          const observed=await observe();
          if (observed.active !== config.initial || observed.nativeActive !== config.initial || observed.target !== config.initial || observed.revision !== 0) throw new Error('JMeter worker count not ready');
          const registration=createJmeterFileControl({plan:'generated-ctg',targetFile:config.target,observe});
          const apply=registration.apply;
          registration.apply=async(command,signal)=>{
            if (typeof command.target === 'number' && command.target > config.max) return {status:'rejected',observed:{},reason:'Requested VUs exceed configured maximum'};
            return apply(command,signal);
          };
          context.registerControl!(registration); return;
        } catch (error) {last=error; await sleep(50,undefined,{signal:context.signal});}
      }
      throw new Error(`Could not establish JMeter native control: ${last instanceof Error ? last.message : 'native child exited'}`);
    }
    if (this.controlPort && this.maxControlVUs && this.child?.pid) {
      const deadline=Date.now()+10000; let last:unknown;
      while (Date.now()<deadline && !this.done) {
        context.signal.throwIfAborted();
        try {
          if (!await this.ownsControlPort()) throw new Error('k6 control listener not owned by child');
          const registration=await createK6Control({origin:`http://127.0.0.1:${this.controlPort}`,maxVUs:this.maxControlVUs,externallyControlled:true,signal:context.signal});
          const apply=registration.apply;
          const snapshot=registration.snapshot;
          if (snapshot) registration.snapshot=async signal=>{
            if (this.done || !await this.ownsControlPort()) throw new Error('Native control listener is no longer owned by the active child');
            return snapshot(signal);
          };
          registration.apply=async(command,signal)=>{
            if (this.done || !await this.ownsControlPort()) return {status:'rejected',observed:{},reason:'Native control listener is no longer owned by the active child'};
            return apply(command,signal);
          };
          context.registerControl!(registration); return;
        } catch (error) { last=error; await sleep(50,undefined,{signal:context.signal}); }
      }
      throw new Error(`Could not establish owned k6 control listener: ${last instanceof Error ? last.message : 'native child exited'}`);
    }
  }
  private async ownsControlPort():Promise<boolean> {
    if (process.platform !== 'linux' || !this.child?.pid || !this.controlPort || this.done) return false;
    try {
      const fdDir=`/proc/${this.child.pid}/fd`;
      const links=await Promise.all((await readdir(fdDir)).map(fd=>readlink(`${fdDir}/${fd}`).catch(()=>'')));
      const inodes=new Set(links.map(link=>/^socket:\[(\d+)\]$/.exec(link)?.[1]).filter(Boolean));
      const table=await readFile(`/proc/${this.child.pid}/net/tcp`,'utf8');
      return table.split('\n').slice(1).some(line=>{const fields=line.trim().split(/\s+/);return fields[1]?.toUpperCase()===`0100007F:${this.controlPort!.toString(16).padStart(4,'0').toUpperCase()}` && fields[3]==='0A' && inodes.has(fields[9]);});
    } catch { return false; }
  }
  async check(context: LifecycleContext): Promise<boolean> {
    // A child can append its last records and exit while the consumer awaits emit().
    const final = this.done;
    if (!this.drained) {
      await this.drain(context, final);
      this.drained = final;
    }
    await this.finishEvidence(context, final);
    if (!final) return false;
    if (this.childError) throw new Error(`Failed to start ${this.id}: ${this.childError.message}`);
    if(this.code===0 && this.rampBinding) await this.rampBinding.verify();
    if (this.id === 'k6' && this.code !== null && this.code !== 0)
      throw new K6Exit(this.code, String(this.config.scenarioId), this.dir, this.portableK6 && this.k6Results.portableFailure);
    // Locust exits 1 when any request failed. On the platform a failed request is a result.
    if (this.code !== 0 && !(this.id === 'locust' && this.code === 1 && this.observationCount && platformResults()))
      throw new Error(`${this.id} exited ${this.code ?? `on ${this.signalName}`}; see ${this.dir}`);
    // A native zero exit alone cannot establish that the portable budget
    // completed. Check all observed results after the final drain.
    if (this.portableLoad && !context.signal.aborted) {
      const {name,failed,expected} = this.portableLoad;
      if (failed) throw Error(`Portable ${name} failed ${failed} of ${this.observationCount} observed requests`);
      if (this.observationCount !== expected)
        throw Error(`Portable ${name} observed ${this.observationCount} of ${expected} expected requests`);
    }
    // Explicit managed iterations are an assignment. The native time limit can
    // end the child successfully before that assignment has been fulfilled.
    if (this.managedLocust && !this.portableLoad && this.config.iterations && !context.signal.aborted && this.observationCount !== this.locustLimit)
      throw Error(`Managed Locust completed ${this.observationCount} of ${this.locustLimit} requests; check the time limit or early script exit`);
    if (this.id === 'molotov' && this.observationCount === 0) throw new Error('Molotov completed without observations');
    if (this.id === 'locust' && this.observationCount === 0) throw new Error('Locust completed without request observations');
    if (this.id === 'k6' && this.observationCount === 0 && !this.k6Results.completedIteration) {
      // Splitting a schedule can leave a worker nothing to do. That is its whole share, not a broken script.
      if (!this.k6Args.includes('--execution-segment') || this.k6Results.metrics?.active !== false)
        throw new Error('k6 completed without request observations');
      await context.emit({kind:'diagnostic',timestamp:Date.now(),executor:'k6',message:'This load-segment has no VUs or iterations. No requests were sent.'});
    }
    // k6 exits 0 when iterations throw, whether or not earlier requests succeeded.
    // Locust exits 1, as it does for failed requests.
    if ((this.id === 'k6' || (this.id === 'locust' && this.code === 1)) && !context.signal.aborted) {
      for await (const line of createInterface({input:createReadStream(join(this.dir,'stderr.log')),crlfDelay:Infinity}))
        if (/level=error (?:msg="Uncaught \(in promise\)|.* source=stacktrace$)|^MiniPerf: a Locust task raised an error$/.test(line))
        {
          if (!this.observationCount || !platformResults()) throw new Error(`${this.id} script errors; see ${this.dir}`);
          await context.emit({kind:'diagnostic',timestamp:Date.now(),executor:this.id,severity:'warning',message:`The ${this.id === 'k6' ? 'k6' : 'Locust'} script threw an error in at least one iteration; see ${this.dir}`});
          break;
        }
    }
    if (this.id === 'jmeter' && this.observationCount === 0) {
      if (this.servers.length) throw Error('Distributed JMeter completed without remote observations');
      const log=await readFile(join(this.dir,'jmeter.log'),'utf8');
      if (/\b(?:FATAL|ERROR)\b[^\n]*Uncaught exception in thread|\bFATAL\b/.test(log)) throw new Error(`JMeter reported a fatal thread error and emitted no samples; see ${this.dir}`);
      if (this.generatedCsv) throw new Error('Generated JMeter CSV workload produced no samples');
    }
    return true;
  }
  async shutdown(): Promise<void> {
    if (!this.child || this.done || !this.child.pid) return;
    const child=this.child;
    const closed=new Promise<void>(resolve=>child.once('close',()=>resolve()));
    if (this.id==='jmeter' && await shutdownJmeter(child,join(this.dir,'stdout.log'),closed,nativeTerminationSignal()).catch(()=>false)) return;
    await stopChild(child,closed,3000);
  }
  async postProcess(context: LifecycleContext): Promise<void> {
    try {
      if (this.done && !this.drained) { this.drained=true; await this.drain(context, true); }
      if (this.done) await this.finishEvidence(context, true);
    } finally {
      if(this.preparedPlan) await rm(this.preparedPlan,{force:true});
      await maskFiles(this.dir);
      if (this.pythonWorkDir) await rm(this.pythonWorkDir, {recursive:true, force:true});
    }
  }
  private async finishEvidence(context:LifecycleContext, final:boolean):Promise<void> {
    if (!this.csvInput && !this.evidenceDrained && this.id === 'k6' && !this.native && this.config.captureErrorBodies === true) { await this.k6Evidence(context,final); if (final) this.evidenceDrained=true; }
  }
  private async drain(context: LifecycleContext, final: boolean): Promise<void> {
    let file;
    try { file=await open(this.samplePath,'r'); }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
        if (final && this.code === 0) throw new Error(`${this.id} completed without a native result file`);
        return;
      }
      throw e;
    }
    try {
      const info=await file.stat();
      if (info.size < this.offset) throw new Error(`${this.id} result file was truncated`);
      const buffer=Buffer.allocUnsafe(64*1024);
      // A fast remote peer can finish before the next peer starts. JMeter
      // reopens the JTL and overwrites </testResults> and its line ending.
      // Leave that suffix on disk until the controller exits.
      const end=info.size-(!final && this.xmlReader && this.servers.length ? 32 : 0);
      while (this.offset < end) {
        const {bytesRead}=await file.read(buffer,0,Math.min(buffer.length,end-this.offset),this.offset);
        if (!bytesRead) break;
        this.offset += bytesRead;
        this.pending += this.decoder.write(buffer.subarray(0,bytesRead));
        await this.consume(context,false);
      }
      if (final) { this.pending += this.decoder.end(); await this.consume(context,true); }
      if (this.workers && final) {
        const id=String(this.config.scenarioId);
        for(const event of this.workers.finish(id,this.scenarioRef??id))await context.emit({...event,executor:'locust'});
      }
      if (this.id==='k6') await this.flushK6(context,final,true);
    } finally { await file.close(); }
  }
  private async flushK6(context:LifecycleContext,final=false,live=false) {
    await this.k6Results.flush(async sample=>{
      this.observationCount++;
      await context.emit({...sample,executor:'k6',scenarioId:this.config.scenarioId,...(this.scenarioRef!==undefined && {scenarioRef:this.scenarioRef})});
    },final,live);
    const metrics=this.k6Results.metrics;
    if (!metrics) return;
    for (const row of metrics.drain(final ? Infinity : Math.floor(Date.now()/1000)-2))
      await context.emit({kind:'engine-metric',timestamp:row.timestamp*1000,executor:'k6',
        row:{...row,executor:'k6',scenario_id:this.config.scenarioId,scenario_ref:this.scenarioRef ?? this.config.scenarioId}});
    const warning=metrics.warning();
    if (warning) await context.emit({kind:'diagnostic',timestamp:Date.now(),executor:'k6',severity:'warning',message:warning});
  }
  private jmeterAssertion(message:string|undefined, status:number):boolean {
    // The portable assertion runs extraction only after matching the expected
    // status, which may itself be a 4xx or 5xx. Keep normal HTTP errors intact.
    if (this.portableLoad && (message === 'MiniPerf JSON correlation failed' ||
        message === 'MiniPerf header correlation failed' || message === 'MiniPerf body correlation failed')) return true;
    return !!message && !(Number.isFinite(status) && status >= 400);
  }
  private async consume(context: LifecycleContext, final: boolean): Promise<void> {
    if (this.xmlReader) {
      const input=this.pending; this.pending='';
      for (const sample of this.xmlReader.write(input,final && this.code === 0)) await this.jmeterObservation(context,sample);
      return;
    }
    let boundary = -1;
    if (this.id === 'jmeter') {
      let quoted=false;
      for (let i=0;i<this.pending.length;i++) {
        if (this.pending[i] === '"') {
          if (quoted && this.pending[i+1] === '"') i++;
          else quoted=!quoted;
        } else if (this.pending[i] === '\n' && !quoted) boundary=i;
      }
      if (final && quoted) throw new Error('Malformed JMeter CSV output');
    } else boundary=this.pending.lastIndexOf('\n');
    const length=final ? this.pending.length : boundary+1;
    const input=this.pending.slice(0,length);
    this.pending=this.pending.slice(length);
    if (this.pending.length > 8*1024*1024) throw new Error(`${this.id} result record exceeds 8 MiB`);
    if (!input) return;
    if (this.id === 'k6' || this.id === 'molotov' || this.id === 'locust') {
      for (const line of input.split('\n').filter(line => line.trim())) {
        let event: any; try { event=JSON.parse(line); } catch { throw new Error(`Invalid ${this.id} JSON result`); }
        if (this.id === 'molotov' || this.id === 'locust') {
          if (this.molotovGauge && event.kind === 'workers') {
            this.molotovGauge.update(event.workers);
            continue;
          }
          if(this.workers){this.observationCount+=this.workers.add(event);continue;}
          if (event.kind === 'exchange') {
            if(this.csvInput)throw Error('Unexpected Locust CSV exchange');
            if (this.config.captureErrorBodies === true) {
              const decode = (body: {prefix:string; length:number} | null) => body === null ? null : Buffer.from(body.prefix,'base64');
              // Both Python hooks capture HTTP requests. Molotov scenario failures have their own transaction records.
              await this.evidence(context,{...event,sampleKind:'request',timestamp:event.timestampMs,duration:event.elapsedMs,
                requestBody:decode(event.requestBody),requestBodyBytes:event.requestBody?.length,
                responseBody:decode(event.responseBody),responseBodyBytes:event.responseBody?.length,source:`${this.id}-hook`});
            }
            continue;
          }
          if ((this.managedLocust || this.portableLoad) && event.kind !== 'request') throw Error('Expected a managed Locust request observation');
          if (this.portableLoad && event.outcome !== 'passed') this.portableLoad.failed++;
          if (!['request','transaction'].includes(event.kind) || !['passed','failed_assertion','failed_error_code'].includes(event.outcome) || !Number.isFinite(event.timestampMs) || !Number.isFinite(event.elapsedMs)) throw new Error(`Invalid ${this.id} event`);
          const metrics=this.id==='locust'?{
            ...(Number.isSafeInteger(event.size)&&event.size>=0&&{bytes:event.size}),
            ...(Number.isSafeInteger(event.users)&&event.users>=0&&{concurrency:event.users,partitionId:this.locustPartition}),
            ...(Number.isInteger(event.status)&&event.status>=100&&event.status<=599&&{responseCode:String(event.status)})
          }:this.molotovGauge?.metrics(event.kind,event.code);
          await this.emitObservation(context,{metrics,timestampMs:event.timestampMs,elapsedMs:event.elapsedMs,label:String(event.label),kind:event.kind,workerId:event.workerId,outcome:event.outcome,code:event.code,message:event.message});
          continue;
        }
        this.k6Results.json(event,Buffer.byteLength(line));
      }
      if (this.id==='k6') await this.flushK6(context);
    } else {
      const records: NativeObservation[] = [];
      const rows=parseCsvRows(input, final, 'JMeter CSV output');
      if (!this.csvHeader) this.csvHeader=rows.shift();
      const names=this.csvHeader ?? [];
      for (const fields of rows) {
        if (fields.length !== names.length) throw new Error('Invalid JMeter CSV row');
        const row=Object.fromEntries(names.map((name,i)=>[name,fields[i]]));
        this.rampBinding?.observe(row.grpThreads);
        const timestampMs=Number(row.timeStamp), elapsedMs=Number(row.elapsed);
        if (!Number.isFinite(timestampMs) || !Number.isFinite(elapsedMs) || !['true','false'].includes(row.success)) throw new Error('Invalid JMeter timing or outcome');
        const failed = row.success === 'false'; const status=Number(row.responseCode);
        if (failed && this.portableLoad) this.portableLoad.failed++;
        const assertion = this.mqttChecks.failed(row.label ?? '',row.responseCode,row.responseMessage)
          || this.jmeterAssertion(row.failureMessage,status);
        const gauge=this.servers.length ? remoteGauge(this.jmeterPartitionId,row.Hostname,row.threadName,row.grpThreads) : undefined;
        records.push({timestampMs,elapsedMs,metrics:jmeterObservationMetrics(gauge ? {...row,allThreads:gauge.allThreads} : row,row.responseCode,gauge?.partitionId ?? this.jmeterPartitionId),label:row.label ?? '',outcome:!failed?'passed':assertion?'failed_assertion':'failed_error_code',...(failed && {code:row.responseCode,message:row.failureMessage || row.responseMessage})});
      }
      for (const record of records) await this.emitObservation(context, record);
    }
  }

  private async emitObservation(context: LifecycleContext, record: NativeObservation): Promise<void> {
    this.observationCount++;
    await context.emit({
      kind: 'observation', timestamp: record.timestampMs, timestampMs: record.timestampMs,
      scenarioId: this.config.scenarioId, ...(this.scenarioRef !== undefined && {scenarioRef: this.scenarioRef}),
      executor: this.id, label: record.label,
      // The platform reads each Locust request as its own transaction, as its rules do.
      sampleKind: this.id === 'locust' && platformResults() ? 'transaction' : record.kind ?? 'transaction',
      ...record.metrics, ...(record.workerId && {workerId: record.workerId}),
      outcome: record.outcome, elapsedMs: record.elapsedMs,
      ...(record.outcome !== 'passed' && {error: {code: record.code, message: record.message}}),
    });
  }

  private evidence(context:LifecycleContext, data:CapturedExchange) {
    return emitFailedExchange(context,{scenarioId:String(this.config.scenarioId),scenarioRef:this.scenarioRef,executor:this.id},data);
  }
  private async jmeterObservation(context:LifecycleContext, sample:JmeterSample):Promise<void> {
    this.rampBinding?.observe(sample.groupThreads);
    const gauge=this.servers.length ? remoteGauge(this.jmeterPartitionId,sample.hostname,sample.threadName,sample.groupThreads) : undefined;
    const status=Number(sample.code), failed=!sample.success;
    if (failed && this.portableLoad) this.portableLoad.failed++;
    const message=sample.assertion || sample.message || '';
    const assertion = !sample.httpSample && this.mqttChecks.failed(sample.label,sample.code,sample.message)
      || this.jmeterAssertion(sample.assertion,status);
    const outcome=!failed?'passed':assertion?'failed_assertion':'failed_error_code';
    this.observationCount++;
    await context.emit({
      kind:'observation',timestamp:sample.timestampMs,timestampMs:sample.timestampMs,scenarioId:this.config.scenarioId,
      ...(this.scenarioRef !== undefined && {scenarioRef:this.scenarioRef}),
      executor:this.id,label:sample.label,sampleKind:'transaction',outcome,elapsedMs:sample.elapsedMs,
      ...(sample.failedTransactionUrls && {failedTransactionUrls:sample.failedTransactionUrls}),
      ...(sample.failedEmbeddedResources && {failedEmbeddedResources:sample.failedEmbeddedResources}),
      ...jmeterObservationMetrics(gauge ? {...sample.metrics,allThreads:gauge.allThreads} : sample.metrics,
        sample.code,gauge?.partitionId ?? this.jmeterPartitionId),
      ...(failed && {error:{code:sample.code,message}}),
    });
    if (!failed) return;
    const exchange=jmeterFailedExchange(sample);
    if (exchange) await this.evidence(context,exchange);
    else await context.emit({kind:'diagnostic',timestamp:sample.timestampMs,executor:this.id,message:'Failed sampler has no observed HTTP exchange; body evidence unavailable'});
  }
  private async k6Evidence(context:LifecycleContext, final:boolean):Promise<void> {
    const file=await open(join(this.dir,'stderr.log'),'r');
    try {
      const size=(await file.stat()).size;
      if (size < this.evidenceOffset) throw new Error('k6 diagnostics were truncated');
      const buffer=Buffer.allocUnsafe(64*1024);
      while (this.evidenceOffset < size) {
        const {bytesRead}=await file.read(buffer,0,Math.min(buffer.length,size-this.evidenceOffset),this.evidenceOffset);
        if (!bytesRead) break;
        this.evidenceOffset += bytesRead;
        await this.consumeEvidence(context,this.evidenceDecoder.write(buffer.subarray(0,bytesRead)),false);
      }
      if (final) await this.consumeEvidence(context,this.evidenceDecoder.end(),true);
    } finally { await file.close(); }
  }
  private async consumeEvidence(context:LifecycleContext, chunk:string, final:boolean):Promise<void> {
    this.evidencePending += chunk;
    for (;;) {
      const index=this.evidencePending.indexOf('\n');
      if (index < 0 && !final) {
        if (this.evidencePending.length > 8*1024*1024) { this.evidencePending=''; this.evidenceDropLine=true; }
        break;
      }
      if (index < 0 && !this.evidencePending) break;
      const line=index < 0 ? this.evidencePending : this.evidencePending.slice(0,index);
      this.evidencePending=index < 0 ? '' : this.evidencePending.slice(index+1);
      if (this.evidenceDropLine || line.length > 8*1024*1024) {
        this.evidenceDropLine=false;
        await context.emit({kind:'diagnostic',timestamp:Date.now(),executor:'k6',message:'An oversized diagnostics line was omitted from evidence'});
        continue;
      }
      if (!line.includes('MP_CAPTURE:')) continue;
      const matched=/\bmsg=("(?:\\.|[^"\\])*")/.exec(line);
      if (!matched) throw new Error('Invalid k6 evidence marker');
      const decoded=JSON.parse(matched[1]);
      if (typeof decoded !== 'string' || !decoded.startsWith('MP_CAPTURE:')) continue;
      const event=JSON.parse(decoded.slice('MP_CAPTURE:'.length));
      const headers=(value:unknown):Record<string,string> => value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k,v])=>[k,Array.isArray(v)?v.join(', '):String(v)])) : {};
      const responseHeaders=headers(event.responseHeaders);
      const contentType=Object.entries(responseHeaders).find(([key])=>key.toLowerCase()==='content-type')?.[1] ?? '';
      const opaque=/^(?:application\/octet-stream|image\/|audio\/|video\/)/i.test(contentType);
      const responseBody=typeof event.responseBody === 'string' && !opaque && !event.responseBody.includes('\uFFFD') ? event.responseBody : null;
      await this.evidence(context,{timestamp:event.timestamp,duration:event.duration,label:event.label,code:String(event.status),message:String(event.message),method:event.method,url:event.url ?? null,requestHeaders:headers(event.requestHeaders),responseHeaders,requestBody:typeof event.requestBody === 'string'?event.requestBody:null,responseBody,source:'k6-generated-http',status:event.status>=100?event.status:null});
    }
  }

}
function adapter(id: 'k6'|'jmeter'|'molotov'|'locust'): LifecycleModule { return {create(config,context) { const execution=mapping(config,'execution'); if (id === 'k6' && execution['cohort-control'] !== undefined) return new CohortK6(execution,context,requests); return new NativeLoad(id,execution,context); }}; }
export const loadExecutors: Record<string,LifecycleModule> = {k6:adapter('k6'),jmeter:adapter('jmeter'),molotov:adapter('molotov'),locust:adapter('locust')};
