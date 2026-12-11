import { spawn, type ChildProcess } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { mkdir, mkdtemp, open, readFile, writeFile } from 'node:fs/promises';
import { StringDecoder } from 'node:string_decoder';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import type { LifecycleContext, LifecycleInstance, LifecycleModule } from '@maxoperf/miniperf-sdk';
import { durationMs, mapping } from '../plan.js';

type Obj = Record<string, unknown>;
type Request = { url: string; method: string; body?: string; headers: Record<string,string>; label: string };
const xml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
function integer(value: unknown, fallback: number, name: string): number {
  const number = value ?? fallback;
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1) throw new Error(`${name} must be a positive integer`);
  return number;
}
function requests(scenario: Obj): Request[] {
  const unsupportedScenario = Object.keys(scenario).filter(k => !['requests'].includes(k));
  if (unsupportedScenario.length) throw new Error(`Unsupported generated scenario fields: ${unsupportedScenario.join(', ')}`);
  if (!Array.isArray(scenario.requests) || !scenario.requests.length) throw new Error('Generated scenario requires requests');
  return scenario.requests.map((item, index) => {
    const request = typeof item === 'string' ? {url:item} : mapping(item, `request ${index}`);
    const unsupported = Object.keys(request).filter(k => !['url','method','body','headers','label'].includes(k));
    if (unsupported.length) throw new Error(`Unsupported generated request fields: ${unsupported.join(', ')}`);
    if (typeof request.url !== 'string') throw new Error('Request URL must be a string');
    const parsed = new URL(request.url);
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Request URL must use HTTP or HTTPS');
    const method = request.method ?? 'GET';
    if (typeof method !== 'string' || !/^[A-Za-z]+$/.test(method)) throw new Error('Invalid request method');
    if (request.body !== undefined && typeof request.body !== 'string') throw new Error('Only string request bodies are supported');
    const headers = mapping(request.headers, 'request headers');
    if (Object.values(headers).some(v => typeof v !== 'string')) throw new Error('Request header values must be strings');
    if (request.label !== undefined && typeof request.label !== 'string') throw new Error('Request label must be a string');
    return {url: request.url, method:method.toUpperCase(), headers:headers as Record<string,string>, label: (request.label as string | undefined) ?? request.url, ...(typeof request.body === 'string' && {body:request.body})};
  });
}
function k6Script(reqs: Request[], concurrency: number, iterations: number, hold: unknown): string {
  const options = hold === undefined ? {vus:concurrency,iterations} : {vus:concurrency,duration:`${durationMs(hold)}ms`};
  return `import http from 'k6/http';\nexport const options = ${JSON.stringify(options)};\nexport default function(){\n${reqs.map(r => `http.request(${JSON.stringify(r.method)},${JSON.stringify(r.url)},${JSON.stringify(r.body ?? null)},{headers:${JSON.stringify(r.headers)},tags:{name:${JSON.stringify(r.label)}}});`).join('\n')}\n}\n`;
}
function jmeterScript(reqs: Request[], concurrency: number, iterations: number, hold: unknown): string {
  const samplers = reqs.map(r => {
    const u = new URL(r.url);
    const headers = Object.entries(r.headers).map(([k,v]) => `<elementProp name="" elementType="Header"><stringProp name="Header.name">${xml(k)}</stringProp><stringProp name="Header.value">${xml(v)}</stringProp></elementProp>`).join('');
    const body = r.body === undefined ? '' : `<elementProp name="" elementType="HTTPArgument"><boolProp name="HTTPArgument.always_encode">false</boolProp><stringProp name="Argument.value">${xml(r.body)}</stringProp><stringProp name="Argument.metadata">=</stringProp></elementProp>`;
    return `<HTTPSamplerProxy guiclass="HttpTestSampleGui" testclass="HTTPSamplerProxy" testname="${xml(r.label)}" enabled="true"><elementProp name="HTTPsampler.Arguments" elementType="Arguments"><collectionProp name="Arguments.arguments">${body}</collectionProp></elementProp>${r.body === undefined ? '' : '<boolProp name="HTTPSampler.postBodyRaw">true</boolProp>'}<stringProp name="HTTPSampler.domain">${xml(u.hostname)}</stringProp><stringProp name="HTTPSampler.port">${xml(u.port)}</stringProp><stringProp name="HTTPSampler.protocol">${xml(u.protocol.slice(0,-1))}</stringProp><stringProp name="HTTPSampler.path">${xml(u.pathname + u.search)}</stringProp><stringProp name="HTTPSampler.method">${xml(r.method)}</stringProp><boolProp name="HTTPSampler.follow_redirects">true</boolProp><boolProp name="HTTPSampler.use_keepalive">true</boolProp></HTTPSamplerProxy><hashTree>${headers ? `<HeaderManager guiclass="HeaderPanel" testclass="HeaderManager" testname="Headers" enabled="true"><collectionProp name="HeaderManager.headers">${headers}</collectionProp></HeaderManager><hashTree/>` : ''}</hashTree>`;
  }).join('');
  const duration = hold === undefined ? '' : `<boolProp name="ThreadGroup.scheduler">true</boolProp><stringProp name="ThreadGroup.duration">${durationMs(hold)/1000}</stringProp>`;
  const loops = hold === undefined ? String(iterations) : '-1';
  return `<?xml version="1.0" encoding="UTF-8"?><jmeterTestPlan version="1.2" properties="5.0" jmeter="5.6.3"><hashTree><TestPlan guiclass="TestPlanGui" testclass="TestPlan" testname="Plan" enabled="true"><boolProp name="TestPlan.functional_mode">false</boolProp><boolProp name="TestPlan.serialize_threadgroups">false</boolProp><elementProp name="TestPlan.user_defined_variables" elementType="Arguments" guiclass="ArgumentsPanel" testclass="Arguments" testname="Variables" enabled="true"><collectionProp name="Arguments.arguments"/></elementProp></TestPlan><hashTree><ThreadGroup guiclass="ThreadGroupGui" testclass="ThreadGroup" testname="Load" enabled="true"><stringProp name="ThreadGroup.on_sample_error">continue</stringProp><elementProp name="ThreadGroup.main_controller" elementType="LoopController" guiclass="LoopControlPanel" testclass="LoopController" testname="Loop" enabled="true"><boolProp name="LoopController.continue_forever">false</boolProp><stringProp name="LoopController.loops">${loops}</stringProp></elementProp><stringProp name="ThreadGroup.num_threads">${concurrency}</stringProp><stringProp name="ThreadGroup.ramp_time">0</stringProp>${duration}</ThreadGroup><hashTree>${samplers}</hashTree></hashTree></hashTree></jmeterTestPlan>`;
}
function csv(text: string, final: boolean): string[][] {
  const rows: string[][] = []; let row: string[] = [], cell = '', quoted = false;
  for (let i=0; i<text.length; i++) {
    const c=text[i];
    if (quoted) { if (c === '"' && text[i+1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c; }
    else if (c === '"' && !cell) quoted=true;
    else if (c === ',') { row.push(cell); cell=''; }
    else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row=[]; cell=''; }
    else cell += c;
  }
  if (final && quoted) throw new Error('Malformed JMeter CSV output');
  if (final && (cell || row.length)) { row.push(cell); rows.push(row); }
  return rows;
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
    if event == 'scenario_start':
        key = (info['wid'], info['scenario']['name'])
        _starts[key] = (time.time(), time.monotonic())
    elif event in ('scenario_success', 'scenario_failure'):
        key = (info['wid'], info['scenario']['name'])
        start = _starts.pop(key, None)
        if start is not None:
            exc = info.get('exception')
            _write(dict(kind='transaction', label=key[1], timestampMs=int(start[0]*1000), elapsedMs=(time.monotonic()-start[1])*1000, outcome='passed' if exc is None else ('failed_assertion' if isinstance(exc, AssertionError) else 'failed_error_code'), code=type(exc).__name__ if exc else '', message=str(exc) if exc else ''))
    elif event == 'sending_request':
        _requests[id(info['request'])] = (time.time(), time.monotonic())
    elif event == 'response_received':
        request = info['request']
        start = _requests.pop(id(request), None)
        if start is not None:
            response = info['response']
            _write(dict(kind='request', label=str(request.url), timestampMs=int(start[0]*1000), elapsedMs=(time.monotonic()-start[1])*1000, outcome='failed_error_code' if response.status >= 400 else 'passed', code=str(response.status), message=str(response.reason or '')))
`;
const LOCUST_HOOK = `import json, os, runpy, sys, time
from locust import events
_report = os.environ['MINIPERF_LOCUST_REPORT']
@events.request.add_listener
def _observe(request_type, name, response_time, response_length, exception, **kw):
    response = kw.get('response')
    status = getattr(response, 'status_code', None)
    record = dict(kind='request', label=name, timestampMs=int(kw.get('start_time', time.time())*1000), elapsedMs=response_time, outcome='passed' if exception is None else ('failed_assertion' if isinstance(exception, AssertionError) else 'failed_error_code'), code=str(status) if status is not None else '', message=str(exception) if exception is not None else '')
    data = (json.dumps(record, ensure_ascii=False) + "\\n").encode('utf-8')
    fd = os.open(_report, os.O_CREAT | os.O_WRONLY | os.O_APPEND, 0o600)
    try: os.write(fd, data)
    finally: os.close(fd)
_script = os.environ['MINIPERF_LOCUST_SCRIPT']
sys.path.insert(0, os.path.dirname(_script))
for _name, _value in runpy.run_path(_script).items():
    if not _name.startswith('_'):
        globals()[_name] = _value
del _value
`;
class NativeLoad implements LifecycleInstance {
  private child?: ChildProcess;
  private done = false;
  private code: number | null = null;
  private childError?: Error;
  private signalName: NodeJS.Signals | null = null;
  private drained = false;
  private offset = 0;
  private pending = '';
  private decoder = new StringDecoder('utf8');
  private csvHeader?: string[];
  private dir = '';
  private samplePath = '';
  private script = '';
  private native = false;
  private binary = '';
  constructor(private readonly id: 'k6'|'jmeter'|'molotov'|'locust', private readonly config: Obj, private readonly owner: LifecycleContext) {}
  async prepare(): Promise<void> {
    const scenario = mapping(this.config.scenario,'scenario');
    if (typeof this.config.scenarioId !== 'string' || !this.config.scenarioId) throw new Error('scenarioId is required');
    const settings = mapping(this.config.moduleSettings, 'moduleSettings');
    const selected = settings.path ?? process.env[`MINIPERF_${this.id.toUpperCase()}_PATH`] ?? this.id;
    if (typeof selected !== 'string' || !selected) throw new Error(`Invalid ${this.id} executable path`);
    this.binary = selected;
    const root = typeof this.config.artifactsDir === 'string' ? this.config.artifactsDir : tmpdir();
    await mkdir(root, {recursive:true}); this.dir = await mkdtemp(join(root, `${this.id}-`));
    this.samplePath = join(this.dir, this.id === 'jmeter' ? 'samples.jtl' : 'samples.jsonl');
    const script = scenario.script;
    if (script !== undefined) {
      if (typeof script !== 'string' || !script) throw new Error('Native script must be a nonempty path');
      const extra = Object.keys(scenario).filter(key => key !== 'script');
      if (extra.length) throw new Error(`Unsupported native scenario fields: ${extra.join(', ')}`);
      if (this.id !== 'molotov' && this.id !== 'locust' && ['concurrency','iterations','hold-for','ramp-up','throughput'].some(k => this.config[k] !== undefined)) throw new Error('Native script load overrides are unsupported; configure the native script directly');
      const projectDir = typeof this.config.projectDir === 'string' ? this.config.projectDir : (this.owner.provenance?.source ?? process.cwd());
      this.script = isAbsolute(script) ? script : resolve(projectDir, script); this.native = true;
      await readFile(this.script);
      if (this.id === 'molotov') {
        if (this.config.throughput !== undefined) throw new Error('Molotov throughput control is unsupported');
        if (this.config.iterations === undefined && this.config['hold-for'] === undefined) throw new Error('Molotov requires iterations or hold-for');
        await writeFile(join(this.dir,'miniperf_molotov_hook.py'), MOLOTOV_HOOK);
      }
      if (this.id === 'locust') {
        if (this.config['hold-for'] === undefined || this.config.iterations !== undefined || this.config['ramp-up'] !== undefined || this.config.throughput !== undefined) throw new Error('Locust requires hold-for; iteration, ramp-up and throughput overrides are unsupported');
        await writeFile(join(this.dir,'miniperf_locust.py'), LOCUST_HOOK);
      }
      return;
    }
    if (this.id === 'molotov' || this.id === 'locust') throw new Error(`${this.id} requires a native scenario script`);
    if (this.config['ramp-up'] !== undefined || this.config.throughput !== undefined) throw new Error('Unsupported generated load setting');
    if (this.config['hold-for'] !== undefined && this.config.iterations !== undefined) throw new Error('Combining iterations and hold-for is unsupported');
    const list = requests(scenario), concurrency = integer(this.config.concurrency,1,'concurrency'), iterations = integer(this.config.iterations,1,'iterations');
    this.script = join(this.dir, this.id === 'k6' ? 'generated.js' : 'generated.jmx');
    await writeFile(this.script, this.id === 'k6' ? k6Script(list,concurrency,iterations,this.config['hold-for']) : jmeterScript(list,concurrency,iterations,this.config['hold-for']));
  }
  async startup(context: LifecycleContext): Promise<void> {
    if (context.signal.aborted) throw context.signal.reason ?? new Error('Run aborted');
    const args = this.id === 'locust' ? ['--headless','--only-summary','--users',String(integer(this.config.concurrency,1,'concurrency')),'--spawn-rate',String(integer(this.config.concurrency,1,'concurrency')),'--run-time',`${durationMs(this.config['hold-for']) / 1000}s`,'--exit-code-on-error','1','-f',join(this.dir,'miniperf_locust.py')] : this.id === 'molotov' ? ['--workers',String(integer(this.config.concurrency,1,'concurrency')), ...(this.config.iterations !== undefined ? ['--max-runs',String(integer(this.config.iterations,1,'iterations'))] : []), ...(this.config['hold-for'] !== undefined ? ['--duration',String(durationMs(this.config['hold-for'])/1000)] : []), ...(this.config['ramp-up'] !== undefined ? ['--ramp-up',String(durationMs(this.config['ramp-up'])/1000)] : []), ...(this.config['fail-on-error'] === true ? ['--fail','1'] : []), '--use-extension=miniperf_molotov_hook', this.script] : this.id === 'k6' ? ['run','--quiet','--out',`json=${this.samplePath}`,this.script] : ['-n','-t',this.script,'-l',this.samplePath,'-j',join(this.dir,'jmeter.log'),'-Jjmeter.save.saveservice.output_format=csv','-Jjmeter.save.saveservice.assertion_results_failure_message=true'];
    const out = openSync(join(this.dir,'stdout.log'),'w'), err = openSync(join(this.dir,'stderr.log'),'w');
    try {
      this.child = spawn(this.binary,args,{cwd: this.native ? (typeof this.config.projectDir === 'string' ? this.config.projectDir : process.cwd()) : this.dir, stdio:['ignore',out,err], detached:process.platform !== 'win32', ...((this.id === 'molotov' || this.id === 'locust') && {env:{...process.env, MINIPERF_MOLOTOV_REPORT:this.samplePath, MINIPERF_LOCUST_REPORT:this.samplePath, MINIPERF_LOCUST_SCRIPT:this.script, PYTHONPATH:[this.dir,process.env.PYTHONPATH].filter(Boolean).join(process.platform === 'win32' ? ';' : ':')}})});
      this.child.once('error', error => { this.childError = error; });
      this.child.once('close', (code, signal) => { this.code=code; this.signalName=signal; this.done=true; });
    } finally { closeSync(out); closeSync(err); }
  }
  async check(context: LifecycleContext): Promise<boolean> {
    if (!this.drained) { await this.drain(context, this.done); if (this.done) this.drained=true; }
    if (!this.done) return false;
    if (this.childError) throw new Error(`Failed to start ${this.id}: ${this.childError.message}`);
    if (this.code !== 0) throw new Error(`${this.id} exited ${this.code ?? `on ${this.signalName}`}; see ${this.dir}`);
    return true;
  }
  async shutdown(): Promise<void> {
    if (!this.child || this.done || !this.child.pid) return;
    try { if (process.platform !== 'win32') process.kill(-this.child.pid,'SIGTERM'); else this.child.kill('SIGTERM'); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e; }
    await new Promise<void>(resolve => { if (this.done) return resolve(); const timer=setTimeout(() => { try { if (process.platform !== 'win32') process.kill(-this.child!.pid!,'SIGKILL'); else this.child!.kill('SIGKILL'); } catch {} },3000); this.child!.once('close',()=>{clearTimeout(timer); resolve();}); });
  }
  async postProcess(context: LifecycleContext): Promise<void> { if (this.done && !this.drained) { this.drained=true; await this.drain(context, true); } }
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
      while (this.offset < info.size) {
        const {bytesRead}=await file.read(buffer,0,Math.min(buffer.length,info.size-this.offset),this.offset);
        if (!bytesRead) break;
        this.offset += bytesRead;
        this.pending += this.decoder.write(buffer.subarray(0,bytesRead));
        await this.consume(context,false);
      }
      if (final) { this.pending += this.decoder.end(); await this.consume(context,true); }
    } finally { await file.close(); }
  }
  private async consume(context: LifecycleContext, final: boolean): Promise<void> {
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
    const records: {timestampMs:number; elapsedMs:number; label:string; outcome:'passed'|'failed_error_code'|'failed_assertion'; kind?:'request'|'transaction'; code?:string; message?:string}[] = [];
    if (this.id === 'k6' || this.id === 'molotov' || this.id === 'locust') {
      for (const line of input.split('\n').filter(line => line.trim())) {
        let event: any; try { event=JSON.parse(line); } catch { throw new Error(`Invalid ${this.id} JSON result`); }
        if (this.id === 'molotov' || this.id === 'locust') {
          if (!['request','transaction'].includes(event.kind) || !['passed','failed_assertion','failed_error_code'].includes(event.outcome) || !Number.isFinite(event.timestampMs) || !Number.isFinite(event.elapsedMs)) throw new Error(`Invalid ${this.id} event`);
          records.push({timestampMs:event.timestampMs,elapsedMs:event.elapsedMs,label:String(event.label),kind:event.kind,outcome:event.outcome,code:event.code,message:event.message});
          continue;
        }
        if (event.type !== 'Point' || event.metric !== 'http_req_duration') continue;
        const data=event.data, tags=data?.tags ?? {}, timestampMs=Date.parse(data?.time), elapsedMs=Number(data?.value);
        if (!Number.isFinite(timestampMs) || !Number.isFinite(elapsedMs)) throw new Error('Invalid k6 timing');
        const code = String(tags.status ?? ''), failed = tags.expected_response === 'false' || Boolean(tags.error) || (Number(code) >= 400);
        records.push({timestampMs,elapsedMs,label:String(tags.name ?? tags.url ?? ''),outcome:failed?'failed_error_code':'passed',...(failed && {code,message:String(tags.error || `Response code: ${code}`)})});
      }
    } else {
      const rows=csv(input, final);
      if (!this.csvHeader) this.csvHeader=rows.shift();
      const names=this.csvHeader ?? [];
      for (const fields of rows) {
        if (fields.length !== names.length) throw new Error('Invalid JMeter CSV row');
        const row=Object.fromEntries(names.map((name,i)=>[name,fields[i]]));
        const timestampMs=Number(row.timeStamp), elapsedMs=Number(row.elapsed);
        if (!Number.isFinite(timestampMs) || !Number.isFinite(elapsedMs) || !['true','false'].includes(row.success)) throw new Error('Invalid JMeter timing or outcome');
        const failed = row.success === 'false'; const status=Number(row.responseCode);
        records.push({timestampMs,elapsedMs,label:row.label ?? '',outcome:!failed?'passed':row.failureMessage && !(Number.isFinite(status) && status >= 400) ? 'failed_assertion':'failed_error_code',...(failed && {code:row.responseCode,message:row.failureMessage || row.responseMessage})});
      }
    }
    for (const record of records) await context.emit({kind:'observation',timestamp:record.timestampMs, timestampMs:record.timestampMs,scenarioId:this.config.scenarioId,...(typeof this.config.scenarioName === 'string' && {scenarioRef:this.config.scenarioName}),executor:this.id,label:record.label,sampleKind:record.kind ?? 'transaction',outcome:record.outcome,elapsedMs:record.elapsedMs,...(record.outcome !== 'passed' && {error:{code:record.code,message:record.message}})});
  }

}
function adapter(id: 'k6'|'jmeter'|'molotov'|'locust'): LifecycleModule { return {create(config,context) { return new NativeLoad(id,mapping(config,'execution'),context); }}; }
export const loadExecutors: Record<string,LifecycleModule> = {k6:adapter('k6'),jmeter:adapter('jmeter'),molotov:adapter('molotov'),locust:adapter('locust')};
