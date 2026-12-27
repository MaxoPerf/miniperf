import { statSync } from 'node:fs';
import {platformResults} from '../result-profile.js';
import { extname, resolve } from 'node:path';
import {workloadJmeterRequest,workloadJmeterAssertion,workloadTransaction} from '../workload-keys.js';
import {YamlKeyConflict} from '../yaml-spelling.js';
import {jmeterProtocolHandlers} from '../builtin-modules.js';
import { boundarySubjects, matchNumber } from './load/jmeter-extractor-fields.js';
import { markupExtractors } from './load/jmeter-markup.js';
import { mqttSampler, type MqttCheckResults } from './load/jmeter-mqtt.js';
import { rteSampler, rteServer } from './load/jmeter-rte.js';
import { grpcDefaults, grpcSampler } from './load/jmeter-grpc.js';
import { element, bool, prop, escapeJmx } from './load/jmeter-elements.js';
export { escapeJmx } from './load/jmeter-elements.js';
import { durationMs, isObject, mapping } from '../plan.js';
import { prepareJmeterCsv, type JmeterCsvInputs } from './load/jmeter-csv.js';
import { parseHttpRequest } from './load/http-requests.js';

type Obj = Record<string, unknown>;
function only(config: Obj, fields: string[], location: string): void {
  const unknown = Object.keys(config).filter(key => !fields.includes(key));
  if (unknown.length) throw new Error(`Unsupported ${location} fields: ${unknown.join(', ')}`);
}

function text(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value) throw new Error(`${name} must be a nonempty string`);
  return value;
}

function flag(value: unknown, fallback: boolean, name: string): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') throw new Error(`${name} must be boolean`);
  return value;
}

function responseAssertions(input: unknown): string {
  if (input === undefined) return '';
  if (!Array.isArray(input)) throw new Error('JMeter assert must be a list');
  const checks = input.map(item => {
    const rule: Obj = isObject(item) ? workloadJmeterAssertion(item) : {contains:item};
    only(rule,['subject','contains','regexp','whole','not','assume-success'],'JMeter assertion');
    const subject = rule.subject === undefined ? 'body' : rule.subject;
    if (subject !== 'body' && subject !== 'headers' && subject !== 'http-code')
      throw new Error('JMeter assertion subject must be body, headers or http-code');
    const field = subject === 'body' ? 'data' : subject === 'headers' ? 'headers' : 'code';
    const values = Array.isArray(rule.contains) ? rule.contains : [rule.contains];
    if (!values.length) throw new Error('JMeter assert.contains requires at least one value');
    const patterns = values.map((value,index) => {
      if (!(typeof value === 'string' && value.length || typeof value === 'number' && Number.isFinite(value)))
        throw new Error('JMeter assert.contains requires nonempty strings or finite numbers');
      return prop(String(index),value).replace(/\r/g,'&#13;');
    }).join('');
    // Keep MATCHES and EQUALS distinct from searching for a substring.
    const regex = flag(rule.regexp,true,'assert.regexp');
    const base = flag(rule.whole,false,'assert.whole') ? (regex ? 1 : 8) : (regex ? 2 : 16);
    const type = base | (flag(rule.not,false,'assert.not') ? 4 : 0);
    return {subject,field,patterns,type,assume:flag(rule['assume-success'],false,'assert.assume-success')};
  });
  // JMeter resets the sample verdict on assume-success. Reset once, before
  // any check, so a later successful assertion cannot erase an earlier failure.
  const assume = checks.some(check => check.assume);
  return checks.map(({subject,field,patterns,type},i) =>
    element('ResponseAssertion','AssertionGui','Check ' + subject,
      // JMeter's native property name is spelled "Asserion".
      '<collectionProp name="Asserion.test_strings">' + patterns + '</collectionProp>'
      + prop('Assertion.test_field','Assertion.response_' + field)
      + bool('Assertion.assume_success',assume && i === 0)
      + (platformResults() ? '' : prop('Assertion.custom_message','MiniPerf ' + subject + ' assertion failed'))
      + '<intProp name="Assertion.test_type">' + type + '</intProp>')).join('');
}

