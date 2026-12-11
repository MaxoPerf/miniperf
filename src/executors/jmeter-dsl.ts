import { durationMs, mapping } from '../plan.js';
import { parseHttpRequest } from './load/http-requests.js';

type Obj = Record<string, unknown>;
export const escapeJmx = (s: string) => s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;');
const prop = (name: string, value: string | number) => `<stringProp name="${name}">${escapeJmx(String(value))}</stringProp>`;
const bool = (name: string, value: boolean) => `<boolProp name="${name}">${value}</boolProp>`;

function element(type: string, gui: string, label: string, properties: string, children = ''): string {
  return `<${type} guiclass="${gui}" testclass="${type}" testname="${escapeJmx(label)}" enabled="true">${properties}</${type}><hashTree>${children}</hashTree>`;
}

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

function matchNumber(value: unknown, fallback: number): number | string {
  if (value === undefined) return fallback;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= -1) return value;
  if (typeof value === 'string' && /^(?:-1|\d+|\$\{[\w.-]+\})$/.test(value)) return value;
  throw new Error('Invalid extractor match-no');
}

function extractors(raw: unknown, kind: 'regexp' | 'jsonpath'): string {
  const subjects: Record<string,string> = {body:'body', headers:'true', 'http-code':'code', url:'URL'};
  return Object.entries(mapping(raw, `extract-${kind}`)).map(([name,value]) => {
    const cfg: Obj = typeof value === 'string' ? {[kind]:value} : mapping(value, `extract-${kind}.${name}`);
    only(cfg, [kind,'match-no','default','scope','from-variable',...(kind==='regexp' ? ['subject','template'] : ['concat'])], `extract-${kind}`);
    const expression = text(cfg[kind], kind);
    const fallback = cfg.default ?? 'NOT_FOUND';
    if (typeof fallback !== 'string') throw new Error('Extractor default must be a string');
    const scope = cfg.scope;
    if (scope !== undefined && !['parent','children','all','variable'].includes(String(scope))) throw new Error('Invalid extractor scope');
    if (cfg['from-variable'] !== undefined && scope !== 'variable') throw new Error('from-variable requires variable scope');
    const scopeProps = (scope === undefined ? '' : prop('Sample.scope',String(scope)))
      + (scope === 'variable' ? prop('Scope.variable',text(cfg['from-variable'],'from-variable')) : '');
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

export function jmeterRequestTree(scenario: Obj): string {
  only(scenario,['requests','default-address','headers','force-parent-sample','think-time','follow-redirects'],'generated scenario');
  if (!Array.isArray(scenario.requests) || !scenario.requests.length) throw new Error('Generated scenario requires requests');
  const parseRequest = parseHttpRequest(scenario);
  const parentSamples = flag(scenario['force-parent-sample'],false,'force-parent-sample');
  const followRedirects = flag(scenario['follow-redirects'],true,'follow-redirects');

  function sampler(input: Obj, index: number): string {
    const {['extract-regexp']:regex, ['extract-jsonpath']:json, ['follow-redirects']:redirects, ['think-time']:think, ...leaf} = input;
    const raw = text(leaf.url,'Request URL');
    // URL resolves relative paths and escapes braces. Keep JMeter expressions intact until sampler execution.
    let marker = 'miniperfvariable';
    while ((raw + String(scenario['default-address'] ?? '')).toLowerCase().includes(marker)) marker += 'x';
    const variables: string[] = [];
    const masked = raw.replace(/\$\{[^{}]+\}/g, value => `${marker}${variables.push(value)-1}z`);
    const request = parseRequest({...leaf, url:masked, label:leaf.label === undefined ? raw : leaf.label}, index);
    const url = new URL(request.url);
    const restore = (value:string) => value.replace(new RegExp(marker+'(\\d+)z','g'), (_,i:string) => variables[Number(i)]!);
    const arg = request.body === undefined ? '' : `<elementProp name="" elementType="HTTPArgument">${bool('HTTPArgument.always_encode',false)}${prop('Argument.value',request.body)}${prop('Argument.metadata','=')}</elementProp>`;
    const props = `<elementProp name="HTTPsampler.Arguments" elementType="Arguments"><collectionProp name="Arguments.arguments">${arg}</collectionProp></elementProp>`
      + (request.body === undefined ? '' : bool('HTTPSampler.postBodyRaw',true))
      + prop('HTTPSampler.domain',restore(url.hostname)) + prop('HTTPSampler.port',url.port) + prop('HTTPSampler.protocol',url.protocol.slice(0,-1))
      + prop('HTTPSampler.path',restore(url.pathname + url.search)) + prop('HTTPSampler.method',request.method)
      + bool('HTTPSampler.follow_redirects',flag(redirects,followRedirects,'follow-redirects')) + bool('HTTPSampler.use_keepalive',true);
    const headers = Object.entries(request.headers).map(([name,value]) =>
      `<elementProp name="" elementType="Header">${prop('Header.name',name)}${prop('Header.value',value)}</elementProp>`).join('');
    const delay = Math.floor(durationMs(think ?? scenario['think-time']));
    const children = (headers ? element('HeaderManager','HeaderPanel','Headers',`<collectionProp name="HeaderManager.headers">${headers}</collectionProp>`) : '')
      + (delay ? element('ConstantTimer','ConstantTimerGui','Think-Time',prop('ConstantTimer.delay',delay)) : '')
      + extractors(regex,'regexp') + extractors(json,'jsonpath');
    return element('HTTPSamplerProxy','HttpTestSampleGui',request.label,props,children);
  }

  function compile(list: unknown, name: string): string {
    if (!Array.isArray(list)) throw new Error(`${name} must be a list of requests`);
    return list.map((item, index) => {
      const request: Obj = typeof item === 'string' ? {url:item} : mapping(item,`${name}[${index}]`);
      if ('transaction' in request) {
        only(request,['transaction','do','include-timers','force-parent-sample'],'transaction');
        const properties = bool('TransactionController.parent',flag(request['force-parent-sample'],parentSamples,'force-parent-sample'))
          + bool('TransactionController.includeTimers',flag(request['include-timers'],false,'include-timers'));
        return element('TransactionController','TransactionControllerGui',text(request.transaction,'transaction'),properties,compile(request.do,'transaction.do'));
      }
      if ('if' in request) {
        only(request,['if','then','else'],'if');
        const condition = typeof request.if === 'boolean' ? String(request.if) : text(request.if,'if');
        const branch = (expression:string, children:string) => element('IfController','IfControllerPanel','If Controller',prop('IfController.condition',expression),children);
        const otherwise = request.else === undefined ? '' : compile(request.else,'if.else');
        return branch(condition,compile(request.then,'if.then')) + (otherwise ? branch(`!(${condition})`,otherwise) : '');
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
  return compile(scenario.requests,'requests');
}
