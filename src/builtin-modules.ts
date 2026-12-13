// Compatibility aliases identify concrete built-in implementations.
export const builtinClasses:Record<string,string> = {
  "bzt.modules.ab.ApacheBenchmarkExecutor": "ab",
  "bzt.modules.gatling.GatlingExecutor": "gatling",
  "bzt.modules.jmeter.JMeterExecutor": "jmeter",
  "bzt.modules.jmeter.RemoteJmeterExecutor": "remote-jmeter",
  "bzt.modules._locustio.LocustIOExecutor": "locust",
  "bzt.modules._molotov.MolotovExecutor": "molotov",
  "bzt.modules.siege.SiegeExecutor": "siege",
  "bzt.modules.tsung.TsungExecutor": "tsung",
  "bzt.modules.k6.K6Executor": "k6",
  "bzt.modules._selenium.SeleniumExecutor": "selenium",
  "bzt.modules._selenium.RemoteSeleniumExecutor": "remote-selenium",
  "bzt.modules.java.JUnitTester": "junit",
  "bzt.modules.java.RemoteJUnitTester": "remote-junit",
  "bzt.modules.java.TestNGTester": "testng",
  "bzt.modules.javascript.MochaTester": "mocha",
  "bzt.modules.csharp.NUnitExecutor": "nunit",
  "bzt.modules.csharp.XUnitExecutor": "xunit",
  "bzt.modules._pytest.PyTestExecutor": "pytest",
  "bzt.modules._remote_pytest.RemotePyTestExecutor": "remote-pytest",
  "bzt.modules.robot.RobotExecutor": "robot",
  "bzt.modules.javascript.NewmanExecutor": "newman",
  "bzt.modules._apiritif.ApiritifNoseExecutor": "apiritif",
  "bzt.modules.javascript.PlaywrightTester": "playwright",
  "bzt.modules._remote_playwright.RemotePlaywrightExecutor": "remote-playwright",
  "bzt.modules.monitoring.Monitoring": "monitoring",
  "bzt.modules.passfail.PassFailStatus": "passfail",
  "bzt.modules.shellexec.ShellExecutor": "shellexec",
  "bzt.modules.reporting.JUnitXMLReporter": "junit-xml",
  "bzt.modules.services.Unpacker": "unpacker",
  "bzt.modules.services.PipInstaller": "pip-install",
  "bzt.modules.services.InstallChecker": "install-checker",
  "bzt.modules.services.VirtualDisplay": "virtual-display",
  "bzt.modules.services.AndroidEmulatorLoader": "android-emulator",
  "bzt.modules.services.AppiumLoader": "appium",
  "bzt.modules.services.JmeterRampup": "jmx-rampup",
  "bzt.modules.blazemeter.ServiceStubScreenshoter": "screenshoter",
  "bzt.modules.blazemeter.ServiceStubCaptureHAR": "capturehar",
  "bzt.modules.console.ConsoleStatusReporter": "console",
  "bzt.modules.reporting.FinalStatus": "final-stats",
  "bzt.modules.influxdb_reporter.InfluxdbStatusReporter": "influxdb-reporter",
  "bzt.modules.external.ExternalResultsLoader": "external-results-loader",
  "bzt.modules.blazemeter.BlazeMeterUploader": "blazemeter",
  "bzt.modules.blazemeter.CloudProvisioning": "cloud",
  "bzt.modules.provisioning.Local": "local",
  "bzt.modules.proxy2jmx.Proxy2JMX": "proxy2jmx",
  "bzt.modules.aggregator.ConsolidatingAggregator": "consolidator",
  "bzt.modules.functional.FunctionalAggregator": "functional-consolidator"
};

export const jmeterProtocolHandlers: Record<string,string> = {
  http:'bzt.jmx.http.HTTPProtocolHandler',
  rte:'bzt.jmx.rte.RTEProtocolHandler',
  grpc:'bzt.jmx.grpc.GRPCProtocolHandler',
  mqtt:'bzt.jmx.mqtt.MQTTProtocolHandler',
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
  reporting: new Set(['console','influxdb-reporter','blazemeter']),
};
