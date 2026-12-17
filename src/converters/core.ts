import { boundarySubjects, matchNumber } from '../executors/load/jmeter-extractor-fields.js';
import {longOption} from '../cli-options.js';
import { accessSync, chmodSync, chownSync, constants, lstatSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { stringify as stringifyYaml } from 'yaml';
import { text, xml, type Obj } from './xml.js';
import { convertSoap } from './soap.js';
import { convertSwagger } from './swagger.js';

export { convertSoap, convertSwagger };
type Kind = 'jmx2yaml'|'soapui2yaml'|'swagger2yaml';
type Node = Record<string, any>;
function orderedName(node:Node):string {return Object.keys(node).find(k=>k!==':@')??'';}
function orderedChildren(node:Node):Node[] {
  const name = orderedName(node), value = node[name];
  if (!Array.isArray(value)) return [];
  // Ignore indentation between components without trimming patterns or delimiters.
  return name === 'stringProp' ? value : value.filter(child => !Object.hasOwn(child,'#text') || text(child['#text']).trim());
}
function orderedAttr(node:Node,name:string):string {return String(node[':@']?.[`@_${name}`]??'');}
function properties(nodes:Node[]):Record<string,string> {
  const result:Record<string,string>={};
  for(const node of nodes) {const name=orderedAttr(node,'name');if(name && ['stringProp','boolProp','intProp','longProp'].includes(orderedName(node))) result[name]=orderedChildren(node).map(x=>text(x['#text'])).join(''); Object.assign(result,properties(orderedChildren(node)));} return result;
}
function convertExtractor(request:Obj,type:string,ep:Record<string,string>,warnings:string[]) {
  const scope:Obj = {};
  if (ep['Sample.scope'] && ep['Sample.scope'] !== 'main') {
    scope.scope = ep['Sample.scope'];
    if (!['all','children','parent','variable'].includes(scope.scope)) throw new Error('Unsupported JMX extractor scope');
    if (scope.scope === 'variable') {
      if (ep['Scope.variable']) scope['from-variable'] = ep['Scope.variable'];
      else {
        warnings.push('Omitted incomplete JMX extractor scope variable');
        delete scope.scope;
      }
    }
  }
  function add(kind:string,name:string,fields:Obj) {
    const target = request['extract-' + kind] ??= {};
    if (!name) { warnings.push(`Omitted JMX ${kind} extractor without a variable name`); return; }
    if (name === '__proto__') throw new Error('Invalid JMX extractor name');
    if (Object.hasOwn(target,name)) warnings.push(`Duplicate JMX extractor "${name}": the last one applies`);
    target[name] = {...fields,...scope};
  }
  if (type === 'JSONPostProcessor') {
    const names = (ep['JSONPostProcessor.referenceNames'] ?? '').split(';');
    const queries = (ep['JSONPostProcessor.jsonPathExprs'] ?? '').split(';');
    const defaults = (ep['JSONPostProcessor.defaultValues'] ?? '').split(';');
    // JMeter initializes omitted trailing match numbers to zero.
    const raw = ep['JSONPostProcessor.match_numbers']?.trim();
    const matches = raw ? raw.replace(/;+$/, '').split(';').map(m => m.trim()) : undefined;
    if (names.length !== queries.length || queries.some(q => !q)) throw new Error('JSON extractor requires matching names and paths');
    if (matches && matches.length > names.length) throw new Error('Too many JSON extractor match numbers');
    names.forEach((name,n) => add('jsonpath',name,{
      jsonpath:queries[n],default:defaults[n] ?? '',
      ...(matches ? {'match-no':matchNumber(matches[n],0)} : {}),
      ...(ep['JSONPostProcessor.compute_concat'] === 'true' ? {concat:true} : {}),
    }));
    return;
  }
  if (type === 'com.atlantbh.jmeter.plugins.jsonutils.jsonpathextractor.JSONPathExtractor') {
    if (!ep.JSONPATH) throw new Error('JSON extractor requires name and path');
    add('jsonpath',ep.VAR,{jsonpath:ep.JSONPATH,default:ep.DEFAULT || ''});
    return;
  }
  const name = ep[type + '.refname'];
  const fallback = ep[type + '.default'] ?? '';
  if (type === 'XPathExtractor') {
    if (!name || !ep['XPathExtractor.xpathQuery']) { warnings.push('Omitted incomplete JMX XPath extractor'); return; }
    add('xpath',name,{xpath:ep['XPathExtractor.xpathQuery'],default:fallback,
      'validate-xml':ep['XPathExtractor.validate']==='true','ignore-whitespace':ep['XPathExtractor.whitespace']==='true',
      'use-tolerant-parser':ep['XPathExtractor.tolerant']==='true',
      ...(ep['XPathExtractor.namespace'] === 'true' ? {'use-namespaces':true} : {}),
      ...(ep['XPathExtractor.matchNumber'] !== undefined ? {'match-no':matchNumber(ep['XPathExtractor.matchNumber']||undefined,-1)} : {}),
    });
    return;
  }
  if (type === 'HtmlExtractor') {
    const expression = ep['HtmlExtractor.expr'];
    if (!name || !expression || ep['HtmlExtractor.attribute'] === undefined) { warnings.push('Omitted incomplete JMX CSS extractor'); return; }
    add('css-jquery',name,{expression,attribute:ep['HtmlExtractor.attribute'] ?? '',default:fallback,
      'match-no':matchNumber(ep['HtmlExtractor.match_number']||undefined,0)});
    return;
  }
  const source = ep[type + '.useHeaders'] || 'false';
  const subject = Object.keys(boundarySubjects).find(key => boundarySubjects[key].toLowerCase() === source.toLowerCase());
  if (type === 'RegexExtractor') {
    if (!name || !ep['RegexExtractor.regex']) { warnings.push('Omitted incomplete JMX regex extractor'); return; }
    if (!subject && source !== 'body') throw new Error('Unsupported regex extractor subject');
    const target = subject === 'response-headers' ? 'headers' : subject === 'code' ? 'http-code' : subject;
    add('regexp',name,{regexp:ep['RegexExtractor.regex'],default:fallback,
      'match-no':matchNumber(ep['RegexExtractor.match_number']||undefined,0),template:ep['RegexExtractor.template'] || '$0$',
      ...(target && target !== 'body' ? {subject:target} : {})});
    return;
  }
  if (!subject) throw new Error('Unsupported boundary extractor subject');
  const left = ep['BoundaryExtractor.lboundary'], right = ep['BoundaryExtractor.rboundary'];
  if (!name || !left || !right) { warnings.push('Omitted incomplete JMX boundary extractor'); return; }
  // Older JMX generators used the regex property names inside BoundaryExtractor.
  add('boundary',name,{left,right,subject,
    default:ep['BoundaryExtractor.default'] ?? ep['RegexExtractor.default'] ?? '',
    'match-no':matchNumber((ep['BoundaryExtractor.match_number'] ?? ep['RegexExtractor.match_number'])||undefined,0),
    ...(ep['BoundaryExtractor.default_empty_value']==='true' ? {'default-empty':true} : {}),
  });
}

// Represent only argument layouts that can be emitted again without losing
// pairs or changing the kind of request entity.
function samplerBody(child:Node, raw:boolean, request:Obj):void {
  const args:Node[]=[],files:Node[]=[];
  function collect(nodes:Node[]) {
    for(const node of nodes) {
      const type=orderedName(node)==='elementProp' ? orderedAttr(node,'elementType') : '';
      if(type==='HTTPArgument')args.push(node);
      else if(type==='HTTPFileArg')files.push(node);
      else collect(orderedChildren(node));
    }
  }
  collect(orderedChildren(child));
  if(files.length){
    const file=properties(orderedChildren(files[0]));
    if(files.length!==1 || args.length || raw || request.method!=='POST' ||
        !file['File.path'] || file['File.paramname'] || file['File.mimetype'] || /\$\{/.test(file['File.path']))
      throw new Error('Unsupported JMX file upload: expected a single unnamed POST body file');
    request['body-file']=file['File.path'];
    return;
  }
  if(!args.length)return;
  if(raw){
    if(args.length!==1)throw new Error('Expected one JMX raw body argument');
    // JMeter sends no body for an empty one; keeping it would add a text content type.
    const body=properties(orderedChildren(args[0]))['Argument.value'];
    if(body)request.body=body;
    return;
  }
  const fields=new Map<string,string>();
  const query:string[]=[];
  for(const node of args){
    const p=properties(orderedChildren(node));
    const name=p['Argument.name']??orderedAttr(node,'name');
    if(!name || fields.has(name))throw new Error('Empty or duplicate JMX form argument name');
    const value=p['Argument.value']??'', equals=(p['HTTPArgument.use_equals']??'true')==='true';
    // As in the reference, a GET keeps an argument it cannot express as a field in the URL, as written.
    // Other methods refuse it: a form body cannot keep that encoding.
    if((p['HTTPArgument.always_encode']??'true')!=='true' || !equals) {
      if(request.method!=='GET')throw new Error('Unsupported JMX form argument encoding');
      query.push(name+(equals?'=':'')+value);continue;
    }
    fields.set(name,value);
  }
  if(query.length)request.url+=(String(request.url).includes('?')?'&':'?')+query.join('&');
  if(!fields.size)return;
  request.body=Object.fromEntries(fields);
  const order=Array.from(fields.keys());
  if(Object.keys(request.body).some((key,i)=>key!==order[i]))
    throw new Error('JMX form arguments cannot preserve numeric field ordering');
}

// JMeter never runs a disabled element or anything below it.
function enabledOnly(nodes:Node[]):Node[] {
  const result:Node[]=[];
  for(let i=0;i<nodes.length;i++){const node=nodes[i];
    if(orderedAttr(node,'enabled')==='false'){if(nodes[i+1] && orderedName(nodes[i+1])==='hashTree')i++;continue;}
    result.push(orderedName(node)==='hashTree' ? {...node,hashTree:enabledOnly(orderedChildren(node))} : node);
  }
  return result;
}

const extractorTypes=['RegexExtractor','JSONPostProcessor','XPathExtractor','BoundaryExtractor','HtmlExtractor','com.atlantbh.jmeter.plugins.jsonutils.jsonpathextractor.JSONPathExtractor'];
const jsonPathAssertions=['JSONPathAssertion','com.atlantbh.jmeter.plugins.jsonutils.jsonpathassertion.JSONPathAssertion'];
// These can be dropped without dropping a request; the warning names what to restore.
const noEquivalent=['AuthManager','JSR223PreProcessor','JSR223PostProcessor','BeanShellPreProcessor','BeanShellPostProcessor','BSFPreProcessor','BSFPostProcessor','kg.apc.jmeter.timers.VariableThroughputTimer'];
// JMeter applies each of these to every sampler in its scope, wherever it sits in that scope.
const scopedTypes=new Set(['ConstantTimer','DurationAssertion','ResponseAssertion','XPathAssertion',...jsonPathAssertions,...extractorTypes,...noEquivalent]);
const isScoped=(node:Node)=>scopedTypes.has(orderedName(node));

function applyScoped(request:Obj,node:Node,warnings:string[]):void {
  const type=orderedName(node), p=properties(orderedChildren(node));
  const flag=(key:string,fallback=false)=>p[key]===undefined ? fallback : p[key]==='true';
  if(noEquivalent.includes(type)){warnings.push(`Omitted JMX ${type}: no equivalent was generated`);return;}
  if(extractorTypes.includes(type)){convertExtractor(request,type,p,warnings);return;}
  if(type==='ConstantTimer'){
    const delay=p['ConstantTimer.delay']??'';
    if(!/^\d*$/.test(delay))warnings.push(`Omitted JMX ConstantTimer: unsupported delay ${delay}`);
    else if(Number(delay))request['think-time']=`${parseInt(request['think-time']??'0',10)+Number(delay)}ms`;
    return;
  }
  if(type==='DurationAssertion'){
    const duration=p['DurationAssertion.duration']??'';
    if(!/^\d+$/.test(duration))throw new Error('Invalid duration assertion');
    request.timeout=`${Math.min(Number(duration),parseInt(request.timeout??duration,10))}ms`;return;
  }
  if(jsonPathAssertions.includes(type)){
    if(!p.JSON_PATH){warnings.push('Omitted incomplete JMX JSONPath assertion');return;}
    (request['assert-jsonpath']??=[]).push({jsonpath:p.JSON_PATH,...(p.EXPECTED_VALUE ? {'expected-value':p.EXPECTED_VALUE} : {}),
      validate:flag('JSONVALIDATION'),'expect-null':flag('EXPECT_NULL'),invert:flag('INVERT'),regexp:flag('ISREGEX',true)});
    return;
  }
  if(type==='XPathAssertion'){
    if(!p['XPath.xpath']){warnings.push('Omitted incomplete JMX XPath assertion');return;}
    (request['assert-xpath']??=[]).push({xpath:p['XPath.xpath'],'validate-xml':flag('XPath.validate'),'ignore-whitespace':flag('XPath.whitespace'),
      'use-tolerant-parser':flag('XPath.tolerant'),invert:flag('XPath.negate'),...(flag('XPath.namespace') ? {'use-namespaces':true} : {})});
    return;
  }
  const collection=orderedChildren(node).find(n=>orderedAttr(n,'name')==='Asserion.test_strings');
  const contains=collection?orderedChildren(collection).filter(n=>orderedName(n)==='stringProp').map(n=>orderedChildren(n).map(x=>text(x['#text'])).join('')):[];
  const raw=Number(p['Assertion.test_type']);
  const invert=[5,6,12,20].includes(raw), rule=invert ? raw-4 : raw;
  const subjects:Record<string,string>={
    'Assertion.response_data':'body','Assertion.response_headers':'headers','Assertion.response_code':'http-code',
  };
  const field=p['Assertion.test_field']??'Assertion.response_data';
  if(!contains.length || ![1,2,8,16].includes(rule) || !Object.hasOwn(subjects,field)
    || !['true','false'].includes(p['Assertion.assume_success']??'false')
    || !['main','parent'].includes(p['Assertion.scope']??p['Sample.scope']??'main'))
    throw new Error('Unsupported response assertion');
  (request.assert??=[]).push({contains,subject:subjects[field],not:invert,'assume-success':p['Assertion.assume_success']==='true',
    regexp:rule===1 || rule===2,...(rule===1 || rule===8 ? {whole:true} : {})});
}

export function convertJmx(source:string,warnings:string[]=[]):Obj {
  const parsed:Node[]=xml(source,true,false); const root=parsed.find(n=>orderedName(n)==='jmeterTestPlan');if(!root)throw new Error('Expected JMeter test plan');
  const scenarios:Obj={},execution:Obj[]=[],globalDefaults:Obj={},globalSources:Obj[]=[],globalHeaders:Obj={};let globalCookies=false,globalCache=false,globalDns=false;
  // JMeter reads every User Defined Variables element once, in tree order, for all threads.
  const variables=new Map<string,string>();
  // Order matters: a value may refer to the variables above it, and keeps what they held at that point.
  function define(name:string,value:string) {
    const earlier=variables.get(name);
    if(earlier!==undefined) {
      const settle=(later:string)=>later.split('${'+name+'}').join(earlier);
      let below=false;
      for(const [key,held] of variables) {if(key===name)below=true;else if(below)variables.set(key,settle(held));}
      value=settle(value);
    }
    variables.set(name,value);
  }
  function addArguments(nodes:Node[]) {for(const node of nodes){if(orderedName(node)==='elementProp' && orderedAttr(node,'elementType')==='Argument'){const p=properties(orderedChildren(node));if(p['Argument.name'])define(p['Argument.name'],p['Argument.value']??'');}else addArguments(orderedChildren(node));}}
  function collectVariables(nodes:Node[]) {for(const node of nodes){const kind=orderedName(node);if(kind==='hashTree'||kind==='jmeterTestPlan')collectVariables(orderedChildren(node));else if(kind==='TestPlan'||kind==='Arguments')addArguments(orderedChildren(node));}}
  function dataSource(node:Node):Obj {const dp=properties(orderedChildren(node));if(!dp.filename)throw new Error('CSV data source requires a filename');const item:Obj={path:dp.filename,delimiter:dp.delimiter||',',quoted:dp.quotedData==='true'};if(dp.recycle==='true')item.loop=true;else if(dp.stopThread==='true')item.loop=false;if(dp.variableNames)item['variable-names']=dp.variableNames;return item;}
  function managerHeaders(manager:Node):Obj {const result:Obj={};function scan(nodes:Node[]){for(const node of nodes){if(orderedName(node)==='elementProp' && orderedAttr(node,'elementType')==='Header'){const p=properties(orderedChildren(node));if(p['Header.name']&&p['Header.value'])result[p['Header.name']]=p['Header.value'];}else scan(orderedChildren(node));}}scan(orderedChildren(manager));return result;}
  function httpDefaults(node:Node):Obj {const p=properties(orderedChildren(node)),domain=p['HTTPSampler.domain']||'',path=p['HTTPSampler.path']||'/',protocol=p['HTTPSampler.protocol']||'http',port=p['HTTPSampler.port']||'';const result:Obj={'default-address':domain?`${protocol}://${domain}${port&&port!=='80'?':'+port:''}${path.startsWith('/')?'':'/'}${path}`:path};if(p['HTTPSampler.connect_timeout'])result.timeout=`${p['HTTPSampler.connect_timeout']}ms`;if(p['HTTPSampler.contentEncoding'])result['content-encoding']=p['HTTPSampler.contentEncoding'];if(p['HTTPSampler.image_parser']!==undefined){result['retrieve-resources']=p['HTTPSampler.image_parser']==='true';if(result['retrieve-resources'] && /^\d+$/.test(p['HTTPSampler.concurrentPool']??''))result['concurrent-pool-size']=Number(p['HTTPSampler.concurrentPool']);}return result;}
  const omitted=new Set(['WorkBench','DebugSampler','BSFSampler','ResultCollector','kg.apc.jmeter.config.VariablesFromCSV','BackendListener','BeanShellListener','BSFListener','JSR223Listener','MailerResultCollector','ResultSaver','Summariser','kg.apc.jmeter.dbmon.DbMonCollector','kg.apc.jmeter.jmxmon.JMXMonCollector','kg.apc.jmeter.listener.GraphsGeneratorListener','kg.apc.jmeter.perfmon.PerfMonCollector','kg.apc.jmeter.reporters.AutoStop','kg.apc.jmeter.reporters.ConsoleStatusLogger','kg.apc.jmeter.reporters.FlexibleFileWriter','kg.apc.jmeter.reporters.LoadosophiaUploader','kg.apc.jmeter.vizualizers.CompositeResultCollector','kg.apc.jmeter.vizualizers.CorrectedResultCollector']);
  const flattenedControllers = new Set([
    'CriticalSectionController', 'IncludeController', 'InterleaveControl', 'ModuleController',
    'RandomController', 'RandomOrderController', 'RecordingController', 'RunTime',
    'SwitchController', 'ThroughputController',
  ]);
  const omittedThreadGroups = new Set([
    'kg.apc.jmeter.threads.SteppingThreadGroup', 'kg.apc.jmeter.threads.UltimateThreadGroup',
  ]);
  function visit(nodes:Node[],inherited:Node[]=[]) {
    const outer=[...inherited,...nodes.filter(isScoped)];
    for(let i=0;i<nodes.length;i++) {const node=nodes[i],kind=orderedName(node);
    if(isScoped(node)||kind==='Arguments') {if(nodes[i+1] && orderedName(nodes[i+1])==='hashTree')i++;continue;}
    const concurrencyGroup=kind.endsWith('.ConcurrencyThreadGroup');
    if(kind==='ThreadGroup'||concurrencyGroup) {
      const name=orderedAttr(node,'testname')||'Thread Group'; const p=properties(orderedChildren(node));const subtree=nodes[i+1];if(!subtree || orderedName(subtree)!=='hashTree')throw new Error('Thread group missing hashTree');
      const requests:Obj[]=[], scenarioHeaders:Obj={...globalHeaders}, dataSources:Obj[]=[...globalSources],scenarioDefaults:Obj={...globalDefaults};let cookies=globalCookies,cache=globalCache,dns=globalDns;
      let localAddress:string|undefined;

      function requestsIn(elements:Node[],depth:number,inherited:Node[]) {
        const scope=[...inherited,...elements.filter(isScoped)];
        for(let j=0;j<elements.length;j++) {const child=elements[j], type=orderedName(child);
        if(isScoped(child)||type==='Arguments') {if(elements[j+1] && orderedName(elements[j+1])==='hashTree')j++;continue;}
        if(type==='HTTPSamplerProxy') {const c=properties(orderedChildren(child));
        const neutral:Record<string,string[]>={'HTTPSampler.contentEncoding':['','UTF-8','utf-8'],'HTTPSampler.DO_MULTIPART_POST':['','false'],'HTTPSampler.embedded_url_re':[''],'HTTPSampler.connect_timeout':['','0',c['HTTPSampler.connect_timeout']??''],'HTTPSampler.response_timeout':['','0'],'HTTPSampler.monitor':['','false'],'HTTPArgument.use_equals':['','true']};
        const multipart=['HTTPSampler.DO_MULTIPART_POST','HTTPSampler.BROWSER_COMPATIBLE_MULTIPART'].filter(k=>c[k]==='true');
        if(multipart.length){warnings.push(`Omitted JMX multipart encoding on "${orderedAttr(child,'testname')}": no equivalent was generated`);for(const k of multipart)delete c[k];}
        delete c['HTTPSampler.BROWSER_COMPATIBLE_MULTIPART'];
        const forbidden=Object.keys(c).filter(k=>!(k in neutral && neutral[k].includes(c[k]))&&!['HTTPSampler.protocol','HTTPSampler.domain','HTTPSampler.port','HTTPSampler.path','HTTPSampler.method','HTTPSampler.follow_redirects','HTTPSampler.auto_redirects','HTTPSampler.use_keepalive','HTTPSampler.postBodyRaw','Argument.value','Argument.name','Argument.metadata','HTTPArgument.always_encode','File.path','File.paramname','File.mimetype'].includes(k));if(forbidden.length)throw new Error(`Unsupported sampler properties: ${forbidden.join(', ')}`);
        const domain=c['HTTPSampler.domain']??'',protocol=c['HTTPSampler.protocol']??'',port=c['HTTPSampler.port']??'',path=c['HTTPSampler.path']??'';const url=domain?`${protocol||'http'}://${domain}${port?':'+port:''}${path.startsWith('/')?'':'/'}${path}`:(path||'/');
        if(!domain && !/^(https?:\/\/|\$\{)/.test(url))localAddress??=`${protocol||'http'}://localhost${port?':'+port:''}`;
        const request:Obj={url,method:c['HTTPSampler.method']||'GET',label:orderedAttr(child,'testname')||url,'follow-redirects':c['HTTPSampler.follow_redirects']==='true'};
        samplerBody(child,c['HTTPSampler.postBodyRaw']==='true',request);
        const connect=c['HTTPSampler.connect_timeout']??'';
        if(/^[1-9]\d*$/.test(connect))request.timeout=`${connect}ms`;
        else if(connect && connect!=='0')warnings.push(`Omitted JMX HTTPSampler.connect_timeout: unsupported value ${connect}; no value was generated`);
        if(Object.keys(c).some(key=>key.startsWith('File.')) && !request['body-file'])
          throw new Error('Unsupported JMX file argument layout');
        if(c['HTTPSampler.contentEncoding'] && typeof request.body!=='object')
          throw new Error('Unsupported sampler properties: HTTPSampler.contentEncoding');
        const own=elements[j+1] && orderedName(elements[j+1])==='hashTree' ? orderedChildren(elements[j+1]) : [];
        for(const a of [...scope,...own]){const childType=orderedName(a);if(childType==='hashTree'||childType==='Arguments')continue;
          if(childType==='HeaderManager')request.headers={...request.headers,...managerHeaders(a)};
          else if(childType==='CSVDataSet')dataSources.push(dataSource(a));
          else if(scopedTypes.has(childType))applyScoped(request,a,warnings);
          else throw new Error(`Unsupported sampler child: ${childType}`);
        }
        requests.push(request);j++;
      } else if(['JSR223Sampler','BeanShellSampler'].includes(type) && !properties(orderedChildren(child))[type==='JSR223Sampler'?'script':'BeanShellSampler.query']) {warnings.push(`Omitted JMX ${type}: no equivalent was generated`);if(elements[j+1] && orderedName(elements[j+1])==='hashTree')j++;} else if(omitted.has(type)) {warnings.push(`Omitted JMX ${type}: no equivalent was generated`);if(elements[j+1] && orderedName(elements[j+1])==='hashTree')j++;} else if(type==='ConfigTestElement') {Object.assign(scenarioDefaults,httpDefaults(child));if(!elements[j+1]||orderedName(elements[j+1])!=='hashTree')throw new Error('HTTP defaults missing hashTree');j++;} else if(type==='CSVDataSet') {dataSources.push(dataSource(child));if(!elements[j+1]||orderedName(elements[j+1])!=='hashTree')throw new Error('CSV data source missing hashTree');j++;} else if(['HeaderManager','CookieManager','CacheManager','DNSCacheManager'].includes(type)) {if(depth>0)throw new Error('Nested managers are not yet supported');if(!elements[j+1]||orderedName(elements[j+1])!=='hashTree')throw new Error('Manager missing hashTree');if(orderedChildren(elements[j+1]).length)throw new Error('Unsupported manager children');if(type==='HeaderManager')Object.assign(scenarioHeaders,managerHeaders(child));else if(type==='CookieManager')cookies=true;else if(type==='DNSCacheManager')dns=true;else cache=true;j++;} else if(['WhileController','LoopController','TransactionController','OnceOnlyController','ForeachController'].includes(type)) {const subtree=elements[j+1];if(!subtree||orderedName(subtree)!=='hashTree')throw new Error('Controller missing hashTree');const props=properties(orderedChildren(child)),start=requests.length;requestsIn(orderedChildren(subtree),depth+1,scope);const children=requests.splice(start);let block:Obj;
          if(type==='WhileController'){const condition=props['WhileController.condition'];if(!condition)throw new Error('While controller has no condition');block={while:condition,do:children};}
          else if(type==='LoopController'){const value=props['LoopController.loops']||'1';const loop=value==='-1'?'forever':/^\d+$/.test(value)?Number(value):value;block={loop,do:children};}
          else if(type==='TransactionController')block={transaction:orderedAttr(child,'testname'),do:children,'include-timers':props['TransactionController.includeTimers']==='true'};
          else if(type==='OnceOnlyController')block={once:children};
          else {const input=props['ForeachController.inputVal'],output=props['ForeachController.returnVal'];if(!input||!output)throw new Error('Foreach controller variables are required');block={foreach:`${output} in ${input}`,do:children};}requests.push(block);j++;
      } else if (flattenedControllers.has(type)) {
        const subtree = elements[j + 1];
        if (!subtree || orderedName(subtree) !== 'hashTree') throw new Error('Controller missing hashTree');
        warnings.push(`Omitted JMX ${type} behavior. Its children were processed in order.`);
        requestsIn(orderedChildren(subtree), depth + 1, scope);
        j++;
      } else if(type==='IfController') {const subtree=elements[j+1];if(!subtree||orderedName(subtree)!=='hashTree')throw new Error('Controller missing hashTree');const condition=properties(orderedChildren(child))['IfController.condition'];if(!condition){if(orderedChildren(subtree).length)throw new Error('If controller has no condition');warnings.push('Omitted empty JMX IfController');j++;continue;}const start=requests.length;requestsIn(orderedChildren(subtree),depth+1,scope);const then=requests.splice(start);requests.push({if:condition,then});j++;} else if(type==='GenericController') {const subtree=elements[j+1];if(!subtree||orderedName(subtree)!=='hashTree')throw new Error('Controller missing hashTree');requestsIn(orderedChildren(subtree),depth+1,scope);j++;} else if(type==='hashTree')requestsIn(orderedChildren(child),depth+1,scope); else if(type==='kg.apc.jmeter.control.sampler.SetVariablesAction') {const values:Obj={};(function scan(list:Node[]){for(const n of list){if(orderedName(n)==='elementProp' && orderedAttr(n,'elementType')==='Argument'){const a=properties(orderedChildren(n));if(a['Argument.name'])values[a['Argument.name']]=a['Argument.value']??'';}else scan(orderedChildren(n));}})(orderedChildren(child));if(Object.keys(values).length)requests.push({'set-variables':values});if(elements[j+1] && orderedName(elements[j+1])==='hashTree')j++;} else if(type && !type.startsWith('#'))throw new Error(`Unsupported JMX element: ${type}`);}}
      requestsIn(orderedChildren(subtree),0,outer);
      if(localAddress && !/^(https?:\/\/|\$\{)/.test(scenarioDefaults['default-address']??'')) {
        scenarioDefaults['default-address']=localAddress;
        warnings.push(`JMX samplers in "${name}" name no server: used default-address ${localAddress}. JMeter's default HTTP client fails such a sampler, so check the address before running`);
      }
      if (Object.hasOwn(scenarios, name)) warnings.push(`Duplicate JMX thread group "${name}" replaces the previous scenario. Both execution entries use the last group’s requests.`);
      scenarios[name]={requests,'store-cookie':cookies,'store-cache':cache,'use-dns-cache-mgr':dns,...(Object.keys(scenarioHeaders).length?{headers:scenarioHeaders}:{}),...(dataSources.length?{'data-sources':dataSources}:{}),...(variables.size?{variables:Object.fromEntries(variables)}:{}),...scenarioDefaults};
      // A load setting is a number or a JMeter property, whose default then stands in for it.
      // `unsupported` replaces anything else, and `empty` is what a blank setting means.
      const loadValue=<T extends number|undefined>(key:string,unsupported:T,empty:number|T=unsupported,used=String(unsupported))=>{
        const value=p[key];if(!value)return empty;
        const property=/^\$\{__P\([^,(){}$]+(?:,([^,(){}$]+))?\)\}$/.exec(value);
        const literal=property ? (property[1]??'1').trim() : value;
        if(!/^\d+$/.test(literal)){warnings.push(`Omitted JMX ${key}: unsupported value ${value}; ${unsupported===undefined ? 'no value was generated' : `used ${used} instead`}`);return unsupported;}
        const parsed=Number(literal);if(!Number.isSafeInteger(parsed))throw new Error('Unsupported thread group load');
        if(property)warnings.push(`Converted JMX ${key} ${value} to its property default ${parsed}; the property is not read at run time`);
        return parsed;
      };
      if(concurrencyGroup){
        const unit=p.Unit==='M'?60:1, iterations=loadValue('Iterations',0), steps=loadValue('Steps',0), hold=loadValue('Hold',undefined,0);
        execution.push({scenario:name,concurrency:loadValue('TargetLevel',1),...(iterations?{iterations}:{}),'ramp-up':`${loadValue('RampUp',0)*unit}s`,...(steps?{steps}:{}),...(hold!==undefined?{'hold-for':`${hold*unit}s`}:{})});
      } else {
        // A blank or one-second ramp keeps the inherited sixty seconds.
        const count=loadValue('ThreadGroup.num_threads',1),iterations=loadValue('LoopController.loops',1),rawRamp=loadValue('ThreadGroup.ramp_time',1,1,'60s'),ramp=rawRamp===1?60:rawRamp;
        const seconds=p['ThreadGroup.scheduler']==='true' ? loadValue('ThreadGroup.duration',undefined) : undefined;
        const duration=seconds!==undefined ? seconds-(rawRamp===1?0:ramp) : undefined;
        execution.push({scenario:name,concurrency:count,iterations,'ramp-up':`${ramp}s`,...(duration!==undefined?{'hold-for':`${duration}s`}:{})});
      }
      i++;
    } else if (omittedThreadGroups.has(kind)) {
      warnings.push(`Omitted JMX ${kind} and its entire workload. No execution entry was generated for this group.`);
      if (nodes[i + 1] && orderedName(nodes[i + 1]) === 'hashTree') i++;
    } else if(['HeaderManager','CookieManager','CacheManager','DNSCacheManager','CSVDataSet'].includes(kind)) {if(kind==='HeaderManager')Object.assign(globalHeaders,managerHeaders(node));else if(kind==='CookieManager')globalCookies=true;else if(kind==='CacheManager')globalCache=true;else if(kind==='DNSCacheManager')globalDns=true;else globalSources.push(dataSource(node));if(nodes[i+1] && orderedName(nodes[i+1])==='hashTree')i++;} else if(kind==='ConfigTestElement') {Object.assign(globalDefaults,httpDefaults(node));if(nodes[i+1] && orderedName(nodes[i+1])==='hashTree')i++;} else if(omitted.has(kind)) {warnings.push(`Omitted JMX ${kind}: no equivalent was generated`);if(nodes[i+1] && orderedName(nodes[i+1])==='hashTree')i++;} else if(kind==='hashTree'||kind==='jmeterTestPlan')visit(orderedChildren(node),outer); else if(kind && !['TestPlan','?xml'].includes(kind))throw new Error(`Unsupported JMX element: ${kind}`);}
  }
  const tree=enabledOnly(orderedChildren(root));collectVariables(tree);visit(tree);if(!execution.length)throw new Error('No supported thread groups found');return {scenarios,execution};
}
function maskExportedValues(container: Obj, masked = new Set<string>()): Set<string> {
  for (const [key, value] of Object.entries(container)) {
    if (typeof value === 'string' && value && /(?:password|secret|token)$/i.test(key)) { container[key] = '********'; masked.add(key); }
    else if (value && typeof value === 'object') maskExportedValues(value, masked);
  }
  return masked;
}
// Device and descriptor paths name an open stream, also when a link leads to one.
function streamPath(target:string):boolean {
  let path=resolve(target);
  // The bound ends a link cycle, which the write itself then reports.
  for(let hop=0;hop<40;hop++){
    if(/^\/(dev|proc)\//.test(path))return true;
    if(!lstatSync(path,{throwIfNoEntry:false})?.isSymbolicLink())return false;
    path=resolve(dirname(path),readlinkSync(path));
  }
  return false;
}
// A failed or interrupted write must not leave half a configuration over an older one.
// The replacement keeps what writing in place kept: links, mode, owner and write protection.
function replaceFile(target:string,content:string):void {
  const stream=streamPath(target), existing=statSync(target,{throwIfNoEntry:false});
  // Renaming would cut off a stream, a link to a file not yet there, or the other names of a hard link.
  if(stream || (existing ? !existing.isFile() || existing.nlink>1 : lstatSync(target,{throwIfNoEntry:false}))){writeFileSync(target,content);return;}
  if(existing)accessSync(target,constants.W_OK);
  const file=existing ? realpathSync(target) : target;
  const temporary=`${file}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary,content,{mode:0o600,flag:'wx'});
    if(existing){
      // Only the owner can keep a file theirs, so anyone else writes into it.
      try {chownSync(temporary,existing.uid,existing.gid);} catch {writeFileSync(file,content);return;}
      chmodSync(temporary,existing.mode&0o7777);
    }
    renameSync(temporary,file);
  } finally {rmSync(temporary,{force:true});}
}
class ArgumentError extends Error {}
export function runConverter(kind: Kind, argv: string[]): number {
  const subject = {jmx2yaml: 'JMX file', soapui2yaml: 'SoapUI file', swagger2yaml: 'Swagger spec'}[kind];
  const usage = `Usage: ${kind} [input ${subject}] [options]\n`;
  const options = new Map([
    ['-h', '--help'], ['-v', '--verbose'], ['-o', '--out'], ['-q', '--quiet'],
    ['-j', '--json'], ['-l', '--log'],
  ]);
  if (kind === 'jmx2yaml') options.set('-d', '--dump-jmx');
  if (kind === 'soapui2yaml') options.set('-t', '--test-case');
  const long = Array.from(options.values());
  if (kind === 'swagger2yaml') long.push('--parameter-interpolation', '--scenarios-from-paths');
  const takesValue = new Set(['--out','--log','--dump-jmx','--test-case','--parameter-interpolation']);
  const parsed = new Map<string, string>();
  let log: string | undefined;
  try {
    let input: string | undefined, positional = false;
    for (let i = 0; i < argv.length; i++) {
      let arg = argv[i];
      if (positional || arg === '-' || !arg.startsWith('-')) { input ??= arg; continue; }
      if (arg === '--') { positional = true; continue; }
      const candidate=longOption(arg);
      if(long.includes(candidate.split('=',1)[0]))arg=candidate;
      const short = !arg.startsWith('--');
      let offset = 1;
      do {
        let name: string | undefined, attached: string | undefined;
        if (short) {
          name = options.get('-' + arg[offset++]);
          if (takesValue.has(name ?? '') && offset < arg.length) { attached = arg.slice(offset); offset = arg.length; }
        } else {
          const eq = arg.indexOf('='), key = eq >= 0 ? arg.slice(0, eq) : arg;
          const matches = long.filter(option => option.startsWith(key));
          name = long.includes(key) ? key : matches.length === 1 ? matches[0] : undefined;
          if (eq >= 0) attached = arg.slice(eq + 1);
        }
        if (!name) throw new ArgumentError(`unknown or ambiguous option: ${arg}`);
        if (takesValue.has(name)) {
          const val = attached ?? argv[++i];
          if (val === undefined) throw new ArgumentError(`${name} requires a value`);
          parsed.set(name, val);
        } else {
          if (attached !== undefined) throw new ArgumentError(`${name} does not take a value`);
          parsed.set(name, '');
          if (name === '--help') {
            const lines = [...options].map(([abbr, full]) => '  ' + abbr + ', ' + full + (takesValue.has(full) ? ' VALUE' : ''));
            if (kind === 'swagger2yaml') lines.push('  --scenarios-from-paths', '  --parameter-interpolation MODE (values, variables, none)');
            process.stdout.write(usage + '\nOptions:\n' + lines.join('\n') + '\n');
            return 0;
          }
        }
      } while (short && offset < arg.length);
    }
    if (!input) { process.stdout.write(usage); return 0; }
    log = parsed.get('--log');
    const quiet = parsed.has('--quiet'), verbose = parsed.has('--verbose');
    const report = (text: string) => {
      if (!quiet) process.stdout.write(text + '\n');
      if (log) writeFileSync(log, text + '\n', {flag: 'a', mode: 0o600});
    };
    if (log) writeFileSync(log, '', {flag: 'a', mode: 0o600});
    if (verbose) report(`Reading ${kind} source ${input}`);
    const source = readFileSync(input, 'utf8');
    if (Buffer.byteLength(source) > 16 * 1024 * 1024) throw new Error('Input exceeds 16 MiB');
    const warnings: string[] = [];
    let result: Obj;
    try {
      result = kind === 'jmx2yaml' ? convertJmx(source, warnings) :
        kind === 'soapui2yaml' ? convertSoap(source, parsed.get('--test-case'), warnings) :
        convertSwagger(source, parsed.get('--parameter-interpolation') ?? 'values', parsed.has('--scenarios-from-paths'), warnings);
    } finally {
      for (const warning of new Set(warnings)) {
        process.stderr.write(`Warning: ${warning}\n`);
        if (log) writeFileSync(log, `Warning: ${warning}\n`, {flag: 'a', mode: 0o600});
      }
    }
    const masked = maskExportedValues(result);
    if (masked.size) {
      const warning = `Warning: replaced the values of ${[...masked].join(', ')} with ********. Set them before running the result.\n`;
      process.stderr.write(warning);
      if (log) writeFileSync(log, warning, {flag: 'a', mode: 0o600});
    }
    const json = parsed.has('--json'), target = parsed.get('--out') || `${input}.${json ? 'json' : 'yaml'}`;
    const dump = parsed.get('--dump-jmx');
    if (dump) writeFileSync(dump, source, {mode: 0o600});
    replaceFile(target, json ? JSON.stringify(result, null, 2) + '\n' : stringifyYaml(result, {version:'1.1'})); // quotes dates and yes/no, which readers of YAML 1.1 would retype
    report(`Converted ${input} to ${target}`);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof ArgumentError) { process.stderr.write(`${usage}\n${kind}: error: ${message}\n`); return 2; }
    process.stdout.write(`Error: ${message}\n`);
    if (log) try { writeFileSync(log, `Error: ${message}\n`, {flag: 'a', mode: 0o600}); } catch { /* The log itself may be unavailable. */ }
    return 1;
  }
}
