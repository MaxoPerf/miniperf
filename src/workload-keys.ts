import {builtinClass,singleInstanceModules} from './builtin-modules.js';
import {aliasFor, YamlKeyConflict} from './yaml-spelling.js';

type Row = Record<string,unknown>;
type Rule = {
  keys?:string[];
  fields?:Record<string,Rule>;
  values?:Rule;
  items?:Rule;
  byModule?:Record<string,Rule>;
};

// Only descend through MiniPerf grammar positions. Scenario names, headers,
// request payloads, environment variables and plugin options are literal.
const replay=['gatling-groups','data-file','data-file-pattern','data-format','data-format-version','errors-file','phantom-full-log','duplicates'];
const transaction={keys:['force-parent-sample','include-timers']};
const jmeterRequest={
  keys:['body-file','extract-boundary','content-encoding','upload-files'],
  fields:{'upload-files':{items:{keys:['mime-type']}},'extract-boundary':{values:{keys:['match-no','from-variable','default-empty']}}},
};
const controller:Rule={...jmeterRequest,keys:[...transaction.keys,...jmeterRequest.keys]};
const requestList:Rule={items:controller};
// The terminal protocol owns these keys only in its sampler tree. Field
// labels, variable maps and extractor result names are authored data.
const rteConfig:Rule={keys:['terminal-type','connection-timeout']};
const extractor=['match-no','from-variable'];
const extractors:Rule={values:{keys:extractor}};
const rteRequest:Rule={
  keys:[...transaction.keys,'include-scenario','set-variables','rte-action','attention-key','wait-for',
    'extract-cursor-position','extract-field-position','think-time','follow-redirects',
    'extract-regexp','extract-jsonpath','extract-css-jquery','extract-xpath'],
  fields:{
    'wait-for':{fields:{silent:{keys:['stable-time']},text:{keys:['search-area']}}},
    'extract-field-position':{keys:['base-position','field-offset']},
    'extract-regexp':extractors,'extract-jsonpath':extractors,'extract-css-jquery':extractors,
    'extract-xpath':{values:{keys:[...extractor,'validate-xml','ignore-whitespace','use-namespaces','use-tolerant-parser']}},
  },
};
const rteRequests:Rule={items:rteRequest};
const jvmSelectors=['run-items','include-categories','exclude-categories'];
const jvmCompiler=['jar-name','working-dir','additional-classpath','compile-target-java','testClass'];
const scenario:Rule={fields:{requests:requestList,'data-sources':{items:{keys:['variable-names','random-order']}}},keys:[
  ...replay,...jvmSelectors,'test-case','http-defaults','content-encoding','concurrent-pool-size','default-address','follow-redirects','retrieve-resources','think-time','data-sources','data-offset',
  'report-granularity','report-exclude-prefix','additional-args','additional-classpath','console-jar',
  'force-parent-sample','generate-flow-markers','maxoperf-start-variable-names','maxoperf-variables-lifetime',
  'maxoperf-sensitive-variables','maxoperf-auto-wait',
  'retrieve-resources-regex','rte-config','rte-protocol','rte-server','skip-on-failure','store-cache','store-cookie','auto-assert-ok','use-dns-cache-mgr',
]};
const control:Rule={keys:['max-vus','plugins-dir']};
const execution:Rule={
  keys:['hold-for','ramp-up','start-at','scenario-id','scenario-ref','load-source','load-segment','k6-version','live-control','cohort-control',
    ...replay,...jvmSelectors,'results-timeout','wait-for-file','bridge-url','fail-on-error','rc-file','testng-xml'],
  fields:{'live-control':control,'cohort-control':control,scenario},
};
const settings:Rule={keys:['default-executor','artifacts-dir','check-interval','captureErrorBodies',
  'ramp-up-exclude','sample-listeners','bridge-url','plugin-timeout']};
// Module names are registry IDs. Only built-in modules own these options.
// Never descend into plugin configuration or JMeter's properties mapping.
const cacheKeys=['cache-dir','downloads-disabled'];
const cachedTool:Rule={keys:cacheKeys};
const pythonLoad:Rule={keys:[...cacheKeys,'python-path','auto-install']};
const bridge:Rule={keys:['bridge-url','bridge-token','remote-os','orphan-timeout']};
const providerReport:Rule={keys:['send-data','session-id','test-id','upload-artifacts','public-report','master-id','calibration-id','calibration-step-id',
  'report-name','generate-failed-transactions','upload-evidence']};
const cloud={keys:['prepare-only','dump-locations','default-location','data-address',
  'launch-existing-test','test-type','cloud-mode','delete-test-files','dedicated-ips','send-report-email',
  ...providerReport.keys!]};
