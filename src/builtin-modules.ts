// Existing files name built-in implementations by class: `<vendor>.modules.<…>.<SimpleName>`.
export const builtinClassNames:Readonly<Record<string,string>> = {
  ApacheBenchmarkExecutor:'ab',
  GatlingExecutor:'gatling',
  JMeterExecutor:'jmeter',
  RemoteJmeterExecutor:'remote-jmeter',
  LocustIOExecutor:'locust',
  MolotovExecutor:'molotov',
  SiegeExecutor:'siege',
  TsungExecutor:'tsung',
  K6Executor:'k6',
  SeleniumExecutor:'selenium',
  RemoteSeleniumExecutor:'remote-selenium',
  JUnitTester:'junit',
  RemoteJUnitTester:'remote-junit',
  TestNGTester:'testng',
  MochaTester:'mocha',
  NUnitExecutor:'nunit',
  XUnitExecutor:'xunit',
  PyTestExecutor:'pytest',
  RemotePyTestExecutor:'remote-pytest',
  RobotExecutor:'robot',
  NewmanExecutor:'newman',
  ApiritifNoseExecutor:'apiritif',
  PlaywrightTester:'playwright',
  RemotePlaywrightExecutor:'remote-playwright',
  Monitoring:'monitoring',
  PassFailStatus:'passfail',
  ShellExecutor:'shellexec',
  JUnitXMLReporter:'junit-xml',
  Unpacker:'unpacker',
  PipInstaller:'pip-install',
  InstallChecker:'install-checker',
  VirtualDisplay:'virtual-display',
  AndroidEmulatorLoader:'android-emulator',
  AppiumLoader:'appium',
  JmeterRampup:'jmx-rampup',
  Proxy2JMX:'proxy2jmx',
  ServiceStubScreenshoter:'screenshoter',
  ServiceStubCaptureHAR:'capturehar',
  ConsoleStatusReporter:'console',
  FinalStatus:'final-stats',
  InfluxdbStatusReporter:'influxdb-reporter',
  ExternalResultsLoader:'external-results-loader',
  MaxoPerfUploader:'maxoperf',
  CloudProvisioning:'cloud',
  Local:'local',
  ConsolidatingAggregator:'consolidator',
  FunctionalAggregator:'functional-consolidator'
};

/** The built-in a class reference identifies, whatever vendor prefix it carries. */
export function builtinClass(reference:string):string|undefined {
  const name=/^\w+\.modules\.(?:\w+\.)*(\w+)$/.exec(reference)?.[1];
  if(!name) return undefined;
  if(Object.hasOwn(builtinClassNames,name)) return builtinClassNames[name];
  return name.endsWith('Uploader') ? 'maxoperf' : undefined;
}

// Handler class names, matched by simple name so any package prefix works.
export const jmeterProtocolHandlers: Record<string,string> = {
  http:'HTTPProtocolHandler',
  rte:'RTEProtocolHandler',
  grpc:'GRPCProtocolHandler',
  mqtt:'MQTTProtocolHandler',
};

export const defaultJmeterProperties: Record<string,string> = {
  'jmeter.save.saveservice.autoflush':'true',
  'jmeter.save.saveservice.connect_time':'true',
  'jmeterengine.force.system.exit':'true',
  'summariser.name':'',
};

// These built-ins use one lifecycle instance per configured alias and role.
export const singleInstanceModules = {
  services: new Set(['install-checker','virtual-display','jmx-rampup','monitoring','proxy2jmx']),
  reporting: new Set(['console','influxdb-reporter','maxoperf']),
};

/** Built-in executors by adapter family. The session picks per-family settings by these ids. */
export const executorGroups = {
  load:['k6','jmeter','molotov','locust'],
  functional:['pytest','playwright','mocha','newman','robot','junit','testng','nunit','xunit','selenium','apiritif','wdio'],
  classic:['ab','gatling','siege','vegeta','tsung','grinder','external'],
  replay:['external-results-loader'],
  remote:['remote-jmeter','remote-junit','remote-pytest','remote-selenium','remote-playwright'],
} as const;

