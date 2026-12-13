import {longOption} from '../cli-options.js';
import {displayNames} from '../display-names.js';
import { readFileSync, writeFileSync } from 'node:fs';
import { stringify as stringifyYaml } from 'yaml';
import { text, xml, type Obj } from './xml.js';
import { convertSoap } from './soap.js';
import { convertSwagger } from './swagger.js';

export { convertSoap, convertSwagger };
type Kind = 'jmx2yaml'|'soapui2yaml'|'swagger2yaml';
type Node = Record<string, any>;
function orderedName(node:Node):string {return Object.keys(node).find(k=>k!==':@')??'';}
function orderedChildren(node:Node):Node[] {const value=node[orderedName(node)];return Array.isArray(value)?value:[];}
function orderedAttr(node:Node,name:string):string {return String(node[':@']?.[`@_${name}`]??'');}
function properties(nodes:Node[]):Record<string,string> {
  const result:Record<string,string>={};
  for(const node of nodes) {const name=orderedAttr(node,'name');if(name && ['stringProp','boolProp','intProp','longProp'].includes(orderedName(node))) result[name]=orderedChildren(node).map(x=>text(x['#text'])).join(''); Object.assign(result,properties(orderedChildren(node)));} return result;
}
export function convertJmx(source:string,warnings:string[]=[]):Obj {
  const parsed:Node[]=xml(source,true); const root=parsed.find(n=>orderedName(n)==='jmeterTestPlan');if(!root)throw new Error('Expected JMeter test plan');
  const scenarios:Obj={},execution:Obj[]=[],globalDefaults:Obj={},globalSources:Obj[]=[],globalHeaders:Obj={};let globalCookies=false,globalCache=false,globalDns=false;
  function dataSource(node:Node):Obj {const dp=properties(orderedChildren(node));if(!dp.filename)throw new Error('CSV data source requires a filename');const item:Obj={path:dp.filename,delimiter:dp.delimiter||',',quoted:dp.quotedData==='true'};if(dp.recycle==='true')item.loop=true;else if(dp.stopThread==='true')item.loop=false;if(dp.variableNames)item['variable-names']=dp.variableNames;return item;}
  function managerHeaders(manager:Node):Obj {const result:Obj={};function scan(nodes:Node[]){for(const node of nodes){if(orderedName(node)==='elementProp' && orderedAttr(node,'elementType')==='Header'){const p=properties(orderedChildren(node));if(p['Header.name']&&p['Header.value'])result[p['Header.name']]=p['Header.value'];}else scan(orderedChildren(node));}}scan(orderedChildren(manager));return result;}
  function httpDefaults(node:Node):Obj {const p=properties(orderedChildren(node)),domain=p['HTTPSampler.domain']||'',path=p['HTTPSampler.path']||'/',protocol=p['HTTPSampler.protocol']||'http',port=p['HTTPSampler.port']||'';const result:Obj={'default-address':domain?`${protocol}://${domain}${port&&port!=='80'?':'+port:''}${path.startsWith('/')?'':'/'}${path}`:path};if(p['HTTPSampler.connect_timeout'])result.timeout=`${p['HTTPSampler.connect_timeout']}ms`;if(p['HTTPSampler.contentEncoding'])result['content-encoding']=p['HTTPSampler.contentEncoding'];if(p['HTTPSampler.image_parser']!==undefined){result['retrieve-resources']=p['HTTPSampler.image_parser']==='true';if(result['retrieve-resources'] && /^\d+$/.test(p['HTTPSampler.concurrentPool']??''))result['concurrent-pool-size']=Number(p['HTTPSampler.concurrentPool']);}return result;}
  const omitted=new Set(['DebugSampler','BSFSampler','ResultCollector','kg.apc.jmeter.config.VariablesFromCSV','BackendListener','BeanShellListener','BSFListener','JSR223Listener','MailerResultCollector','ResultSaver','Summariser','kg.apc.jmeter.dbmon.DbMonCollector','kg.apc.jmeter.jmxmon.JMXMonCollector','kg.apc.jmeter.listener.GraphsGeneratorListener','kg.apc.jmeter.perfmon.PerfMonCollector','kg.apc.jmeter.reporters.AutoStop','kg.apc.jmeter.reporters.ConsoleStatusLogger','kg.apc.jmeter.reporters.FlexibleFileWriter','kg.apc.jmeter.reporters.LoadosophiaUploader','kg.apc.jmeter.vizualizers.CompositeResultCollector','kg.apc.jmeter.vizualizers.CorrectedResultCollector']);
  const flattenedControllers = new Set([
    'CriticalSectionController', 'IncludeController', 'InterleaveControl', 'ModuleController',
    'RandomController', 'RandomOrderController', 'RecordingController', 'RunTime',
    'SwitchController', 'ThroughputController',
  ]);
  const omittedThreadGroups = new Set([
    'kg.apc.jmeter.threads.SteppingThreadGroup', 'kg.apc.jmeter.threads.UltimateThreadGroup',
  ]);
  function visit(nodes:Node[]) {
    for(let i=0;i<nodes.length;i++) {const node=nodes[i],kind=orderedName(node);if(kind==='ThreadGroup') {
      if(orderedAttr(node,'enabled')==='false'){i++;continue;}const name=orderedAttr(node,'testname')||'Thread Group'; const p=properties(orderedChildren(node));const subtree=nodes[i+1];if(!subtree || orderedName(subtree)!=='hashTree')throw new Error('Thread group missing hashTree');
      const requests:Obj[]=[], scenarioHeaders:Obj={...globalHeaders}, dataSources:Obj[]=[...globalSources],scenarioDefaults:Obj={...globalDefaults};let cookies=globalCookies,cache=globalCache,dns=globalDns;

      function requestsIn(elements:Node[],depth=0) {for(let j=0;j<elements.length;j++) {const child=elements[j], type=orderedName(child);if(type==='HTTPSamplerProxy') {if(orderedAttr(child,'enabled')==='false'){j++;continue;}const c=properties(orderedChildren(child));
        const neutral:Record<string,string[]>={'HTTPSampler.contentEncoding':[''],'HTTPSampler.DO_MULTIPART_POST':['','false'],'HTTPSampler.embedded_url_re':[''],'HTTPSampler.connect_timeout':['','0'],'HTTPSampler.response_timeout':['','0'],'HTTPSampler.monitor':['','false'],'HTTPArgument.use_equals':['','true']};
        const forbidden=Object.keys(c).filter(k=>!(k in neutral && neutral[k].includes(c[k]))&&!['HTTPSampler.protocol','HTTPSampler.domain','HTTPSampler.port','HTTPSampler.path','HTTPSampler.method','HTTPSampler.follow_redirects','HTTPSampler.auto_redirects','HTTPSampler.use_keepalive','HTTPSampler.postBodyRaw','Argument.value','Argument.name','Argument.metadata','HTTPArgument.always_encode'].includes(k));if(forbidden.length)throw new Error(`Unsupported sampler properties: ${forbidden.join(', ')}`);
        const domain=c['HTTPSampler.domain']??'',protocol=c['HTTPSampler.protocol']??'',port=c['HTTPSampler.port']??'',path=c['HTTPSampler.path']??'';const url=domain?`${protocol||'http'}://${domain}${port?':'+port:''}${path.startsWith('/')?'':'/'}${path}`:(path||'/');
        const request:Obj={url,method:c['HTTPSampler.method']||'GET',label:orderedAttr(child,'testname')||url,'follow-redirects':c['HTTPSampler.follow_redirects']==='true'};
        const argumentsList:Node[]=[];function collectArgs(nodes:Node[]){for(const node of nodes){if(orderedName(node)==='elementProp' && orderedAttr(node,'elementType')==='HTTPArgument')argumentsList.push(node);else collectArgs(orderedChildren(node));}}collectArgs(orderedChildren(child));
        if(argumentsList.length){if(c['HTTPSampler.postBodyRaw']==='true')request.body=properties(orderedChildren(argumentsList[0]))['Argument.value']??'';else request.body=Object.fromEntries(argumentsList.map(node=>[orderedAttr(node,'name'),properties(orderedChildren(node))['Argument.value']??'']));}
        const assertions:Obj[]=[];if(elements[j+1] && orderedName(elements[j+1])==='hashTree') {
          const nested=orderedChildren(elements[j+1]);for(let k=0;k<nested.length;k++){const a=nested[k], type=orderedName(a);if(type==='hashTree')continue;if(type==='HeaderManager'){if(orderedAttr(a,'enabled')!=='false')request.headers={...request.headers,...managerHeaders(a)};continue;}if(type==='DurationAssertion'){if(orderedAttr(a,'enabled')!=='false'){const duration=properties(orderedChildren(a))['DurationAssertion.duration'];if(!/^\d+$/.test(duration??''))throw new Error('Invalid duration assertion');request.timeout=`${duration}ms`;}continue;}
          if(['RegexExtractor','JSONPostProcessor','XPathExtractor','BoundaryExtractor','HtmlExtractor','com.atlantbh.jmeter.plugins.jsonutils.jsonpathextractor.JSONPathExtractor'].includes(type)) {
            if(orderedAttr(a,'enabled')==='false')continue;const ep=properties(orderedChildren(a));if(ep['Sample.scope'] && ep['Sample.scope']!=='main')warnings.push(`Omitted JMX extractor scope ${ep['Sample.scope']}`);
            if(type==='RegexExtractor'){const name=ep['RegexExtractor.refname'],expr=ep['RegexExtractor.regex'];if(!name||!expr)throw new Error('Regex extractor requires name and expression');(request['extract-regexp']??={})[name]={regexp:expr,default:ep['RegexExtractor.default']||'','match-no':/^\d+$/.test(ep['RegexExtractor.match_number']??'')?Number(ep['RegexExtractor.match_number']):0,template:ep['RegexExtractor.template']||'$0$'};}
            else if(type==='JSONPostProcessor'){const names=(ep['JSONPostProcessor.referenceNames']??'').split(';'),queries=(ep['JSONPostProcessor.jsonPathExprs']??'').split(';'),defaults=(ep['JSONPostProcessor.defaultValues']??'').split(';');if(!names[0]||!queries[0]||names.length!==queries.length)throw new Error('JSON extractor requires matching names and paths');for(let n=0;n<names.length;n++)(request['extract-jsonpath']??={})[names[n]]={jsonpath:queries[n],default:defaults[n]??''};}
            else if(type==='com.atlantbh.jmeter.plugins.jsonutils.jsonpathextractor.JSONPathExtractor'){if(!ep.VAR||!ep.JSONPATH)throw new Error('JSON extractor requires name and path');(request['extract-jsonpath']??={})[ep.VAR]={jsonpath:ep.JSONPATH,default:ep.DEFAULT||''};}
            else if(type==='XPathExtractor'){const name=ep['XPathExtractor.refname'],expr=ep['XPathExtractor.xpathQuery'];if(!name||!expr)throw new Error('XPath extractor requires name and expression');(request['extract-xpath']??={})[name]={xpath:expr,default:ep['XPathExtractor.default']||'','validate-xml':ep['XPathExtractor.validate']==='true','ignore-whitespace':ep['XPathExtractor.whitespace']==='true','use-tolerant-parser':ep['XPathExtractor.tolerant']==='true'};}
            else if(type==='HtmlExtractor'){const name=ep['HtmlExtractor.refname'],expr=ep['HtmlExtractor.expr'],attribute=ep['HtmlExtractor.attribute'];if(!name||!expr||!attribute){warnings.push('Omitted incomplete JMX CSS extractor');continue;}(request['extract-css-jquery']??={})[name]={expression:expr,attribute,default:ep['HtmlExtractor.default']||'','match-no':/^\d+$/.test(ep['HtmlExtractor.match_number']??'')?Number(ep['HtmlExtractor.match_number']):0};}
            else {const name=ep['BoundaryExtractor.refname'],left=ep['BoundaryExtractor.lboundary'],right=ep['BoundaryExtractor.rboundary'];if(!name||!left||!right)throw new Error('Boundary extractor requires name and delimiters');const subjects:Record<string,string>={'false':'body',unescaped:'body-unescaped',as_document:'body-as-document','true':'response-headers',request_headers:'request-headers',url:'url',code:'code',message:'message'};(request['extract-boundary']??={})[name]={left,right,default:ep['BoundaryExtractor.default']||'','match-no':/^\d+$/.test(ep['BoundaryExtractor.match_number']??'')?Number(ep['BoundaryExtractor.match_number']):0,subject:subjects[(ep['BoundaryExtractor.useHeaders']??'false').toLowerCase()]??'body'};}
            continue;
          }if(type!=='ResponseAssertion')throw new Error(`Unsupported sampler child: ${type}`);if(orderedAttr(a,'enabled')==='false')continue;
            const ap=properties(orderedChildren(a)); const collection=orderedChildren(a).find(n=>orderedAttr(n,'name')==='Asserion.test_strings');const contains=collection?orderedChildren(collection).filter(n=>orderedName(n)==='stringProp').map(n=>orderedChildren(n).map(x=>text(x['#text'])).join('')):[];
            const raw=Number(ap['Assertion.test_type']);const invert=![1,2,8,16].includes(raw),rule=invert?raw-4:raw;if(!contains.length||![1,2,8,16].includes(rule)||ap['Assertion.assume_success']===undefined)throw new Error('Unsupported response assertion');
            const subject=({'Assertion.response_data':'body','Assertion.response_headers':'headers','Assertion.response_code':'http-code'} as Record<string,string>)[ap['Assertion.test_field']]??'body';
            assertions.push({contains:rule===8?contains.map(v=>'^'+v.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'$'):contains,subject,not:invert,'assume-success':ap['Assertion.assume_success']==='true',regexp:rule===1||rule===8});
          }
        } if(assertions.length)request.assert=assertions;requests.push(request);j++;
      } else if(['JSR223Sampler','BeanShellSampler'].includes(type) && !properties(orderedChildren(child))[type==='JSR223Sampler'?'script':'BeanShellSampler.query']) {if(orderedAttr(child,'enabled')!=='false')warnings.push(`Omitted JMX ${type}: no equivalent was generated`);if(elements[j+1] && orderedName(elements[j+1])==='hashTree')j++;} else if(omitted.has(type)) {if(orderedAttr(child,'enabled')!=='false')warnings.push(`Omitted JMX ${type}: no equivalent was generated`);if(elements[j+1] && orderedName(elements[j+1])==='hashTree')j++;} else if(type==='ConfigTestElement') {if(orderedAttr(child,'enabled')!=='false')Object.assign(scenarioDefaults,httpDefaults(child));if(!elements[j+1]||orderedName(elements[j+1])!=='hashTree')throw new Error('HTTP defaults missing hashTree');j++;} else if(type==='CSVDataSet') {if(orderedAttr(child,'enabled')!=='false'){dataSources.push(dataSource(child));}if(!elements[j+1]||orderedName(elements[j+1])!=='hashTree')throw new Error('CSV data source missing hashTree');j++;} else if(['HeaderManager','CookieManager','CacheManager','DNSCacheManager'].includes(type)) {if(depth>0)throw new Error('Nested managers are not yet supported');if(!elements[j+1]||orderedName(elements[j+1])!=='hashTree')throw new Error('Manager missing hashTree');if(orderedChildren(elements[j+1]).length)throw new Error('Unsupported manager children');if(orderedAttr(child,'enabled')!=='false'){if(type==='HeaderManager')Object.assign(scenarioHeaders,managerHeaders(child));else if(type==='CookieManager')cookies=true;else if(type==='DNSCacheManager')dns=true;else cache=true;}j++;} else if(['WhileController','LoopController','TransactionController','OnceOnlyController','ForeachController'].includes(type)) {const subtree=elements[j+1];if(!subtree||orderedName(subtree)!=='hashTree')throw new Error('Controller missing hashTree');if(orderedAttr(child,'enabled')!=='false'){const props=properties(orderedChildren(child)),start=requests.length;requestsIn(orderedChildren(subtree),depth+1);const children=requests.splice(start);let block:Obj;
          if(type==='WhileController'){const condition=props['WhileController.condition'];if(!condition)throw new Error('While controller has no condition');block={while:condition,do:children};}
          else if(type==='LoopController'){const value=props['LoopController.loops']||'1';const loop=value==='-1'?'forever':/^\d+$/.test(value)?Number(value):value;block={loop,do:children};}
          else if(type==='TransactionController')block={transaction:orderedAttr(child,'testname'),do:children,'include-timers':props['TransactionController.includeTimers']==='true'};
          else if(type==='OnceOnlyController')block={once:children};
          else {const input=props['ForeachController.inputVal'],output=props['ForeachController.returnVal'];if(!input||!output)throw new Error('Foreach controller variables are required');block={foreach:`${output} in ${input}`,do:children};}requests.push(block);}j++;
      } else if (flattenedControllers.has(type)) {
        const subtree = elements[j + 1];
        if (!subtree || orderedName(subtree) !== 'hashTree') throw new Error('Controller missing hashTree');
        if (orderedAttr(child, 'enabled') !== 'false') {
          warnings.push(`Omitted JMX ${type} behavior. Its children were processed in order.`);
          requestsIn(orderedChildren(subtree), depth + 1);
        }
        j++;
      } else if(type==='IfController') {const subtree=elements[j+1];if(!subtree||orderedName(subtree)!=='hashTree')throw new Error('Controller missing hashTree');if(orderedAttr(child,'enabled')!=='false'){const condition=properties(orderedChildren(child))['IfController.condition'];if(!condition){if(orderedChildren(subtree).length)throw new Error('If controller has no condition');warnings.push('Omitted empty JMX IfController');j++;continue;}const start=requests.length;requestsIn(orderedChildren(subtree),depth+1);const then=requests.splice(start);requests.push({if:condition,then});}j++;} else if(type==='GenericController') {const subtree=elements[j+1];if(!subtree||orderedName(subtree)!=='hashTree')throw new Error('Controller missing hashTree');if(orderedAttr(child,'enabled')!=='false')requestsIn(orderedChildren(subtree),depth+1);j++;} else if(type==='hashTree')requestsIn(orderedChildren(child),depth+1); else if(type && !type.startsWith('#'))throw new Error(`Unsupported JMX element: ${type}`);}}
      requestsIn(orderedChildren(subtree));
      if (Object.hasOwn(scenarios, name)) warnings.push(`Duplicate JMX thread group "${name}" replaces the previous scenario. Both execution entries use the last group’s requests.`);
      scenarios[name]={requests,'store-cookie':cookies,'store-cache':cache,'use-dns-cache-mgr':dns,...(Object.keys(scenarioHeaders).length?{headers:scenarioHeaders}:{}),...(dataSources.length?{'data-sources':dataSources}:{}),...scenarioDefaults};
      const loadValue=(key:string)=>{const value=p[key];if(!value)return 1;if(!/^\d+$/.test(value)){warnings.push(`Omitted JMX ${key}: unsupported value ${value}`);return 1;}const parsed=Number(value);if(!Number.isSafeInteger(parsed))throw new Error('Unsupported thread group load');return parsed;};const count=loadValue('ThreadGroup.num_threads'),iterations=loadValue('LoopController.loops'),rawRamp=loadValue('ThreadGroup.ramp_time'),ramp=rawRamp===1?60:rawRamp;
      const duration=p['ThreadGroup.scheduler']==='true' && /^\d+$/.test(p['ThreadGroup.duration']??'') ? Number(p['ThreadGroup.duration'])-(rawRamp===1?0:ramp) : undefined;
      execution.push({scenario:name,concurrency:count,iterations,'ramp-up':`${ramp}s`,...(duration!==undefined?{'hold-for':`${duration}s`}:{})});i++;
    } else if (omittedThreadGroups.has(kind)) {
      if (orderedAttr(node, 'enabled') !== 'false') {
        warnings.push(`Omitted JMX ${kind} and its entire workload. No execution entry was generated for this group.`);
      }
      if (nodes[i + 1] && orderedName(nodes[i + 1]) === 'hashTree') i++;
    } else if(['HeaderManager','CookieManager','CacheManager','DNSCacheManager','CSVDataSet'].includes(kind)) {if(orderedAttr(node,'enabled')!=='false'){if(kind==='HeaderManager')Object.assign(globalHeaders,managerHeaders(node));else if(kind==='CookieManager')globalCookies=true;else if(kind==='CacheManager')globalCache=true;else if(kind==='DNSCacheManager')globalDns=true;else globalSources.push(dataSource(node));}if(nodes[i+1] && orderedName(nodes[i+1])==='hashTree')i++;} else if(kind==='ConfigTestElement') {if(orderedAttr(node,'enabled')!=='false')Object.assign(globalDefaults,httpDefaults(node));if(nodes[i+1] && orderedName(nodes[i+1])==='hashTree')i++;} else if(omitted.has(kind)) {if(orderedAttr(node,'enabled')!=='false')warnings.push(`Omitted JMX ${kind}: no equivalent was generated`);if(nodes[i+1] && orderedName(nodes[i+1])==='hashTree')i++;} else if(kind==='hashTree'||kind==='jmeterTestPlan')visit(orderedChildren(node)); else if(kind && !['TestPlan','?xml'].includes(kind))throw new Error(`Unsupported JMX element: ${kind}`);}
  } visit(orderedChildren(root));if(!execution.length)throw new Error('No supported thread groups found');return {scenarios,execution};
}
function maskExportedValues(container: Obj): void {
  for (const [key, value] of Object.entries(container)) {
    if (typeof value === 'string' && value && /(?:password|secret|token)$/i.test(key)) container[key] = '********';
    else if (value && typeof value === 'object') maskExportedValues(value);
  }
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
      const message = displayNames(text);
      if (!quiet) process.stdout.write(message + '\n');
      if (log) writeFileSync(log, message + '\n', {flag: 'a', mode: 0o600});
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
      for (const text of new Set(warnings)) {
        const warning = displayNames(text);
        process.stderr.write(`Warning: ${warning}\n`);
        if (log) writeFileSync(log, `Warning: ${warning}\n`, {flag: 'a', mode: 0o600});
      }
    }
    maskExportedValues(result);
    const json = parsed.has('--json'), target = parsed.get('--out') || `${input}.${json ? 'json' : 'yaml'}`;
    const dump = parsed.get('--dump-jmx');
    if (dump) writeFileSync(dump, source, {mode: 0o600});
    writeFileSync(target, json ? JSON.stringify(result, null, 2) + '\n' : stringifyYaml(result), {mode: 0o600});
    report(`Converted ${input} to ${target}`);
    return 0;
  } catch (error) {
    const message = displayNames(error instanceof Error ? error.message : String(error));
    if (error instanceof ArgumentError) { process.stderr.write(`${usage}\n${kind}: error: ${message}\n`); return 2; }
    process.stdout.write(`Error: ${message}\n`);
    if (log) try { writeFileSync(log, `Error: ${message}\n`, {flag: 'a', mode: 0o600}); } catch { /* The log itself may be unavailable. */ }
    return 1;
  }
}
