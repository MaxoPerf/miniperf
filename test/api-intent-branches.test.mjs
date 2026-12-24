// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {apiNativePlan} from '../dist/journey/api-native-plan.js';
import {apiSourceMap,compileNativeApi,compilePortableApi} from '../dist/journey/api-native-export.js';
import {project,runK6,serve,skipK6} from './api-intent-fixture.mjs';

const login=`      - id: me
        request: {url: 'BASE/me', status: 200, extract: {role: '$.role'}}
`;
const branch=`      - if: {var: role, equals: admin}
        then:
          - id: admin-page
            request: {url: 'BASE/admin', status: 200}
        else:
          - id: user-page
            request: {url: 'BASE/user', status: 200}
`;

test('an if block becomes ordered guarded steps with their authored location',()=>{
  const plan=apiNativePlan(project(login+branch,'http://127.0.0.1:1'));
  assert.deepEqual(plan.steps.map(step=>[step.id,step.when]),[
    ['me',undefined],
    ['admin-page',{var:'role',equals:'admin'}],
    ['user-page',{var:'role',equals:'admin',negate:true}]]);
  assert.deepEqual(plan.steps[2].path,['scenarios','s','steps',1,'else',0]);
  const map=JSON.parse(apiSourceMap('k6',plan));
  assert.deepEqual(map.requests[1].yaml,['scenarios','s','steps',1,'then',0]);
});

test('a bounded repeat is unrolled with numbered ids',()=>{
  const plan=apiNativePlan(project(`      - repeat: 3
        do:
          - request: {url: 'http://127.0.0.1:1/ping', status: 200}
`,'x'));
  assert.deepEqual(plan.steps.map(step=>step.id),['step-1.1.r1','step-1.1.r2','step-1.1.r3']);
  assert.throws(()=>apiNativePlan(project('      - repeat: 21\n        do:\n          - request: {url: \'http://127.0.0.1:1/\', status: 200}\n','x')),/from 1 to 20/);
});

test('invalid blocks fail before any request with their step path',()=>{
  const bad=(steps,pattern)=>assert.throws(()=>apiNativePlan(project(steps,'http://127.0.0.1:1')),pattern);
  bad(branch,/steps\[0\]\.if requires an earlier extracted variable|if requires an earlier/);
  bad(login+branch.replace('equals: admin','equals: ""'),/steps\[1\]\.if requires var/);
  bad(login+branch.replace('var: role','var: nobody'),/earlier extracted variable: nobody/);
  bad(login+'      - if: {var: role, equals: admin}\n        then:\n          - request: {url: \'BASE/x\', status: 200, extract: {z: \'$.z\'}}\n'.replaceAll('BASE','http://127.0.0.1:1'),/cannot extract/);
  bad('      - repeat: 2\n        do:\n          - request: {url: \'http://127.0.0.1:1/\', status: 200, extract: {z: \'$.z\'}}\n',/repeated step cannot extract/);
  bad('      - request: {url: \'http://127.0.0.1:1/a\', status: 200, cleanup: true}\n      - request: {url: \'http://127.0.0.1:1/b\', status: 200}\n',/after a cleanup step must be cleanup/);
});

test('portable and runtime-step projects reject a branch before any traffic, naming the step',async()=>{
  const yaml=project(login+branch,'http://127.0.0.1:1');
  for(const engine of ['jmeter','gatling'])assert.ok(compileNativeApi(yaml,engine).summary.files.length);
  const judged=project(`      - request: {url: 'http://127.0.0.1:1/a', status: 200, cleanup: true}\n      - ai: {instruction: 'the response is empty'}\n`,'x');
  assert.throws(()=>compileNativeApi(judged,'gatling'),/cannot follow a conditional, retried, cleanup|not emitted for gatling yet/);
await assert.rejects(compilePortableApi(yaml,'k6'),/when is not emitted for portable k6/);
});

test('k6 runs the branch that matches the extracted value',{skip:skipK6,timeout:90000},async t=>{
  for(const [role,expected] of [['admin','/admin'],['guest','/user']]){
    const {base,log}=await serve(t,(req,res)=>res.writeHead(200,{'content-type':'application/json'}).end(req.url==='/me'?JSON.stringify({role}):'{}'));
    const {files}=compileNativeApi(project(login+branch,base),'k6');
    const result=await runK6(t,files);
    assert.equal(result.code,0,result.stderr);
    assert.deepEqual(log,[['GET','/me',200],['GET',expected,200]]);
  }
});

test('k6 runs cleanup after a failure and skips the other steps',{skip:skipK6,timeout:90000},async t=>{
  const {base,log}=await serve(t,(req,res)=>res.writeHead(req.url==='/boom'?500:200).end('{}'));
  const {files}=compileNativeApi(project(`      - request: {url: 'BASE/boom', status: 200}
      - request: {url: 'BASE/after', status: 200}
      - request: {url: 'BASE/session', method: DELETE, status: 200, cleanup: true}
`,base),'k6');
  const result=await runK6(t,files);
  assert.notEqual(result.code,0,'the failed step still fails the run');
  assert.deepEqual(log,[['GET','/boom',500],['DELETE','/session',200]]);
});
