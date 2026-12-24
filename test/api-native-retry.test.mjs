// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {apiNativePlan} from '../dist/journey/api-native-plan.js';
import {compileNativeApi} from '../dist/journey/api-native-export.js';
import {project,runK6,serve,skipK6} from './api-intent-fixture.mjs';

const step=(retry,status=200)=>`      - id: flaky
        request: {url: 'BASE/flaky', status: ${status}, retry: ${retry}}
`;

test('retry is bounded, validated and kept in the plan',()=>{
  const plan=apiNativePlan(project(step('{attempts: 4, delayMs: 10, statuses: [503]}'),'http://127.0.0.1:1'));
  assert.deepEqual(plan.steps[0].retry,{attempts:4,delayMs:10,statuses:[503]});
  for(const [retry,pattern] of [
    ['{attempts: 6, delayMs: 5, statuses: [503]}',/attempts must be an integer from 2 to 5/],
    ['{attempts: 2, delayMs: 5, statuses: []}',/statuses must list/],
    ['{attempts: 2, delayMs: 5, statuses: [500]}',/statuses must list/],
    ['{attempts: 2, delayMs: 70000, statuses: [503]}',/delayMs/],
    ['{attempts: 2, delayMs: 5, statuses: [503], forever: true}',/forever/]])
    assert.throws(()=>apiNativePlan(project(step(retry),'http://127.0.0.1:1')),pattern,retry);
});

test('k6 retries a listed status up to the declared count, then passes',{skip:skipK6,timeout:90000},async t=>{
  let calls=0;
  const {base,log}=await serve(t,(req,res)=>res.writeHead(++calls<3?503:200).end('{}'));
  const {files}=compileNativeApi(project(step('{attempts: 4, delayMs: 10, statuses: [503]}'),base),'k6');
  const result=await runK6(t,files);
  assert.equal(result.code,0,result.stderr);
  assert.deepEqual(log,[['GET','/flaky',503],['GET','/flaky',503],['GET','/flaky',200]]);
});

test('k6 fails the step once the retries are exhausted and never exceeds the count',{skip:skipK6,timeout:90000},async t=>{
  const {base,log}=await serve(t,(req,res)=>res.writeHead(503).end('{}'));
  const {files}=compileNativeApi(project(step('{attempts: 3, delayMs: 5, statuses: [503]}'),base),'k6');
  const result=await runK6(t,files);
  assert.notEqual(result.code,0);
  assert.equal(log.length,3);
});

test('k6 does not retry an unlisted status',{skip:skipK6,timeout:90000},async t=>{
  const {base,log}=await serve(t,(req,res)=>res.writeHead(500).end('{}'));
  const {files}=compileNativeApi(project(step('{attempts: 3, delayMs: 5, statuses: [503]}'),base),'k6');
  assert.notEqual((await runK6(t,files)).code,0);
  assert.deepEqual(log,[['GET','/flaky',500]]);
});