function extractors(raw: unknown, kind: 'regexp' | 'jsonpath' | 'boundary'): string {
  const subjects: Record<string,string> = {...boundarySubjects, body:'body', headers:'true', 'http-code':'code'};
  return Object.entries(mapping(raw, `extract-${kind}`)).map(([name,value]) => {
    const cfg: Obj = typeof value === 'string' ? {[kind]:value} : mapping(value, `extract-${kind}.${name}`);
    const fields = kind === 'boundary' ? ['left','right','subject','default-empty']
      : kind === 'regexp' ? ['regexp','subject','template'] : ['jsonpath','concat'];
    only(cfg, [...fields,'match-no','default','scope','from-variable'], `extract-${kind}`);
    const fallback = cfg.default ?? 'NOT_FOUND';
    if (typeof fallback !== 'string') throw new Error('Extractor default must be a string');
    const scope = cfg.scope;
    if (scope !== undefined && !['parent','children','all','variable'].includes(String(scope))) throw new Error('Invalid extractor scope');
    if (cfg['from-variable'] !== undefined && scope !== 'variable') throw new Error('from-variable requires variable scope');
    const scopeProps = (scope === undefined ? '' : prop('Sample.scope',String(scope)))
      + (scope === 'variable' ? prop('Scope.variable',text(cfg['from-variable'],'from-variable')) : '');
    if (kind === 'boundary') {
      const subject = text(cfg.subject ?? 'body','boundary subject');
      if (!Object.hasOwn(boundarySubjects,subject)) throw new Error('Unsupported boundary extractor subject');
      const props = prop('BoundaryExtractor.useHeaders',boundarySubjects[subject])
        + prop('BoundaryExtractor.refname',name)
        + prop('BoundaryExtractor.lboundary',text(cfg.left,'left'))
        + prop('BoundaryExtractor.rboundary',text(cfg.right,'right'))
        + prop('BoundaryExtractor.default',fallback)
        + (flag(cfg['default-empty'],false,'default-empty') ? bool('BoundaryExtractor.default_empty_value',true) : '')
        + prop('BoundaryExtractor.match_number',matchNumber(cfg['match-no'],1)) + scopeProps;
      return element('BoundaryExtractor','BoundaryExtractorGui',`Get ${name}`,props);
    }
    const expression = text(cfg[kind], kind);
    if (kind === 'jsonpath') {
      const props = prop('JSONPostProcessor.referenceNames',name) + prop('JSONPostProcessor.jsonPathExprs',expression)
        + prop('JSONPostProcessor.match_numbers',matchNumber(cfg['match-no'],0))
        + (fallback ? prop('JSONPostProcessor.defaultValues',fallback) : '') + scopeProps
        + (flag(cfg.concat,false,'concat') ? bool('JSONPostProcessor.compute_concat',true) : '');
      return element('JSONPostProcessor','JSONPostProcessorGui',`Get ${name}`,props);
    }
    const subject = String(cfg.subject ?? 'body').toLowerCase();
    if (!Object.hasOwn(subjects,subject)) throw new Error(`Unsupported regexp extractor subject: ${subject}`);
    const template = cfg.template ?? 1;
    if (!(typeof template === 'string' || typeof template === 'number' && Number.isSafeInteger(template) && template >= 0)) throw new Error('Invalid regexp extractor template');
    const props = prop('RegexExtractor.useHeaders',subjects[subject]!) + prop('RegexExtractor.refname',name)
      + prop('RegexExtractor.regex',expression) + prop('RegexExtractor.template',typeof template === 'number' ? `$${template}$` : template)
      + prop('RegexExtractor.default',fallback) + prop('RegexExtractor.match_number',matchNumber(cfg['match-no'],1)) + scopeProps;
    return element('RegexExtractor','RegexExtractorGui',`Get ${name}`,props);
  }).join('');
}

function checks(raw:unknown, name:string, keys:string[]):Obj[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error(`JMeter ${name} must be a list`);
  return raw.map(item => {const check=mapping(item,`JMeter ${name}`);only(check,keys,`JMeter ${name}`);return check;});
}

function jsonPathAssertions(raw:unknown):string {
  return checks(raw,'assert-jsonpath',['jsonpath','expected-value','validate','expect-null','invert','regexp']).map(check => {
    const value=check['expected-value'];
    if (!(value === undefined || ['string','number','boolean'].includes(typeof value))) throw new Error('JMeter assert-jsonpath expected-value must be a scalar');
    return element('JSONPathAssertion','JSONPathAssertionGui','JSON Assertion',
      prop('JSON_PATH',text(check.jsonpath,'assert-jsonpath.jsonpath')) + prop('EXPECTED_VALUE',value === undefined ? '' : String(value))
      + bool('JSONVALIDATION',flag(check.validate,false,'validate')) + bool('EXPECT_NULL',flag(check['expect-null'],false,'expect-null'))
      + bool('INVERT',flag(check.invert,false,'invert')) + bool('ISREGEX',flag(check.regexp,true,'regexp')));
  }).join('');
}

