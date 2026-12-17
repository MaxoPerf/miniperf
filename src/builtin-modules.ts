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
