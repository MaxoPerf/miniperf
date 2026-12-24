import {test} from 'node:test';
import assert from 'node:assert/strict';
import {workloadGrammar,workloadKeys} from '../dist/workload-keys.js';
import {aliasFor} from '../dist/yaml-spelling.js';
import {areas} from '../scripts/features.mjs';

// Every grammar position, as a function that wraps a mapping into a whole workload at that position.
function positions(rule,wrap=value=>value,path='',out=[]){
  if(!rule)return out;
  if(rule.keys)for(const key of rule.keys)out.push({path,key,wrap});
  for(const [name,child] of Object.entries(rule.fields??{}))
    positions(child,value=>wrap({[name]:value}),path+'/'+name,out);
  if(rule.values)positions(rule.values,value=>wrap({chosen:value}),path+'/*',out);
  if(rule.items){
    // Request options of a controller apply only when the item is one.
    const controller=rule.items.keys?.includes('include-timers');
    positions(rule.items,value=>wrap([controller?{transaction:'t',...value}:value]),path+'/[]',out);
  }
  for(const [module,child] of Object.entries(rule.byModule??{}))
    positions(child,value=>wrap({module,...value}),path+'/'+module,out);
  return out;
}

// feature: workloadKeys/account-id workloadKeys/additional-args workloadKeys/additional-classpath workloadKeys/api-key-env workloadKeys/apiritif workloadKeys/artifacts-dir workloadKeys/at-least workloadKeys/at-most workloadKeys/auto-assert-ok workloadKeys/auto-install workloadKeys/autodetect-xml workloadKeys/body-file workloadKeys/bridge-token workloadKeys/bridge-url workloadKeys/cache-dir workloadKeys/calibration-id workloadKeys/calibration-step-id workloadKeys/captureErrorBodies workloadKeys/caseIsolation workloadKeys/check workloadKeys/check-interval workloadKeys/chromeBinary workloadKeys/cli workloadKeys/cli-aliases workloadKeys/cloud workloadKeys/cloud-mode workloadKeys/cohort-control workloadKeys/compile-target-java workloadKeys/concurrent-pool-size workloadKeys/console-jar workloadKeys/consoleJar workloadKeys/content-encoding workloadKeys/criteria workloadKeys/data-address workloadKeys/data-file workloadKeys/data-file-pattern workloadKeys/data-format workloadKeys/data-format-version workloadKeys/data-offset workloadKeys/data-source workloadKeys/data-sources workloadKeys/datadog workloadKeys/dedicated-ips workloadKeys/default-address workloadKeys/default-cwd workloadKeys/default-empty workloadKeys/default-executor workloadKeys/default-location workloadKeys/delete-test-files workloadKeys/disable-native-api workloadKeys/downloads-disabled workloadKeys/driverPath workloadKeys/dump-csv workloadKeys/dump-locations workloadKeys/dump-xml workloadKeys/duplicates workloadKeys/dynatrace workloadKeys/elasticsearch workloadKeys/entity-selector workloadKeys/errors-file workloadKeys/exclude-categories workloadKeys/execution workloadKeys/exposure workloadKeys/extract-boundary workloadKeys/fail-on-error workloadKeys/failed-labels workloadKeys/firefoxBinary workloadKeys/follow-redirects workloadKeys/force-parent-sample workloadKeys/from-variable workloadKeys/gatling workloadKeys/gatling-groups workloadKeys/geckodriverPath workloadKeys/generate-flow-markers workloadKeys/group-by workloadKeys/hold-for workloadKeys/http-defaults workloadKeys/ignore-failure workloadKeys/ignored-warnings workloadKeys/include-categories workloadKeys/include-timers workloadKeys/included-configs workloadKeys/influxdb workloadKeys/install-id workloadKeys/jar-name workloadKeys/java-home workloadKeys/java-path workloadKeys/jmeter workloadKeys/junit workloadKeys/junit-version workloadKeys/k6 workloadKeys/k6-version workloadKeys/known-hosts workloadKeys/launch-existing-test workloadKeys/lint-and-exit workloadKeys/linter workloadKeys/live-control workloadKeys/load-segment workloadKeys/load-source workloadKeys/locations-weighted workloadKeys/locust workloadKeys/loki workloadKeys/master-id workloadKeys/match-no workloadKeys/maven-repository workloadKeys/max-age workloadKeys/max-gap workloadKeys/max-vus workloadKeys/maxoperf workloadKeys/maxoperf-auto-wait workloadKeys/maxoperf-sensitive-variables workloadKeys/maxoperf-start-variable-names workloadKeys/maxoperf-variables-lifetime workloadKeys/mime-type workloadKeys/mimir workloadKeys/miniperf-read-body-files workloadKeys/mocha workloadKeys/modules workloadKeys/molotov workloadKeys/new-relic workloadKeys/newman workloadKeys/noSandbox workloadKeys/nunit workloadKeys/orphan-timeout workloadKeys/password-env workloadKeys/phantom-full-log workloadKeys/playwright workloadKeys/plugin-timeout workloadKeys/plugins-dir workloadKeys/post-process workloadKeys/prepare workloadKeys/prepare-only workloadKeys/print-stacktrace workloadKeys/private-datacenter workloadKeys/prometheus workloadKeys/protocol-handlers workloadKeys/proxy2jmx workloadKeys/public-report workloadKeys/pytest workloadKeys/python-path workloadKeys/query-key-env workloadKeys/ramp-up workloadKeys/ramp-up-exclude workloadKeys/random-order workloadKeys/rc-file workloadKeys/recorder workloadKeys/remote-jmeter workloadKeys/remote-junit workloadKeys/remote-os workloadKeys/remote-playwright workloadKeys/remote-pytest workloadKeys/remote-selenium workloadKeys/report-exclude-prefix workloadKeys/report-granularity workloadKeys/report-tests workloadKeys/reporting workloadKeys/requests workloadKeys/results-timeout workloadKeys/retrieve-resources workloadKeys/retrieve-resources-regex workloadKeys/reveal workloadKeys/robot workloadKeys/rte-config workloadKeys/rte-protocol workloadKeys/rte-server workloadKeys/run-at workloadKeys/run-items workloadKeys/sample-listeners workloadKeys/scenario workloadKeys/scenario-id workloadKeys/scenario-ref workloadKeys/scenarios workloadKeys/selenium workloadKeys/send-data workloadKeys/send-report-email workloadKeys/server-agent workloadKeys/services workloadKeys/session-id workloadKeys/settings workloadKeys/shellexec workloadKeys/shutdown workloadKeys/simple-output workloadKeys/skip-on-failure workloadKeys/smart-output workloadKeys/ssh workloadKeys/start-at workloadKeys/start-timeout workloadKeys/startup workloadKeys/store-cache workloadKeys/store-cookie workloadKeys/summary-labels workloadKeys/test-case workloadKeys/test-duration workloadKeys/test-id workloadKeys/test-type workloadKeys/testClass workloadKeys/testFilter workloadKeys/testng workloadKeys/testng-xml workloadKeys/testngClasspath workloadKeys/think-time workloadKeys/time-field workloadKeys/token-env workloadKeys/upload-artifacts workloadKeys/upload-files workloadKeys/use-dns-cache-mgr workloadKeys/username-env workloadKeys/variable-names workloadKeys/vegeta workloadKeys/wait-for-file workloadKeys/working-dir workloadKeys/xunit
// feature: scenarioKeys/load
test('every classic workload field accepts both spellings at every grammar position and refuses both at once',async()=>{
  const all=positions(workloadGrammar()),seen=new Set();
  for(const {path,key,wrap} of all){
    const alias=aliasFor(key),where=path+' '+key;
    assert.deepEqual(workloadKeys(wrap({[alias]:1})),wrap({[key]:1}),where);
    if(alias!==key)assert.throws(()=>workloadKeys(wrap({[key]:1,[alias]:1})),/not both/,where);
    seen.add(key);
  }
  // The matrix area lists the same names: each is a field checked above or a section on the way to one.
  for(const {path} of all)for(const part of path.split('/'))seen.add(part);
  assert.deepEqual((await areas()).workloadKeys.filter(name=>!seen.has(name)),[]);
  assert.ok(seen.size>150,'the grammar walk found '+seen.size+' fields');
});