export function cloudOptions(input:Row):Row {return normalize(input,cloud) as Row;}
const prom={items:{keys:['token-env','max-age']}};
const apm={items:{keys:['query-key-env','max-age','account-id','entity-selector','api-key-env']}};
const monitoring:Rule={keys:['new-relic','server-agent'],fields:{
  prometheus:prom,mimir:prom,loki:prom,datadog:apm,dynatrace:apm,'new-relic':apm,
  influxdb:{items:{keys:['token-env','username-env','password-env']}},
  elasticsearch:{items:{keys:['api-key-env','time-field','group-by']}},
  ssh:{items:{keys:['known-hosts']}},
  criteria:{items:{keys:['max-gap','at-least','at-most']}},
}};
const recorder={keys:['simple-output','smart-output','private-datacenter','start-timeout','recorder','exposure','reveal']};
function placed(names:string[],specific:Record<string,Rule>):Rule {
  return {byModule:Object.fromEntries(names.map(name=>
    [name,{...specific[name],keys:['run-at',...(specific[name]?.keys??[])]}]))};
}
// A stage holds one command or a list. Names under `env` are literal.
const shellTask:Rule={keys:['ignore-failure']};
const shellStage:Rule={...shellTask,items:shellTask};
const shell:Rule={keys:['post-process'],fields:Object.fromEntries(
  ['prepare','startup','check','shutdown','post-process'].map(stage=>[stage,shellStage]))};
const service=placed([...singleInstanceModules.services,'unpacker','pip-install','android-emulator',
  'appium','screenshoter','capturehar','shellexec','passfail'],{proxy2jmx:recorder,monitoring,shellexec:shell});
const finalStats={keys:['summary-labels','test-duration','failed-labels','dump-csv','dump-xml','report-tests','print-stacktrace']};
const reporter=placed([...singleInstanceModules.reporting,'passfail','final-stats','final_stats',
  'junit-xml','maxoperf_aggregate_ldjson'],{maxoperf:providerReport,'influxdb-reporter':{keys:['send-data']},
  'junit-xml':{keys:['data-source']},'final-stats':finalStats,final_stats:finalStats});
function moduleOptions(rule:Rule,input:unknown){
  const module=(input as Row | undefined)?.module;
  return rule.byModule && typeof module==='string' && Object.hasOwn(rule.byModule,module)
    ? rule.byModule[module] : undefined;
}
const modules:Rule={fields:{
  cloud,
  maxoperf:{keys:cloud.keys},
  proxy2jmx:recorder,
  shellexec:{keys:['default-cwd']},
  'remote-pytest':bridge,'remote-selenium':bridge,'remote-jmeter':bridge,'remote-playwright':bridge,'remote-junit':bridge,
  gatling:{keys:['java-home','maven-repository','additional-classpath','miniperf-read-body-files']},
  vegeta:cachedTool,
  k6:{keys:[...cacheKeys,'disable-native-api']},
  jmeter:{keys:[...cacheKeys,'java-path','protocol-handlers']},
  locust:pythonLoad,molotov:pythonLoad,
  mocha:{keys:[...cacheKeys,'caseIsolation']},newman:cachedTool,pytest:{keys:[...cacheKeys,'caseIsolation']},robot:cachedTool,
  playwright:{keys:['caseIsolation']},apiritif:{keys:['caseIsolation','skip-on-failure']},
  selenium:{keys:['caseIsolation','chromeBinary','driverPath','noSandbox','generate-flow-markers','skip-on-failure','firefoxBinary','geckodriverPath','remoteUrl','remoteCapabilities','provider','credentialsRef']},
  junit:{keys:[...jvmCompiler,'consoleJar','junit-version']},testng:{keys:[...jvmCompiler,'testngClasspath','autodetect-xml']},
  nunit:{keys:['testFilter']},xunit:{keys:['testFilter']},
}};
const root:Rule={
  keys:['cli-aliases','included-configs','locations-weighted','install-id','telemetry'],
  fields:{settings,modules,services:{items:service},reporting:{items:reporter},cli:{fields:{linter:{keys:['ignored-warnings','lint-and-exit']}}},execution:{...execution,items:execution},scenarios:{values:scenario}},
};

// Resolve user-chosen IDs once their built-in class is known. Each scope
// inherits only its own rule. Unregistered plugin arguments stay literal.
function grammar(config:Row, previous?:Row):Rule {
  const aliases=new Map<string,string>();
  for(const source of [previous,config]){
    if(!source?.modules || typeof source.modules!=='object')continue;
    for(const [id,entry] of Object.entries(source.modules)){
      const cls=(entry as Row | null)?.class;
      if(typeof cls==='string')aliases.set(id,builtinClass(cls)??'');
    }
  }
  if(!aliases.size)return root;
  function extend(original:Record<string,Rule>={}){
    const rules={...original};
    for(const [id,target] of aliases){
      if(Object.hasOwn(original,target))rules[id]=original[target];
      else delete rules[id];
    }
    return rules;
  }
  return {...root,fields:{...root.fields,modules:{fields:extend(modules.fields)},
    services:{items:{byModule:extend(service.byModule)}},
    reporting:{items:{byModule:extend(reporter.byModule)}}}};
}