function xpathAssertions(raw:unknown):string {
  return checks(raw,'assert-xpath',['xpath','validate-xml','ignore-whitespace','use-tolerant-parser','invert','use-namespaces']).map(check =>
    element('XPathAssertion','XPathAssertionGui','XPath Assertion',
      prop('XPath.xpath',text(check.xpath,'assert-xpath.xpath')) + bool('XPath.validate',flag(check['validate-xml'],false,'validate-xml'))
      + bool('XPath.whitespace',flag(check['ignore-whitespace'],false,'ignore-whitespace'))
      + bool('XPath.tolerant',flag(check['use-tolerant-parser'],false,'use-tolerant-parser'))
      + bool('XPath.namespace',flag(check['use-namespaces'],false,'use-namespaces'))
      + bool('XPath.negate',flag(check.invert,false,'invert')))).join('');
}

function variableArguments(value: unknown): string {
  const values = mapping(value,'JMeter variables');
  // Authored order, because JMeter evaluates each variable with only those above it.
  const args = Object.keys(values).map(key => {
    const item = values[key];
    if (!['string','number','boolean'].includes(typeof item)) throw new Error(`Invalid JMeter variable ${key}: expected a scalar`);
    const value = typeof item === 'boolean' ? (item ? 'True' : 'False') : String(item);
    return `<elementProp name="${escapeJmx(key)}" elementType="Argument">${prop('Argument.name',key)}${prop('Argument.value',value)}${prop('Argument.metadata','=')}</elementProp>`;
  }).join('');
  return `<collectionProp name="Arguments.arguments">${args}</collectionProp>`;
}

function actionProperties(action:number, target:number, duration:number):string {
  return '<intProp name="ActionProcessor.action">' + action + '</intProp>'
    + '<intProp name="ActionProcessor.target">' + target + '</intProp>' + prop('ActionProcessor.duration',duration);
}

// `jsr223`: one mapping or a list, on a scenario, a request or a thread action.
function scripts(raw: unknown, options: JmeterTreeOptions): string {
  if (raw === undefined) return '';
  const list = Array.isArray(raw) ? raw : [raw];
  if (!list.length) throw new Error('The jsr223 list of a JMeter scenario, request or thread action must not be empty');
  return list.map(item => {
    const config = mapping(item,'jsr223');
    only(config,['language','script-file','script-text','parameters','execute','compile-cache'],'jsr223');
    const execute = config.execute ?? 'before';
    if (execute !== 'before' && execute !== 'after') throw new Error('jsr223 execute must be before or after');
    const file = config['script-file'] === undefined ? '' : localFile(config['script-file'],'jsr223 script-file',options);
    const script = config['script-text'] === undefined ? '' : text(config['script-text'],'jsr223 script-text');
    if (!file && !script) throw new Error("jsr223 requires 'script-file' or 'script-text'");
    const type = execute === 'before' ? 'JSR223PreProcessor' : 'JSR223PostProcessor';
    return element(type,'TestBeanGUI',type,
      prop('scriptLanguage',config.language === undefined ? 'groovy' : text(config.language,'jsr223 language'))
      + prop('filename',file) + prop('parameters',String(config.parameters ?? '')) + prop('script',script)
      + prop('cacheKey',String(flag(config['compile-cache'],true,'jsr223 compile-cache'))));
  }).join('');
}

function threadAction(request: Obj, options: JmeterTreeOptions): string {
  only(request,['action','target','pause-duration','pauseDuration','label','jsr223'],'thread action');
  // TestAction serializes STOP, PAUSE, STOP_NOW and RESTART_NEXT_LOOP as 0 through 3.
  const action = ['stop','pause','stop-now','continue'].indexOf(text(request.action,'action'));
  if (action < 0) throw new Error('Unsupported JMeter thread action');
  const target = request.target === undefined ? 'current-thread' : request.target;
  if (target !== 'current-thread' && target !== 'all-threads') throw new Error('Invalid JMeter action target');
  if (Object.hasOwn(request,'pause-duration') && Object.hasOwn(request,'pauseDuration'))
    throw new YamlKeyConflict('pause-duration','pauseDuration');
  const value = Object.hasOwn(request,'pause-duration') ? request['pause-duration'] : request.pauseDuration;
  const duration = Math.floor(durationMs(value));
  if (value === '' || !Number.isSafeInteger(duration)) throw new Error('Invalid JMeter pause-duration');
  const label = request.label === undefined ? 'Test Action' : text(request.label,'action label');
  return element('TestAction','TestActionGui',label,actionProperties(action,target==='current-thread' ? 0 : 2,duration),scripts(request.jsr223,options));
}

