// tier: unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { functionalExecutors } from '../dist/executors/functional.js';

const context = {signal: new AbortController().signal, emit: async () => {}, reportFailure: () => {}};

async function prepare(action) {
  const instance = await functionalExecutors.selenium.create({scenario: {requests: [{actions: [action]}]}}, context);
  try {
    await instance.prepare(context);
  } finally {
    await instance.postProcess(context);
  }
}

test('generated Selenium assertion actions require explicit host settings and a scoped step identifier', async t => {
  const keys = ['MINIPERF_SELENIUM_ASSERT_HOST', 'MINIPERF_SELENIUM_ASSERT_ACTION'];
  for (const key of keys) {
    const original = process.env[key];
    t.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
    delete process.env[key];
  }
  const action = {type: 'reservedAssert', param: 'step-1', value: null};
  await assert.rejects(prepare(action), /Unsupported Selenium/);
  process.env.MINIPERF_SELENIUM_ASSERT_HOST = 'trusted_host';
  await assert.rejects(prepare(action), /Invalid Selenium assertion host/);
  process.env.MINIPERF_SELENIUM_ASSERT_ACTION = 'reservedAssert';
  await prepare(action);
  await assert.rejects(prepare({...action, extra: true}), /Unsupported Selenium/);
  await assert.rejects(prepare({...action, param: '../bad'}), /Unsupported Selenium/);
  await assert.rejects(prepare({...action, value: 'write'}), /Unsupported Selenium/);
  process.env.MINIPERF_SELENIUM_ASSERT_ACTION = 'go';
  await assert.rejects(prepare(action), /Invalid Selenium assertion host/);
  process.env.MINIPERF_SELENIUM_ASSERT_ACTION = 'reservedAssert';
  process.env.MINIPERF_SELENIUM_ASSERT_HOST = '../bad';
  await assert.rejects(prepare(action), /Invalid Selenium assertion host/);
});

test('validates the generated ChromeDriver path before browser launch', async t => {
  const priorPin = process.env.SE_CHROMEDRIVER;
  t.after(() => {
    if (priorPin === undefined) delete process.env.SE_CHROMEDRIVER;
    else process.env.SE_CHROMEDRIVER = priorPin;
  });
  process.env.SE_CHROMEDRIVER = '/bin/driver';
  async function prepareDriver(moduleSettings) {
    const instance = await functionalExecutors.selenium.create({scenario:{requests:['http://localhost/']}, moduleSettings}, context);
    try { await instance.prepare(context); } finally { await instance.postProcess(context); }
  }
  await prepareDriver({chromedriver:{path:'/bin/driver'}});
  await prepareDriver({driverPath:'/bin/driver', chromedriver:{path:'/bin/driver'}});
  await assert.rejects(prepareDriver({driverPath:'/bin/first', chromedriver:{path:'/bin/second'}}), /Conflicting Selenium ChromeDriver paths/);
  await assert.rejects(prepareDriver({chromedriver:{path:'/bin/different-from-image'}}), /Conflicting Selenium ChromeDriver paths/);
  for (const chromedriver of [null, '/bin/driver', {path:''}, {path:'/bin/driver', version:'other'}]) {
    await assert.rejects(prepareDriver({chromedriver}), /Unsupported Selenium chromedriver settings/);
  }
});