function field(rule:Rule,name:string,owner:unknown) {
  const modifier = /^[~^$]/.test(name) ? name[0] : '';
  const key=name.slice(modifier.length);
  const canonical=rule===settings && (key==='masterPublishUrl' || key==='master-publish-url')
    ? 'master_publish_url' : rule.keys?.find(candidate=>aliasFor(candidate)===key) ?? key;
  // Check the owning mapping for file keys and dotted overrides alike.
  if(rule===scenario && (owner as Row | undefined)?.protocol==='rte'){
    if(canonical==='rte-config')return {name:modifier+canonical,next:rteConfig};
    if(canonical==='requests')return {name:modifier+canonical,next:rteRequests};
  }
  if(rule===rteRequest && owner && typeof owner==='object'){
    const branch=(key==='then'||key==='else')&&Object.hasOwn(owner,'if');
    const loop=key==='do'&&['transaction','loop','while','foreach'].some(k=>Object.hasOwn(owner,k));
    if(branch||loop)return {name,next:rteRequests};
  }
  // Keep the public grammar snapshot acyclic.
  const nested=rule===controller && (key==='do' || key==='then' || key==='else' || key==='once');
  const next=nested ? requestList : rule.fields && Object.hasOwn(rule.fields,canonical) ? rule.fields[canonical] : rule.values;
  return {name:modifier+canonical,next};
}

function isController(value:object):boolean {
  return ['transaction','if','loop','while','foreach','once'].some(key=>Object.hasOwn(value,key));
}

function normalize(input:unknown,rule?:Rule,depth=0,base?:unknown):unknown {
  if (!rule || !input || typeof input!=='object') return input;
  if(rule===rteRequest && ++depth>=64)throw Error('Recursive or deeply nested RTE request');
  if(rule===controller){
    if(!isController(input))
      return normalize(input,jmeterRequest,depth,base);
    if(++depth>=64)throw Error('Recursive or deeply nested transaction');
  }
  if (Array.isArray(input)) return rule.items ? input.map((item,i)=>normalize(item,rule.items,depth,Array.isArray(base)?base[i]:undefined)) : input;
  const options=moduleOptions(rule,input);
  if(options)return normalize(input,options);
  // A fragment may inherit its protocol from a preceding document.
  // Normalize before merge so an alternate spelling replaces the same key.
  const owner=(rule===scenario || rule===rteRequest) && base && typeof base==='object'
    ? {...base,...input} : input;
  const names=new Map<string,string>();
  return Object.fromEntries(Object.entries(input).map(([key,value])=>{
    const {name,next}=field(rule,key,owner);
    if (name!==key && Object.hasOwn(input,name)) throw new YamlKeyConflict(name,key);
    const previous=names.get(name);
    if (previous!==undefined) throw new YamlKeyConflict(previous,key);
    names.set(name,key);
    // Only $ lists merge by index. Ordinary lists append and ~ replaces.
    const prior=base && !name.startsWith('~') && (!Array.isArray(value)||name.startsWith('$'))
      ? (base as Row)[name.replace(/^\$/,'')] : undefined;
    return [name,normalize(value,next,depth,prior)];
  }));
}

/** Internal snapshot for exhaustive spelling checks. */
export function workloadGrammar():Rule {return structuredClone(root);}
// Aliases can be declared in a separate config file. Only resolve their
// service and reporter options once the merged module class is known.
export function workloadService<T extends {module:string}>(input:T):T {
  return normalize(input,service) as T;
}
export function workloadReporter<T extends {module:string}>(input:T):T {
  return normalize(input,reporter) as T;
}
// Transaction options are scoped to controller mappings. Request bodies
// and arbitrary nested payloads may use the same keys as literal data.
export function workloadTransaction(input:Row):Row {return normalize(input,transaction) as Row;}
export function workloadJmeterRequest(input:Row):Row {return normalize(input,jmeterRequest) as Row;}
// Assertion options apply only inside a generated JMeter HTTP sampler.
export function workloadJmeterAssertion(input:Row):Row {return normalize(input,{keys:['assume-success']}) as Row;}
export function workloadExecution(input:unknown):unknown {return normalize(input,execution);}
export function workloadKeys(input:Row,previous?:Row):Row {return normalize(input,grammar(input,previous),0,previous) as Row;}

// Resolve dotted overrides before mutating the merged document, including a
// complete mapping supplied as the value. A later override replaces the same
// option even when it uses a different spelling from the file.
export function workloadOverride(path:string[],config:Row) {
  let rule:Rule|undefined=grammar(config);
  let current:unknown=config;
  for (let i=0;rule && i<path.length;i++) {
    if (/^-?\d+$/.test(path[i]) && rule.items) {
      rule=rule.items;
      // Only a known built-in owns these fields. A whole replacement item
      // chooses its own grammar from the incoming module declaration.
      const items=current;
      if(rule.byModule && i+1<path.length && Array.isArray(items))
        rule=moduleOptions(rule,items[Number(path[i])])??rule;
    } else {
      const match=field(rule,path[i],current);
      path[i]=match.name;
      rule=match.next;
    }
    current=current && typeof current==='object' ? (current as Row)[path[i]] : undefined;
    if(rule===controller && i+1<path.length && current && typeof current==='object' && !isController(current))
      rule=jmeterRequest;
  }
  return (value:unknown)=>normalize(value,rule);
}