function setVariables(value: unknown): string {
  // Read every right-hand side before updating this virtual user's variables. A zero-duration
  // flow action contributes no result sample and preserves the previous HTTP verdict.
  const args = `<elementProp name="miniperf.variables" elementType="Arguments">${variableArguments(value)}</elementProp>`;
  const update = "sampler.getProperty('miniperf.variables').getObjectValue().getArgumentsAsMap().each { key, value -> vars.put(key, value) }";
  const processor = element('JSR223PreProcessor','TestBeanGUI','Set variables',prop('scriptLanguage','groovy') + prop('script',update));
  return element('TestAction','TestActionGui','Set variables',actionProperties(1,0,0) + args,processor);
}

export function jmeterHandlerNames(value:unknown, inheritDefaults=false):string[] {
  const handlers=mapping(value,'JMeter protocol-handlers');
  for (const [name,handler] of Object.entries(handlers)) {
    if (name==='rte' && handler==='rte') continue;
    if (!Object.hasOwn(jmeterProtocolHandlers,name) || jmeterProtocolHandlers[name] !== String(handler).split('.').at(-1)) {
      throw new Error(`JMeter requires protocol-handlers.${name} to name the supported native handler`);
    }
  }
  return inheritDefaults ? [...new Set([...Object.keys(jmeterProtocolHandlers).filter(name=>name!=='rte'),...Object.keys(handlers)])] : Object.keys(handlers);
}

export interface JmeterTreeOptions {
  requireGrpcDescriptor?: boolean;
  artifactsDir?: string;
  protocolHandlers?: readonly string[];
  mqttMinimumChecks?: MqttCheckResults;
  projectDir?: string;
  fileSearchPaths?: readonly string[];
  csvSource?: (source: unknown) => string;
}

export function jmeterRequestTree(scenario: Obj, catalog: Obj = {}, options: JmeterTreeOptions = {}): string {
  const name = Object.keys(catalog).find(key => catalog[key] === scenario);
  const initial = scenario.variables === undefined ? '' : element('Arguments','ArgumentsPanel','Variables',variableArguments(scenario.variables));
  // Session managers belong to the thread group. Included scenarios cannot replace them.
  const {'store-cache':cache, 'store-cookie':cookies, 'use-dns-cache-mgr':dns, 'http-defaults':profile, ...root} = scenario;
  if (profile !== undefined && profile !== 'standard') throw new Error('JMeter http-defaults must be standard');
  const standard=profile==='standard';
  if (scenario.protocol !== undefined && scenario.protocol !== 'http' && [cache,cookies,dns,profile].some(v=>v !== undefined))
    throw new Error('Session managers require an HTTP scenario');
  let managers = '';
  if (flag(cache,standard,'store-cache')) managers += element('CacheManager','CacheManagerGui','Cache',
    bool('clearEachIteration',true) + bool('useExpires',true));
  if (flag(cookies,standard,'store-cookie')) managers += element('CookieManager','CookiePanel','Cookies',
    bool('CookieManager.clearEachIteration',false) + prop('CookieManager.implementation','org.apache.jmeter.protocol.http.control.HC4CookieHandler'));
  if (flag(dns,standard,'use-dns-cache-mgr')) managers += element('DNSCacheManager','DNSCachePanel','DNS',
    '<collectionProp name="DNSCacheManager.servers"/>' + bool('DNSCacheManager.clearEachIteration',false) + bool('DNSCacheManager.isCustomResolver',false));
  // Existing projects opt in to embedded requests and persistent HTTP state.
  const defaults = standard ? {timeout:'30s','retrieve-resources':true,...root} : root;
  return initial + managers + scenarioTree(defaults, catalog, name ? [name] : [], scenario.headers, undefined, options, standard);
}

