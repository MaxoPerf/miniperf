// tier: e2e
// These tests launch native tools. The Chrome-only journey job and the
// general MCP contract suite still run all engine-independent assertions.
import assert from 'node:assert/strict';
import {qualifyFrozenDriver} from './journey-native-driver.test.mjs';
import {qualifyMcpDriver} from './mcp-http-ai-debug.test.mjs';

const engines={
  k6:process.env.MINIPERF_K6_PATH,
  jmeter:process.env.MINIPERF_JMETER_PATH,
  locust:process.env.MINIPERF_LOCUST_PATH,
  gatling:process.env.MINIPERF_GATLING_PROJECT||
    (process.env.MINIPERF_GATLING_PATH&&process.env.MINIPERF_GATLING_MAVEN_REPOSITORY)
};

const selected=(process.env.MINIPERF_TEST_HTTP_DRIVERS??'').split(',');
assert.equal(new Set(selected).size,selected.length,'Duplicate HTTP driver');
for(const driver of selected){
  assert.ok(Object.hasOwn(engines,driver),'Select k6, jmeter, locust or gatling in MINIPERF_TEST_HTTP_DRIVERS');
  assert.ok(engines[driver],'Missing native HTTP driver configuration for '+driver);
  qualifyFrozenDriver(driver);
  qualifyMcpDriver(driver);
}
