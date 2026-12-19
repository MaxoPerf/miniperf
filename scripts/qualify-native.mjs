#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { constants } from 'node:fs';
import { affected } from './test-affected.mjs';

// This is an explicit Linux qualification lane, not the full adapter or platform matrix.
const paths = ['MINIPERF_K6_PATH','MINIPERF_JMETER_PATH','MINIPERF_NATIVE_K6_BINARY','MINIPERF_NATIVE_K6_ARCHIVE','MINIPERF_NATIVE_JMETER_ARCHIVE','MINIPERF_NATIVE_JAVA','MINIPERF_INCOMPATIBLE_JAVA_PATH','MINIPERF_JAVA_GOOD_HOME','MINIPERF_JAVA_BAD_HOME','MINIPERF_TEST_PYTEST','MINIPERF_TEST_APIRITIF_PYTEST','MINIPERF_TEST_PLAYWRIGHT','MINIPERF_TEST_MOCHA','MINIPERF_TEST_NEWMAN','MINIPERF_TEST_ROBOT','MINIPERF_TEST_DOTNET','MINIPERF_TEST_NUGET_PACKAGES'];
if (process.arch === 'x64') paths.push('MINIPERF_TEST_SELENIUM_PYTEST','MINIPERF_TEST_SELENIUM_PYTHON','MINIPERF_TEST_WDIO','MINIPERF_TEST_WDIO_NODE_MODULES','MINIPERF_TEST_CHROMEDRIVER','MINIPERF_TEST_CHROME');
paths.push('MINIPERF_REAL_BRIDGE_PYTHON','MINIPERF_TEST_JAVA','MINIPERF_TEST_FIREFOX','MINIPERF_TEST_GECKODRIVER');
const lanes = [
  {file:'test/import-apiritif.test.mjs',pattern:'^imports real Apiritif',min:1},
  {file:'test/dotnet-results-parity.test.mjs',min:4},
  {file:'test/mocha-parity.test.mjs',min:6},
  {file:'test/newman-parity.test.mjs',min:2},
  {file:'test/jmeter-import-parity.test.mjs',min:2},
  {file:'test/replay-k6-json.test.mjs',pattern:'^(native k6 JSON|the CSV of a live k6 run)',min:2},
  {file:'test/playwright-parity.test.mjs',min:5},
  {file:'test/robot-parity.test.mjs',min:4},
  {file:'test/influx-parity.test.mjs',min:4},
  {file:'test/jmx-rampup-parity.test.mjs',min:3},
  {file:'test/mocha-case-cohort.test.mjs',min:4},
  {file:'test/functional-cohort.test.mjs',min:4},
  {file:'test/import-mocha.test.mjs',pattern:'^real Mocha whole-suite',min:1},
  {file:'test/import-robot.test.mjs',pattern:'^real Robot schema',min:1},
  {file:'test/functional-native.test.mjs',pattern:'^native (JUnit|TestNG)',min:2,supportedJdk:true},
  {file:'test/remote-streaming.test.mjs',pattern:'^Jupiter executes',min:1,supportedJdk:true},
  {file:'test/java-archive.test.mjs',min:16,supportedJdk:true},
  {file:'test/junit-source.test.mjs',min:4,supportedJdk:true},
  {file:'test/junit-docs.test.mjs',min:1,supportedJdk:true},
  {file:'test/import-live-parity.test.mjs',min:6,supportedJdk:true},
  {file:'test/selenium-dispatch.test.mjs',min:8,supportedJdk:true},
  {file:'test/testng-source.test.mjs',min:5},
  {file:'test/import-testng.test.mjs',pattern:'^real TestNG listener',min:1,supportedJdk:true},
  {file:'test/native-tools.test.mjs',min:3},
  {file:'test/native-vegeta-tools.test.mjs',min:3},
  {file:'test/vegeta-prewarm.test.mjs',min:1},
  {file:'test/final-stats-tiers.test.mjs',min:4},
  {file:'test/install-aliases.test.mjs',min:5},
  {file:'test/functional-prewarm.test.mjs',min:4},
  {file:'test/cloud-assets.test.mjs',pattern:'^cloud upload hands native JMeter',min:2},
  {file:'test/converter-native-reentry.test.mjs',min:2},
  {file:'test/load.test.mjs',pattern:'^(k6 |jmeter |JMeter |aborting a running k6|generated k6|native execution receives configured|captured native failure|concurrent generated k6|native k6 capture|CLI process delivers generated k6|interrupting a generated k6)',min:19},
  // The Gatling and Locust cases run in their own JVM and Python profiles.
  {file:'test/compat-correlated-http.test.mjs',pattern:'^(jmeter correlates|unsupported correlated YAML)',min:2},
  {file:'test/compat-jmeter-native-plan.test.mjs',min:3,supportedJdk:true},
  {file:'test/jmeter-response-assertions.test.mjs',min:4},
  {file:'test/soapui-expansion.test.mjs',min:4},
  {file:'test/jmeter-http-body.test.mjs',min:4},
  {file:'test/jmeter-http-defaults.test.mjs',min:3},
  {file:'test/jmeter-transaction-urls.test.mjs',min:1},
  {file:'test/jmeter-converted-extractors.test.mjs',min:4},
  {file:'test/jmeter-markup-extractors.test.mjs',min:2},
  {file:'test/compat-k6-arguments.test.mjs',min:1},
  {file:'test/compat-k6-results.test.mjs',min:2},
  {file:'test/jmeter-portable-load.test.mjs',min:5},
  {file:'test/jmeter-baseline.test.mjs',min:3},
  {file:'test/jmeter-prewarm.test.mjs',min:2},
  {file:'test/jmeter-throughput.test.mjs',min:2},
  {file:'test/jmeter-distributed.test.mjs',min:3},
  {file:'test/jmeter-rte.test.mjs',pattern:'^native JMeter RTE',min:3},
  {file:'test/jmeter-grpc.test.mjs',pattern:'^native JMeter gRPC',min:2},
  {file:'test/jmeter-class-alias.test.mjs',min:5},
  {file:'test/replay-jmeter-evidence.test.mjs',min:7},
  {file:'test/jmeter-csv-cli.test.mjs',pattern:'^generated JMeter CSV ',min:5},
  {file:'test/jmeter-mqtt.test.mjs',pattern:'^native JMeter MQTT',min:1},
  {file:'test/load-jmeter-cli.test.mjs',min:2},
  {file:'test/load-k6-control.test.mjs',min:2},
  {file:'test/k6-capture-policy.test.mjs',min:1},
  {file:'test/k6-managed-exit.test.mjs',min:2},
  {file:'test/api-portable-k6.test.mjs',min:6},
  {file:'test/k6-native-shortcuts.test.mjs',min:5},
  {file:'test/k6-yaml-requests.test.mjs',min:3},
  {file:'test/k6-results.test.mjs',min:3},
  // arm64 has no pinned Chrome.
  // Require only the expected browser skips on arm64, two executor cases and one gap case.
  {file:'test/k6-native-executors.test.mjs',min:process.arch === 'x64' ? 14 : 12,skips:process.arch === 'x64' ? 0 : 2},
  {file:'test/k6-gaps.test.mjs',min:process.arch === 'x64' ? 28 : 27,skips:process.arch === 'x64' ? 0 : 1},
  {file:'test/mixed-final-native.test.mjs',min:2},
  {file:'test/jmeter-vegeta-tiers.test.mjs',min:1},
  // Engine x scenario matrix; Locust and Gatling rows run in the native-load workflow.
  {file:'test/native-engine-matrix.test.mjs',pattern:'^matrix (k6|jmeter|vegeta)( authored)? x',min:30},
  {file:'test/mixed-journey-native.test.mjs',min:3},
  {file:'test/mixed-native-cli.test.mjs',min:1},
  {file:'test/jmeter-url-profile.test.mjs',min:2},
  {file:'test/newman-evidence.test.mjs',min:7},
  {file:'test/robot-keywords.test.mjs',pattern:'^native Robot',min:1},
  {file:'test/robot-options.test.mjs',pattern:'^native Robot',min:1},
  {file:'test/robot-iterations.test.mjs',pattern:'^native Robot',min:2},
  {file:'test/functional-pytest.test.mjs',min:11},
  {file:'test/service-influx.test.mjs',min:7},
  {file:'test/pytest-options.test.mjs',min:3},
  {file:'test/remote-streaming.test.mjs',pattern:'^(remote pytest xdist|remote pytest case metrics|bridge byte cursor|live native bridge (pytest|playwright)|remote Playwright reconciles)',min:7},
  ...(process.arch === 'x64' ? [{file:'test/remote-streaming.test.mjs',pattern:'^live native bridge selenium',min:1}] : []),
  {file:'test/remote-streaming.test.mjs',pattern:'^(a peer that delivers|native JMeter streams)',min:2},
  ...(process.arch === 'x64' ? [{file:'test/remote-streaming.test.mjs',pattern:'^bridge matrix (remote-jmeter|remote-pytest|remote-selenium|remote-playwright)',min:8}] : []),
  {file:'test/remote-streaming.test.mjs',pattern:'^bridge matrix remote-junit',min:2,supportedJdk:true},
  {file:'test/remote-recovery.test.mjs',min:11},
  {file:'test/remote-orphan.test.mjs',min:3},
  {file:'test/apiritif-capture.test.mjs',min:4},
  {file:'test/apiritif-sessions.test.mjs',min:5},
  {file:'test/apiritif-assertions.test.mjs',min:6},
  {file:'test/apiritif-expressions.test.mjs',min:3},
  {file:'test/python-browser-case-cohort.test.mjs',pattern:process.arch === 'x64' ? undefined : '^(apiritif |authored Apiritif |admission rejects)',min:process.arch === 'x64' ? 7 : 4},
  {file:'test/functional-playwright.test.mjs',min:3},
  {file:'test/playwright-options.test.mjs',min:4},
  {file:'test/playwright-reporting.test.mjs',min:2},
  {file:'test/playwright-metrics.test.mjs',min:4},
  {file:'test/playwright-case-cohort.test.mjs',min:5},
  // arm64 has no pinned Chrome, so the two WDIO lifecycle cases report themselves skipped there.
  {file:'test/functional-lifecycle-native.test.mjs',min:process.arch === 'x64' ? 11 : 9,skips:process.arch === 'x64' ? 0 : 2,supportedJdk:true},
  {file:'test/dotnet-control.test.mjs',min:3},
  {file:'test/dotnet-load.test.mjs',pattern:'^native scheduled',min:2},
  {file:'test/functional-native.test.mjs',pattern:'^native (Mocha|Newman|Robot|NUnit|xUnit)',min:5},
  // The published examples skip in `npm test` without these runtimes. This lane runs them without skips.
  {file:'examples/engines/jvm-junit/verify.test.mjs',min:1,supportedJdk:true},
  {file:'examples/engines/python-pytest/verify.test.mjs',min:2},
];
if (process.arch === 'x64') lanes.push(
  {file:'test/mixed-worker-drain.test.mjs',min:1},
  {file:'test/selenium-flow-actions.test.mjs',min:5},
  {file:'test/import-selenium.test.mjs',pattern:'^generated Selenium report imports',min:1},
  {file:'test/mcp-local-operator.test.mjs',min:9},
  {file:'test/functional-native.test.mjs',pattern:'^native (Selenium|WDIO)',min:2},
  // Includes the failed-exchange capture through a real generated Selenium run.
  {file:'test/functional-native.test.mjs',pattern:'^generated Selenium',min:3},
  {file:'test/wdio-assertion.test.mjs',min:2},
  {file:'test/selenium-local-journey.test.mjs',min:3},
  {file:'test/selenium-variable-actions.test.mjs',min:3},
  {file:'test/journey-managed-http-evidence.test.mjs',min:6},
  {file:'test/selenium-transactions.test.mjs',min:2},
  {file:'test/selenium-markers.test.mjs',min:4},
  {file:'test/selenium-feeders.test.mjs',min:2},
  {file:'test/selenium-native-fallback.test.mjs',min:3},
  {file:'test/selenium-screenshot.test.mjs',min:3},
  {file:'test/selenium-docs.test.mjs',min:1},
  {file:'test/selenium-shadow.test.mjs',min:2},
  {file:'test/selenium-patch-values.test.mjs',min:2},
  {file:'test/selenium-publisher.test.mjs',min:2},
  {file:'test/evidence-concurrent-native.test.mjs',min:1},
);
try {
  if (process.platform !== 'linux' || !['x64','arm64'].includes(process.arch)) throw new Error('Native qualification currently supports Linux x64 and arm64 profiles only');
  for(const name of paths) {
    const path=process.env[name]; if(!path) throw new Error(`Required native qualification variable ${name} is missing`);
    await access(path, name.endsWith('_ARCHIVE') || name.endsWith('_PACKAGES') || name.endsWith('_HOME') ? constants.R_OK : constants.X_OK);
    if((name.endsWith('_PACKAGES') || name.endsWith('_NODE_MODULES') || name.endsWith('_HOME')) && !(await stat(path)).isDirectory()) throw new Error(`${name} must be a directory`);
  }
  for (const name of ['MINIPERF_TEST_ECJ_JAR','MINIPERF_TEST_JUNIT_JAR','MINIPERF_TEST_TESTNG_CP','MINIPERF_TEST_SELENIUM_JAVA_CP']) {
    if (!process.env[name]) throw new Error(`Required native qualification variable ${name} is missing`);
    for (const jar of process.env[name].split(':')) {
      if (!(await stat(jar)).isFile()) throw new Error(`${name} must contain readable JAR files`);
      await access(jar, constants.R_OK);
    }
  }
  if (!process.env.NODE_PATH) throw new Error('NODE_PATH must point to the installed Playwright dependencies');
  const probes=[
    ['MINIPERF_TEST_FIREFOX',['--version'],/Mozilla Firefox 162\.0\s*$/m], ['MINIPERF_TEST_GECKODRIVER',['--version'],/^geckodriver 0\.37\.1\b/m],
    ['MINIPERF_K6_PATH',['version'],/k6 v0\.54\.0\b/], ['MINIPERF_NATIVE_K6_BINARY',['version'],/k6 v0\.54\.0\b/], ['MINIPERF_JMETER_PATH',['--version'],/\b5\.6\.3\b/],
    ['MINIPERF_NATIVE_JAVA',['-version'],/\b17\.0\.13\b/], ['MINIPERF_INCOMPATIBLE_JAVA_PATH',['-version'],/\b25\.0\.1\b/], ['MINIPERF_TEST_PYTEST',['--version'],/pytest 8\.3\.4\b/],
    ['MINIPERF_TEST_PLAYWRIGHT',['--version'],/\b1\.50\.1\b/], ['MINIPERF_TEST_MOCHA',['--version'],/\b11\.1\.0\b/],
    ['MINIPERF_TEST_NEWMAN',['--version'],/\b6\.2\.1\b/], ['MINIPERF_TEST_ROBOT',['--version'],/Robot Framework 7\.2\.2\b/],
    ['MINIPERF_TEST_DOTNET',['--version'],/\b8\.0\.406\b/],
  ];
  if(process.arch==='x64') probes.push(
    ['MINIPERF_TEST_CHROME',['--version'],/\b131\.0\.6778\.204\b/], ['MINIPERF_TEST_CHROMEDRIVER',['--version'],/\b131\.0\.6778\.204\b/],
    ['MINIPERF_TEST_WDIO',['--version'],/\b9\.32\.0\b/], ['MINIPERF_TEST_SELENIUM_PYTHON',['-c','import selenium;print(selenium.__version__)'],/^4\.37\.0\s*$/m],
  );
  for(const [name,args,expected] of probes) {
    const result=spawnSync(process.env[name],args,{env:process.env,encoding:'utf8',timeout:20000,maxBuffer:65536});
    const acceptedExit=result.status===0 || (name==='MINIPERF_TEST_ROBOT' && result.status===251);
    if(result.error || !acceptedExit || !expected.test(`${result.stdout}\n${result.stderr}`)) throw new Error(`Native version check failed for ${name}`);
    console.log(`Verified ${name}`);
  }
  const archivePins=[['MINIPERF_NATIVE_K6_ARCHIVE',process.arch==='x64'?'c7f03434854f837b6790ee81572e4b0f955241974c79a43cbb9f8d0fef069589':'6be08e8578af0ca79ce7d5f8f6e1adb4cae080d6752a342295260fe246655b1f'],['MINIPERF_NATIVE_JMETER_ARCHIVE','f68efc17fe060f698c48a6abe2599a933927486bda2924dbe14c74895318ddde']];
  for(const [name,expected] of archivePins) { const hash=createHash('sha256'); for await(const chunk of createReadStream(process.env[name]))hash.update(chunk); if(hash.digest('hex')!==expected)throw new Error(`Native archive digest mismatch for ${name}`); }
  // The opaque sampler fixture compiles and packages Java. Do not pick up
  // the incompatible runtime that CI also installs for negative tests.
  const jdk = process.env.MINIPERF_JAVA_GOOD_HOME;
  const jdkEnv = {...process.env, JAVA_HOME:jdk, PATH:jdk+'/bin:'+process.env.PATH};
  const isAffected = affected();
  let totalPassed=0, totalSkipped=0;
  for(const lane of lanes) {
    if(!isAffected(lane.file)) { console.log(`Not affected, not run: ${lane.file}`); continue; }
    const args=['--test','--test-concurrency=1',...(lane.pattern?['--test-name-pattern',lane.pattern]:[]),lane.file];
    const result=spawnSync(process.execPath,args,{env:lane.supportedJdk ? jdkEnv : process.env,encoding:'utf8',timeout:300000,maxBuffer:20*1024*1024});
    process.stdout.write(result.stdout ?? ''); process.stderr.write(result.stderr ?? '');
    const passed=Number(/^# pass (\d+)$/m.exec(result.stdout ?? '')?.[1] ?? -1);
    const skipped=Number(/^# skipped (\d+)$/m.exec(result.stdout ?? '')?.[1] ?? -1);
    if(result.error || result.status!==0 || skipped!==(lane.skips ?? 0) || passed<lane.min) throw new Error(`Native lane ${lane.file} failed, skipped required tests, or ran fewer than ${lane.min} cases`);
    totalPassed += passed;
    totalSkipped += skipped;
  }
  console.log(`Affected native qualification lanes — ${totalPassed} passed, ${totalSkipped} allowed skips`);
} catch(error) {console.error(error instanceof Error?error.message:String(error)); process.exitCode=1;}
