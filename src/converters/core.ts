import { readFileSync, writeFileSync } from 'node:fs';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';

type Obj = Record<string, any>;
type Kind = 'jmx2yaml'|'soapui2yaml'|'swagger2yaml';
type Node = Record<string, any>;
const list = (v: any): any[] => v == null ? [] : Array.isArray(v) ? v : [v];
const text = (v: any): string => typeof v === 'string' || typeof v === 'number' ? String(v) : typeof v?.['#text'] === 'string' || typeof v?.['#text'] === 'number' ? String(v['#text']) : '';
function xml(source:string, ordered=false): any {
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw new Error('DTD and entity declarations are not supported');
  const valid=XMLValidator.validate(source); if(valid!==true) throw new Error(`Invalid XML: ${valid.err.msg}`);
  return new XMLParser({ignoreAttributes:false,attributeNamePrefix:'@_',removeNSPrefix:true,preserveOrder:ordered,parseTagValue:false,processEntities:true}).parse(source);
}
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
export function convertSoap(source:string,selector?:string):Obj {
  const doc=xml(source);const root=doc['soapui-project'];if(!root || typeof root!=='object')throw new Error('Expected SoapUI project');
  const interfaces=list(root.interface), requests:Obj[]=[];
  for(const iface of interfaces) for(const resource of list(iface.resource)) for(const method of list(resource.method)) for(const req of list(method.request)) {
    const endpoint=text(req.endpoint)||text(list(iface.endpoints?.endpoint)[0]);const path=String(resource['@_path']??'');
    if(!endpoint)throw new Error('Missing SoapUI endpoint'); const body=text(req.request); if(body)throw new Error('SoapUI interface request bodies are not yet supported');
    requests.push({body:null,method:String(method['@_method']??'GET'),url:endpoint.replace(/\/$/,'')+'/'+path.replace(/^\//,'')});
  }
  const name=String(root['@_name']??'project'), execution:Obj[]=[{concurrency:1,iterations:1,'hold-for':'10s',scenario:name}], scenarios:Obj={[name]:{requests}};
  const props=(node:Obj,prefix=''):Obj=>Object.fromEntries(list(node.properties?.property).map((p:Obj)=>[prefix+text(p.name),text(p.value)]));
  const shared=props(root,'#Project#');
  for(const suite of list(root.testSuite)) for(const testcase of list(suite.testCase)) {
    const caseName=String(testcase['@_name']??'');if(selector!==undefined && selector!==caseName)continue;
    const caseRequests:Obj[]=[], variables:Obj={...shared,...props(suite,'#TestSuite#'),...props(testcase,'#TestCase#')};
    for(const step of list(testcase.testStep)) {
      const type=String(step['@_type']??''), label=String(step['@_name']??''), config=step.config??{};
      if(type==='properties'){Object.assign(variables,props(config));continue;}
      if(type==='httprequest'||type==='restrequest'||type==='request') {
        let request:Obj;
        if(type==='httprequest') {
          request={label,url:text(config.endpoint)}; const method=String(config['@_method']??'GET');if(method!=='GET')request.method=method;
          if(config.request!==undefined)request.body=text(config.request);
          const params=list(config.parameters?.parameter);if(params.length)request.body=Object.fromEntries(params.map((p:Obj)=>[text(p.name),text(p.value)]));
        } else if(type==='restrequest') {
          const iface=interfaces.find(x=>x['@_name']===config['@_service']);const base=text(list(iface?.endpoints?.endpoint)[0])||String(config['@_service']??'');
          request={url:base+String(config['@_resourcePath']??''),label};const method=String(config['@_method']??'GET');if(method!=='GET')request.method=method;
          const params=Object.fromEntries(list(config.restRequest?.parameters?.entry).map((x:Obj)=>[String(x['@_key']),String(x['@_value']??'')]));
          for(const [key,value] of Object.entries(params))if(request.url.includes(`{${key}}`)){request.url=request.url.replace(`{${key}}`,value);delete params[key];}if(Object.keys(params).length)request.body=params;
        } else {
          const iface=interfaces.find(x=>x['@_name']===text(config.interface));const operation=list(iface?.operation).find(x=>x['@_name']===text(config.operation));
          const endpoint=text(list(operation?.call?.endpoint)[0])||text(list(iface?.endpoints?.endpoint)[0]);if(!endpoint)throw new Error('SOAP operation endpoint unavailable');
          request={url:endpoint,label,method:'POST',headers:{'Content-Type':'text/xml; charset=utf-8'}};const body=text(config.request?.request);if(body)request.body=body;
        }
        if(!request.url)throw new Error('SoapUI request endpoint unavailable');
        const detail=type==='restrequest'?config.restRequest??{}:config;
        const assertions=list(detail.assertion).map((a:Obj)=>{const kind=String(a['@_type']??'');if(!['Simple Contains','Simple NotContains'].includes(kind))throw new Error(`Unsupported SoapUI assertion: ${kind}`);return {contains:[text(a.configuration?.token)],subject:'body',regexp:text(a.configuration?.useRegEx)==='true',not:kind==='Simple NotContains'};});if(assertions.length)request.assert=assertions;
        const settings=list(detail.settings?.setting);for(const setting of settings)if(String(setting['@_id']??'').endsWith('@request-headers')) {const headerDoc=xml(text(setting));const entries=headerDoc.entry?list(headerDoc.entry):list(headerDoc['xml-fragment']?.entry);const headers=Object.fromEntries(entries.map((e:Obj)=>[String(e['@_key']),String(e['@_value']??'')]));if(Object.keys(headers).length)request.headers={...request.headers,...headers};}
        caseRequests.push(request);continue;
      }
      if(type==='groovy'||type==='transfer')throw new Error(`Unsupported SoapUI test step: ${type}`);
      throw new Error(`Unsupported SoapUI test step: ${type}`);
    }
    if(!caseRequests.length)continue;const scenario=`${String(suite['@_name']??'suite')}-${caseName}`;scenarios[scenario]={requests:caseRequests,...(Object.keys(variables).length?{variables}:{})};const load=list(testcase.loadTest)[0];if(load){const concurrency=Number(text(load.threadCount)),hold=Number(text(load.testLimit));if(!Number.isSafeInteger(concurrency)||concurrency<1||!Number.isSafeInteger(hold)||hold<0)throw new Error('Invalid SoapUI load test');execution.push({concurrency,'hold-for':hold,scenario});}else execution.push({concurrency:1,scenario});
  }
  return {execution,scenarios};
}

function object(v:unknown,what:string):Obj {if(!v||typeof v!=='object'||Array.isArray(v))throw new Error(`${what} must be an object`);return v as Obj;}
export function convertSwagger(source:string, mode:string, perPath:boolean):Obj {
  const doc=object(parseYaml(source,{maxAliasCount:50}),'Swagger document');if(doc.swagger!=='2.0')throw new Error('Only Swagger 2.0 documents are supported');
  const paths=object(doc.paths,'paths'); const info=object(doc.info,'info');const title=String(info.title??'API').replace(/\s+/g,'-');const scenarios:Obj={},execution:Obj[]=[];const env:Obj={};const scheme=Array.isArray(doc.schemes)&&doc.schemes.length?doc.schemes[0]:'http'; const address=`${scheme}://${doc.host??'HOST'}`;
  for(const [path,value] of Object.entries(paths)) {const group=object(value,'path');
    for(const [method,raw] of Object.entries(group)) {if(method==='parameters')continue;if(!['get','post','put','delete','patch','head','options'].includes(method))throw new Error(`Unsupported path operation: ${method}`);const op=object(raw,'operation');let url=path;const query:[string,string][]=[];const headers:Obj={},form:Obj={};let body:unknown;
      for(const param of [...list(group.parameters),...list(op.parameters)]){let p=object(param,'parameter');if(p.$ref){if(typeof p.$ref!=='string'||!p.$ref.startsWith('#/'))throw new Error('Only local parameter references are supported');let target:unknown=doc;for(const rawPart of p.$ref.slice(2).split('/')){const part=rawPart.replace(/~1/g,'/').replace(/~0/g,'~');if(['__proto__','prototype','constructor'].includes(part))throw new Error('Invalid parameter reference');target=object(target,'reference')[part];}p=object(target,'parameter reference');}if(!p.required)continue;const name=String(p.name??'');if(!name)throw new Error('Parameter name is required');const placeholder=mode==='variables'?`\${${name}}`:mode==='values'?(p.type==='integer'||p.type==='number'?'1':p.type==='boolean'?'true':'some_string'):null;
        if(p.in==='path'){if(placeholder!==null)url=url.replace(`{${name}}`,placeholder);}else if(p.in==='query')query.push([name,placeholder??'None']);else if(p.in==='header')headers[name]=placeholder;else if(p.in==='body'){if(mode==='variables')body='${body}';}else if(p.in==='formData')form[name]=placeholder;else throw new Error(`Unsupported parameter location: ${p.in}`);
      }
      const scenario=perPath?url:title;const request:Obj={};if(method!=='get')request.method=method.toUpperCase();if(op.operationId)request.label=String(op.operationId);if(Object.keys(headers).length)request.headers=headers;if(body!==undefined)request.body=body;else if(Object.keys(form).length)request.body=form;
      request.url=(doc.basePath?'${default-path}':'')+url+(query.length?'?'+query.map(([k,v])=>`${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&'):'');
      if(!scenarios[scenario]){scenarios[scenario]={'default-address':'${default-address}',requests:[]};execution.push({concurrency:1,scenario,'hold-for':'1m'});
        const global=list(doc.security)[0]??{}; for(const securityName of Object.keys(global)){const def=object(doc.securityDefinitions?.[securityName],`security ${securityName}`);if(def.type==='basic'){(scenarios[scenario].headers??={}).Authorization='Basic ${__base64Encode(${auth})}';env.auth='USER:PASSWORD';}else if(def.type==='apiKey' && (def.in??'header')==='header' && def.name){(scenarios[scenario].headers??={})[def.name]=`\${${securityName}}`;env[securityName]='TOKEN';}else if(def.type!=='apiKey')throw new Error(`Unsupported security type: ${def.type}`);}
      }
      if(op.security){for(const securityName of Object.keys(list(op.security)[0]??{})){const def=object(doc.securityDefinitions?.[securityName],`security ${securityName}`);if(def.type==='basic'){(request.headers??={}).Authorization='Basic ${__base64Encode(${auth})}';(scenarios[scenario].variables??={}).auth='USER:PASSWORD';}else if(def.type==='apiKey' && def.in==='query' && def.name){(request.body??={})[def.name]=`\${${securityName}}`; (scenarios[scenario].variables??={})[securityName]='TOKEN';}else if(def.type!=='apiKey')throw new Error(`Unsupported security type: ${def.type}`);}}
      scenarios[scenario].requests.push(request);
    }
  }
  env['default-address']=address;if(doc.basePath)env['default-path']=doc.basePath;return {scenarios,execution,settings:{env}};
}
class ArgumentError extends Error {}
export function runConverter(kind:Kind,argv:string[]):number {
  const usage=`Usage: ${kind} [input file] [options]\n`;
  try {let input:string|undefined,out:string|undefined,log:string|undefined,dump:string|undefined,selector:string|undefined,mode='values',json=false,quiet=false,perPath=false,help=false;
    for(let i=0;i<argv.length;i++){const arg=argv[i];if(arg==='-h'||arg==='--help'){help=true;continue;}if(arg==='-q'||arg==='--quiet'){quiet=true;continue;}if(arg==='-v'||arg==='--verbose')continue;if(arg==='-j'||arg==='--json'){json=true;continue;}if(arg==='--scenarios-from-paths' && kind==='swagger2yaml'){perPath=true;continue;}
      const split=arg.indexOf('=');const key=split<0?arg:arg.slice(0,split);const names:Record<string,string>={'-o':'out','-l':'log',...(kind==='jmx2yaml'?{'-d':'dump','--dump-jmx':'dump'}:{}),...(kind==='soapui2yaml'?{'-t':'selector','--test-case':'selector'}:{}),...(kind==='swagger2yaml'?{'--parameter-interpolation':'mode'}:{}),'--out':'out','--log':'log'};
      const matches=Object.keys(names).filter(k=>k.startsWith('--')&&k.startsWith(key)); const resolved=names[key]??(matches.length===1?names[matches[0]]:undefined);
      if(resolved){const value=split>=0?arg.slice(split+1):argv[++i];if(value===undefined)throw new ArgumentError(`${key} requires a value`);if(resolved==='out')out=value;else if(resolved==='log')log=value;else if(resolved==='dump')dump=value;else if(resolved==='selector')selector=value;else mode=value;continue;}
      if(arg.startsWith('-'))throw new ArgumentError(`unknown option: ${arg}`);if(!input)input=arg;
    }
    if(help||!input){const extra=kind==='jmx2yaml'?'  -d, --dump-jmx PATH\n':kind==='soapui2yaml'?'  -t, --test-case NAME\n':'  --scenarios-from-paths  --parameter-interpolation MODE\n'; process.stdout.write(usage+(help?'  -h, --help  -o, --out  -q, --quiet  -j, --json  -v, --verbose  -l, --log\n'+extra:''));return 0;}
    const source=readFileSync(input,'utf8');if(Buffer.byteLength(source)>16*1024*1024)throw new Error('Input exceeds 16 MiB');
    const warnings: string[] = [];
    let result: Obj;
    try {
      result = kind === 'jmx2yaml' ? convertJmx(source, warnings) :
        kind === 'soapui2yaml' ? convertSoap(source, selector) : convertSwagger(source, mode, perPath);
    } finally {
      for (const warning of new Set(warnings)) process.stderr.write(`Warning: ${warning}\n`);
    }
    const target=out??`${input}.${json?'json':'yaml'}`; if(dump){if(kind!=='jmx2yaml')throw new Error('Dump is only available for JMX');writeFileSync(dump,source,{mode:0o600});}
    writeFileSync(target,json?JSON.stringify(result,null,2)+'\n':stringifyYaml(result),{mode:0o600});const message=`Converted ${input} to ${target}\n`;if(!quiet)process.stdout.write(message);if(log)writeFileSync(log,message,{flag:'a',mode:0o600});return 0;
  }catch(error){const message=error instanceof Error?error.message:String(error);if(error instanceof ArgumentError){process.stderr.write(`${usage}\n${kind}: error: ${message}\n`);return 2;}process.stdout.write(`Error: ${message}\n`);return 1;}
}
