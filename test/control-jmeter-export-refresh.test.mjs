// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {apiNativePlan} from '../dist/journey/api-native-plan.js';
import {jmeterApiExport} from '../dist/executors/load/jmeter-api-export.js';

// Offline checks of the generated JMX. The real-engine counterparts live in
// control-native-jmeter.test.mjs and need MINIPERF_JMETER_PATH.
const request=(id,extra={})=>({id,request:{url:'BASE/'+id,method:'GET',status:202,...extra}});
const wait=(method='GET')=>({id:'ready',waitFor:{ai:'Ready?',maxAttempts:2,timeout:'10s',interval:'10ms',
  refresh:{url:'BASE/status',method}}});
const plan=(steps=[request('order'),wait()])=>apiNativePlan(JSON.stringify({version:1,
  execution:[{scenario:'Shop',executor:'http'}],scenarios:{Shop:{steps}}}).replaceAll('BASE','https://shop.example'));
const main=(value,timeout=10000)=>jmeterApiExport(value,timeout)['main.jmx'];

test('a refresh sampler keeps a structural nested label and accepts any status below 400',()=>{
  const value=plan();
  const node=value.control.find(item=>item.kind==='waitFor');
  node.id='outer.steps[0].ready';
  const jmx=main(value);
  assert.match(jmx,/testname="outer\.steps\[0\]\.ready"/);
  // The same accepted range as k6, Locust and Gatling: 100 to 399, redirects not followed.
  assert.match(jmx,/Refresh succeeded/);
  assert.match(jmx,/\[1-3\]\[0-9\]\{2\}/);
  assert.match(jmx,/HTTPSampler\.follow_redirects" ?[^>]*>false/);
});

test('only a refresh may carry a structural id, never an authored request',()=>{
  const value=plan();
  const [order]=value.control;
  value.steps[0].id='steps[0]';
  order.stepId='steps[0]';
  assert.throws(()=>main(value),/Invalid JMeter API request/);
});

test('a HEAD refresh is exported as a bodyless HEAD sampler',()=>{
  const jmx=main(plan([request('order'),wait('HEAD')]));
  assert.match(jmx,/HTTPSampler\.method">HEAD</);
});

test('a control plan keeps one cookie jar unless request cookies are isolated',()=>{
  assert.match(main(plan()),/<CookieManager[^>]*>[\s\S]*clearEachIteration">false</);
  const isolated=plan([request('session',{cookies:false}),wait()]);
  assert.equal(isolated.isolateCookies,true);
  assert.doesNotMatch(main(isolated),/CookieManager/);
});