export async function prepareJmeterRequestTree(scenario: Obj, catalog: Obj, inputs: JmeterCsvInputs & Pick<JmeterTreeOptions,"protocolHandlers"|"mqttMinimumChecks"|"requireGrpcDescriptor"> & {protocolArtifactsDir?: string}) {
  const sources: unknown[] = [];
  // Only visited scenarios contribute inputs. Authored fields are XML escaped,
  // so they cannot introduce one of these temporary processing instructions.
  const xml = jmeterRequestTree(scenario,catalog,{...inputs,artifactsDir:inputs.protocolArtifactsDir ?? inputs.artifactsDir,csvSource:source=>`<?miniperf-csv ${sources.push(source)-1}?>`});
  const dataSets: string[] = [];
  for (const raw of sources) {
    const csv = await prepareJmeterCsv(raw,inputs);
    const file = prop('filename',csv.path) + prop('delimiter',csv.delimiter) + prop('variableNames',csv.variables);
    if (csv.random) {
      dataSets.push(element('com.blazemeter.jmeter.RandomCSVDataSetConfig','com.blazemeter.jmeter.RandomCSVDataSetConfigGui',
        'Random CSV Data Set Config',file + prop('fileEncoding','UTF-8') + bool('randomOrder',true)
        + bool('ignoreFirstLine',!csv.variables) + bool('rewindOnTheEndOfList',csv.loop) + bool('independentListPerThread',false)));
    } else {
      dataSets.push(element('CSVDataSet','TestBeanGUI','CSV '+csv.label,
        file + bool('quotedData',csv.quoted) + bool('recycle',csv.loop) + bool('stopThread',!csv.loop)));
    }
  }
  return sources.length ? xml.replace(/<\?miniperf-csv (\d+)\?>/g,(_,i:string)=>dataSets[Number(i)]!) : xml;
}