/** Every part of the built-in `miniperf` plugin, by contribution kind. */
export const builtinIds = {
  executors:Object.values(executorGroups).flat(),
  services:['proxy2jmx','jmx-rampup','unpacker','pip-install','virtual-display','android-emulator','appium',
    'screenshoter','capturehar','shellexec','monitoring','install-checker','passfail'],
  reporters:['influxdb-reporter','final-stats','final_stats','junit-xml','console','maxoperf'],
  aggregators:['consolidator','functional-consolidator'],
  provisioners:['local','cloud','maxoperf'],
  monitorSources:['prometheus','mimir','loki','elasticsearch','influxdb','datadog','dynatrace','new-relic','command','ssh'],
} as const;

const fullNames = new Map<string,string>(Object.values(builtinIds).flat().map(name=>['miniperf:'+name,name]));
/** `miniperf:NAME` of a built-in part is `NAME`. Anything else is returned unchanged. */
export function bareName<T>(value:T):T|string {
  return typeof value==='string' ? fullNames.get(value) ?? value : value;
}
/** A `modules` key with its merge modifier, if it has one. */
export function bareKey(key:string):string {
  const modifier=/^[~^$]/.test(key) ? key[0] : '';
  return modifier+bareName(key.slice(modifier.length));
}

type Row = Record<string,unknown>;
const isRow=(value:unknown):value is Row=>typeof value==='object' && value!==null && !Array.isArray(value);
const list=(value:unknown):unknown[]=>Array.isArray(value) ? value : value===undefined ? [] : [value];

/** Rewrites `miniperf:NAME` to `NAME` in executor, default-executor, reader, provisioning, service, reporter,
 *  aggregator, sample listener, module and monitor-source positions. Changes nothing else and can run twice.
 *  Returns whether a name changed. */
export function canonicalNames(config:Row):boolean {
  let changed=false;
  const rename=(owner:unknown,...fields:string[])=>{
    if(!isRow(owner)) return;
    for(const field of fields){
      const next=bareName(owner[field]);
      if(next!==owner[field]){owner[field]=next;changed=true;}
    }
  };
  const items=(value:unknown)=>{
    if(Array.isArray(value)) value.forEach((item,i)=>{const next=bareName(item);if(next!==item){value[i]=next;changed=true;}});
  };
  /** Keys renamed in place of the owner's mapping. Two names for one entry are refused, never dropped. */
  const keys=(owner:unknown,field:string,path:string,kind:string)=>{
    if(!isRow(owner) || !isRow(owner[field])) return;
    const source=owner[field] as Row;
    const names=Object.keys(source);
    if(names.every(name=>bareKey(name)===name)) return;
    for(const name of names){
      const bare=bareKey(name);
      if(bare!==name && Object.hasOwn(source,bare)) throw new Error(`${path}.${bare} and ${path}.${name} name the same ${kind}. Keep one.`);
    }
    owner[field]=Object.fromEntries(Object.entries(source).map(([name,value])=>[bareKey(name),value]));
    changed=true;
  };
  keys(config,'modules','modules','module');
  const modules=isRow(config.modules) ? config.modules : {};
  rename(config,'provisioning');
  rename(config.settings,'default-executor','aggregator');
  if(isRow(config.settings)) items(config.settings['sample-listeners']);
  for(const row of list(config.execution)){
    if(!isRow(row)) continue;
    rename(row,'executor','reader');
    rename(row.scenario,'reader');
    // Load values can be given per provider.
    for(const field of ['concurrency','throughput']) keys(row,field,field,'provider');
  }
  if(isRow(config.scenarios)) for(const scenario of Object.values(config.scenarios)) rename(scenario,'reader');
  for(const section of ['services','reporting']){
    const entries=config[section];
    if(!Array.isArray(entries)) continue;
    items(entries);
    for(const [index,item] of entries.entries()){
      rename(item,'module','run-at');
      if(!isRow(item) || typeof item.module!=='string') continue;
      const entry=modules[item.module];
      const cls=isRow(entry) && typeof entry.class==='string' ? entry.class : item.module;
      if((builtinClass(cls) ?? cls)!=='monitoring') continue;
      const holder={item};
      keys(holder,'item','monitoring','source');
      entries[index]=holder.item;
    }
  }
  return changed;
}