// Keep file bytes out of XML. JMeter streams a single unnamed file verbatim,
// while named files become multipart form parts.
function localFile(file:unknown, field:string, options:JmeterTreeOptions):string {
  if (typeof file !== 'string' || !file || /[\x00-\x1f]|\$\{/.test(file))
    throw new Error(`JMeter ${field} requires a literal local path`);
  for (const dir of [options.projectDir ?? process.cwd(),...options.fileSearchPaths ?? []]) {
    const path = resolve(dir,file);
    const stat = statSync(path,{throwIfNoEntry:false});
    if (!stat) continue;
    if (!stat.isFile() || /[\x00-\x1f]|\$\{/.test(path)) break;
    return path;
  }
  throw new Error(`JMeter ${field} requires an existing regular file`);
}

const mimeTypes = new Map(Object.entries({
  '.txt':'text/plain','.csv':'text/csv','.json':'application/json','.pdf':'application/pdf',
  '.png':'image/png','.gif':'image/gif','.jpg':'image/jpeg','.jpeg':'image/jpeg',
  '.zip':'application/zip','.xml':'application/xml','.html':'text/html','.svg':'image/svg+xml',
}));

function fileArguments(method:string, body:unknown, file:unknown, uploads:unknown, options:JmeterTreeOptions):string {
  const part=(path:string,param:string,mime:string)=>'<elementProp name="" elementType="HTTPFileArg">'
    + prop('File.path',path) + prop('File.paramname',param) + prop('File.mimetype',mime) + '</elementProp>';
  let items:string;
  if (uploads!==undefined && !Array.isArray(uploads)) throw new Error('JMeter upload-files must be a list');
  if (uploads?.length) {
    if (method!=='POST' && method!=='PUT') throw new Error('JMeter upload-files requires POST or PUT');
    if (body!=null && !(method==='POST' && isObject(body)))
      throw new Error('JMeter upload-files can only be combined with POST form fields');
    // PUT is a raw entity. Only its first file is selected or opened.
    items=(method==='PUT' ? uploads.slice(0,1) : uploads).map(item=>{
      if (!isObject(item)) throw new Error('JMeter upload-files requires file mappings');
      only(item,['param','path','mime-type'],'upload-files');
      const path=localFile(item.path,'upload-files',options);
      const param=method==='POST' ? text(item.param,'upload-files param') : '';
      if (/[\x00-\x1f\x7f"\\]|\$\{/.test(param)) throw new Error('Invalid upload-files param');
      const mime=item['mime-type']===undefined ? mimeTypes.get(extname(path).toLowerCase()) ?? 'application/octet-stream' : item['mime-type'];
      if (typeof mime!=='string' || !/^[\w!#$&^.+-]+\/[\w!#$&^.+-]+$/.test(mime))
        throw new Error('Invalid upload-files mime-type');
      return part(path,param,mime);
    }).join('');
  } else {
    if (body!=null || file===undefined || method==='GET') return '';
    if (!['POST','PUT','PATCH','DELETE'].includes(method)) throw new Error('JMeter body-file requires an HTTP entity method');
    items=part(localFile(file,'body-file',options),'','');
  }
  return '<elementProp name="HTTPsampler.Files" elementType="HTTPFileArgs"><collectionProp name="HTTPFileArgs.files">'
    + items + '</collectionProp></elementProp>';
}

const defaultKeys=['timeout','content-encoding','retrieve-resources','retrieve-resources-regex','concurrent-pool-size'];
function embeddedResources(scenario:Obj):string {
  const retrieve=flag(scenario['retrieve-resources'],false,'retrieve-resources');
  const pool=scenario['concurrent-pool-size']===undefined ? 4 : scenario['concurrent-pool-size'];
  if (typeof pool!=='number' || !Number.isSafeInteger(pool) || pool<1 || pool>2147483647)
    throw new Error('JMeter concurrent-pool-size must be a positive integer');
  const filter=scenario['retrieve-resources-regex'];
  if (filter!==undefined && typeof filter!=='string') throw new Error('JMeter retrieve-resources-regex must be a string');
  if (!retrieve) return scenario['retrieve-resources']===false ? bool('HTTPSampler.image_parser',false) : '';
  return bool('HTTPSampler.image_parser',true) + bool('HTTPSampler.concurrentDwn',true)
    + prop('HTTPSampler.concurrentPool',pool) + (filter ? prop('HTTPSampler.embedded_url_re',filter) : '');
}

function formArguments(body:Obj):string {
  return Object.entries(body).map(([name,value])=>{
    if (!name || !(typeof value==='string' || typeof value==='boolean' || typeof value==='number' && Number.isFinite(value)))
      throw new Error('JMeter form bodies require named scalar fields');
    return '<elementProp name="'+escapeJmx(name)+'" elementType="HTTPArgument">'
      + prop('Argument.name',name) + prop('Argument.value',String(value)) + bool('HTTPArgument.always_encode',true)
      + bool('HTTPArgument.use_equals',true) + prop('Argument.metadata','=') + '</elementProp>';
  }).join('').replace(/\r/g,'&#13;');
}

function scenarioTree(scenario: Obj, catalog: Obj, ancestry: readonly string[], rootHeaders: unknown, inheritedAddress: unknown, options: JmeterTreeOptions, inheritDefaults:boolean): string {
  const grpc=scenario.protocol === 'grpc';
  only(scenario,[...(grpc ? grpcDefaults : []),...(scenario.protocol === 'rte' ? ['rte-protocol','rte-server','rte-config'] : []),...(Object.hasOwn(jmeterProtocolHandlers,String(scenario.protocol)) ? ['protocol'] : []),...(scenario.protocol === undefined || scenario.protocol === 'http' ? ['keepalive',...defaultKeys] : []),'requests','default-address','headers','variables','force-parent-sample','think-time','follow-redirects','data-sources','jsr223'],'generated scenario');
  if (!Array.isArray(scenario.requests) || !scenario.requests.length) throw new Error('Generated scenario requires requests');
  // The selected scenario initializes variables and global headers for this thread group.
  // Includes have their own sampler defaults and share the thread's current variables.
  const resources=embeddedResources(scenario);
  const address = scenario['default-address'] ?? inheritedAddress;
  const parseRequest = parseHttpRequest({'default-address':address, headers:rootHeaders});
  const parentSamples = flag(scenario['force-parent-sample'],false,'force-parent-sample');
  const followRedirects = flag(scenario['follow-redirects'],true,'follow-redirects');

  function sampler(input: Obj, index: number): string {
    const protocol=String(scenario.protocol ?? 'http');
    if (protocol==='rte' && !options.protocolHandlers?.includes(protocol)) throw new Error('RTE requires protocol-handlers.rte registration');
    if (options.protocolHandlers && !options.protocolHandlers.includes(protocol)) throw new Error(`An inline JMeter alias requires protocol-handlers.${protocol}`);

    const {['extract-boundary']:boundary, ['extract-regexp']:regex, ['extract-jsonpath']:json, ['extract-css-jquery']:css, ['extract-xpath']:xpath,
      ['follow-redirects']:redirects, ['think-time']:think, ['assert-jsonpath']:jsonChecks, ['assert-xpath']:xpathChecks, jsr223, ...leaf} = workloadJmeterRequest(input);
    const delay = Math.floor(durationMs(think ?? scenario['think-time']));
    const children = (delay ? element('ConstantTimer','ConstantTimerGui','Think-Time',prop('ConstantTimer.delay',delay)) : '')
      + extractors(boundary,'boundary') + extractors(regex,'regexp') + extractors(json,'jsonpath')
      + markupExtractors('extract-css-jquery',css) + markupExtractors('extract-xpath',xpath)
      + jsonPathAssertions(jsonChecks) + xpathAssertions(xpathChecks) + scripts(jsr223,options);
    if (protocol==='mqtt') {
      if (redirects!==undefined) throw new Error('follow-redirects is unsupported for MQTT');
      return mqttSampler(leaf,children,options.mqttMinimumChecks);
    }
    if (protocol === 'rte') return rteSampler(leaf,children);
    if (grpc) {
      if (redirects !== undefined) throw new Error('follow-redirects is unsupported for gRPC');
      return grpcSampler(leaf,scenario,options,children);
    }
    const {keepalive, timeout, assert, protocol:handler, 'body-file':bodyFile,'upload-files':uploads,'content-encoding':charset,body, ...http}=leaf;
    if (handler !== undefined && handler !== 'http' && handler !== 'https')
      throw new Error('JMeter HTTP request protocol must be http or https');
    let form = isObject(body) ? body : undefined;
    const raw = text(http.url,'Request URL');
    // URL resolves relative paths and escapes braces. Keep JMeter expressions intact until sampler execution.
    let marker = 'miniperfvariable';
    while ((raw + String(address ?? '')).toLowerCase().includes(marker)) marker += 'x';
    const variables: string[] = [];
    const masked = raw.replace(/\$\{[^{}]+\}/g, value => `${marker}${variables.push(value)-1}z`);
    // A URL that starts with a variable has no address to parse. JMeter reads a complete URL from the sampler path.
    const whole = address === undefined && raw.startsWith('${');
    const parse = whole ? parseHttpRequest({'default-address':'http://miniperf.invalid', headers:rootHeaders}) : parseRequest;
    const request = parse({...http, body:form ? undefined : body, url:masked, label:http.label === undefined ? raw : http.label}, index);
    const url = new URL(request.url);
    const restore = (value:string) => value.replace(new RegExp(marker+'(\\d+)z','g'), (_,i:string) => variables[Number(i)]!);
    if (handler === 'https' && url.protocol !== 'https:') throw new Error('JMeter https protocol requires an HTTPS URL');
    const upload=fileArguments(request.method,body,bodyFile,uploads,options);
    if (form && !upload && !['GET','HEAD'].includes(request.method)) {
      const type = Object.entries(request.headers).find(([key]) => key.toLowerCase() === 'content-type')?.[1];
      const media = type?.split(';')[0]!.trim().toLowerCase();
      if (media === 'application/json' || media?.endsWith('+json')) {
        request.body = JSON.stringify(form);
        form = undefined;
      }
    }
    const inherited=charset===undefined ? scenario['content-encoding'] : charset;
    const encoding=inherited===undefined && isObject(body) ? 'UTF-8' : inherited;
    if (encoding!==undefined && (typeof encoding!=='string' || !/^[a-zA-Z0-9][a-zA-Z0-9+._:-]*$/.test(encoding)))
      throw new Error('JMeter content-encoding must be a charset name');
    const arg = form ? formArguments(form) : request.body === undefined ? '' : `<elementProp name="" elementType="HTTPArgument">${bool('HTTPArgument.always_encode',false)}${prop('Argument.value',request.body)}${prop('Argument.metadata','=')}</elementProp>`;
    const timeoutMs=timeout===undefined && scenario.timeout===undefined ? undefined : Math.floor(durationMs(timeout ?? scenario.timeout));
    const props = `<elementProp name="HTTPsampler.Arguments" elementType="Arguments"><collectionProp name="Arguments.arguments">${arg}</collectionProp></elementProp>`
      + upload + (encoding ? prop('HTTPSampler.contentEncoding',encoding) : '')
      + (request.body === undefined ? '' : bool('HTTPSampler.postBodyRaw',true))
      + prop('HTTPSampler.domain',whole ? '' : restore(url.hostname)) + prop('HTTPSampler.port',url.port) + prop('HTTPSampler.protocol',whole ? '' : url.protocol.slice(0,-1))
      + prop('HTTPSampler.path',whole ? raw : restore(url.pathname + url.search)) + prop('HTTPSampler.method',request.method)
      + bool('HTTPSampler.follow_redirects',flag(redirects,followRedirects,'follow-redirects'))
      + bool('HTTPSampler.use_keepalive',flag(keepalive ?? scenario.keepalive,true,'keepalive'))
      + resources
      + (timeoutMs===undefined ? '' : prop('HTTPSampler.connect_timeout',timeoutMs)+prop('HTTPSampler.response_timeout',timeoutMs));
    const headers = Object.entries(request.headers).map(([name,value]) =>
      `<elementProp name="" elementType="Header">${prop('Header.name',name)}${prop('Header.value',value)}</elementProp>`).join('');
    const headerManager = headers ? element('HeaderManager','HeaderPanel','Headers',`<collectionProp name="HeaderManager.headers">${headers}</collectionProp>`) : '';
    return element('HTTPSamplerProxy','HttpTestSampleGui',request.label,props,headerManager + children + responseAssertions(assert));
  }

  function compile(list: unknown, name: string): string {
    if (!Array.isArray(list)) throw new Error(`${name} must be a list of requests`);
    return list.map((item, index) => {
      const request: Obj = typeof item === 'string' ? {url:item} : mapping(item,`${name}[${index}]`);
      if ('transaction' in request) {
        const group=workloadTransaction(request);
        only(group,['transaction','do','include-timers','force-parent-sample'],'transaction');
        const properties = bool('TransactionController.parent',flag(group['force-parent-sample'],parentSamples,'force-parent-sample'))
          + bool('TransactionController.includeTimers',flag(group['include-timers'],false,'include-timers'));
        return element('TransactionController','TransactionControllerGui',text(group.transaction,'transaction'),properties,compile(group.do,'transaction.do'));
      }
      if ('if' in request) {
        only(request,['if','then','else'],'if');
        const condition = typeof request.if === 'boolean' ? String(request.if) : text(request.if,'if');
        const branch = (expression:string, children:string) => element('IfController','IfControllerPanel','If Controller',prop('IfController.condition',expression),children);
        const otherwise = request.else === undefined ? '' : compile(request.else,'if.else');
        return branch(condition,compile(request.then,'if.then')) + (otherwise ? branch(`!(${condition})`,otherwise) : '');
      }
      if ('once' in request) {
        only(request,['once'],'once');
        return element('OnceOnlyController','OnceOnlyControllerGui','Once Only Controller','',compile(request.once,'once'));
      }
      if ('action' in request) return threadAction(request,options);
      if ('include-scenario' in request) {
        only(request,['include-scenario'],'include-scenario');
        const target = text(request['include-scenario'],'include-scenario');
        if (ancestry.includes(target)) throw new Error('Recursive JMeter include-scenario: ' + [...ancestry,target].join(' -> '));
        if (!Object.hasOwn(catalog,target)) throw new Error(`Unknown JMeter include-scenario: ${target}`);
        const child = {...mapping(catalog[target],`scenarios.${target}`)};
        if (inheritDefaults && (child.protocol===undefined || child.protocol==='http')) {
          for (const key of defaultKeys) if (scenario[key]!==undefined && !Object.hasOwn(child,key)) child[key]=scenario[key];
        }
        return element('GenericController','LogicControllerGui',target,'',scenarioTree(child,catalog,[...ancestry,target],rootHeaders,address,options,inheritDefaults));
      }
      if ('set-variables' in request) {
        only(request,['set-variables'],'set-variables');
        if (request['set-variables'] == null) throw new Error('set-variables requires a variable mapping');
        return setVariables(request['set-variables']);
      }
      if ('while' in request) {
        only(request,['while','do'],'while');
        if (typeof request.while !== 'string' && typeof request.while !== 'boolean') throw new Error('while requires a JMeter condition');
        return element('WhileController','WhileControllerGui','While Controller',
          prop('WhileController.condition',typeof request.while === 'boolean' ? (request.while ? 'True' : 'False') : request.while),compile(request.do,'while.do'));
      }
      if ('foreach' in request) {
        only(request,['foreach','do'],'foreach');
        const match = /^(.+) in (.+)$/.exec(text(request.foreach,'foreach'));
        if (!match) throw new Error('foreach requires "<element> in <collection>"');
        return element('ForeachController','ForeachControlPanel','ForEach Controller',
          prop('ForeachController.inputVal',match[2]!) + prop('ForeachController.returnVal',match[1]!) + bool('ForeachController.useSeparator',true),
          compile(request.do,'foreach.do'));
      }
      if ('loop' in request) {
        only(request,['loop','do'],'loop');
        const loops = request.loop === 'forever' ? -1 : request.loop;
        if (!(typeof loops === 'number' && Number.isSafeInteger(loops) && loops >= -1 || typeof loops === 'string' && /^(?:\d+|\$\{[\w.-]+\})$/.test(loops))) throw new Error('Invalid JMeter loop count');
        return element('LoopController','LoopControlPanel','Loop Controller',
          bool('LoopController.continue_forever',true) + prop('LoopController.loops',loops),compile(request.do,'loop.do'));
      }
      return sampler(request,index);
    }).join('');
  }
  const sources = scenario['data-sources'] ?? [];
  if (!Array.isArray(sources)) throw new Error('JMeter data-sources must be a list');
  if (sources.length && !options.csvSource) throw new Error('JMeter CSV data sources require preparation');
  const server = scenario.protocol === 'rte' ? rteServer(scenario) : '';
  return sources.map(source => options.csvSource!(source)).join('') + server + scripts(scenario.jsr223,options) + compile(scenario.requests,'requests');
}
