// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stringify} from 'yaml';
import {inspectFrozenPlan,compileJourney} from '../dist/journey/api.js';
import {runtimeNode,runtimeOperationBinding} from '../dist/journey/runtime-step.js';
import {compileNativeApi} from '../dist/journey/api-native-export.js';

test('managed inspection binds literal request and portable export refuses it',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'mp-request-plan-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const request={method:'POST',url:'https://example.org/items',status:201,followRedirects:false};
  const project={version:1,execution:[{executor:'http',driver:'k6',scenario:'books',concurrency:1,iterations:1}],
    scenarios:{books:{steps:[{ai:{mode:'runtime',action:'request',instruction:'POST https://example.org/items and expect 201'}}]}}};
  const file=join(dir,'miniperf.yaml'); await writeFile(file,stringify(project));
  await compileJourney(file,{signal:t.signal});
  const nodes=[];
  const plan=await inspectFrozenPlan(file,t.signal,nodes);
  const expected=runtimeNode('books','steps[0]','request','http','request',request);
  assert.equal(plan.version,4);
  assert.deepEqual(plan.executions[0].runtimeSteps,[{...expected,...runtimeOperationBinding('request',request)}]);
  assert.equal(nodes[0].id,expected.stepId);
  assert.equal(nodes[0].operation,'request');
  assert.ok(!JSON.stringify(plan).includes('POST https://example.org/items and expect 201'));
  assert.notEqual(expected.stepId,runtimeNode('books','steps[0]','request','http','request',{...request,status:200}).stepId);
  assert.equal(nodes[0].argumentsSha256,runtimeOperationBinding('request',request).argumentsSha256);
  assert.throws(()=>compileNativeApi(stringify({...project,execution:[{executor:'http',scenario:'books',concurrency:1,iterations:1}]}),'k6'),/Runtime requests require/);
});

test('inspection refuses nonliteral runtime request before any decision',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'mp-request-invalid-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'miniperf.yaml');
  await writeFile(file,stringify({version:1,execution:[{executor:'http',driver:'k6',scenario:'books'}],
    scenarios:{books:{steps:[{ai:{mode:'runtime',action:'request',instruction:'POST https://example.org/items?token=secret and expect 201'}}]}}}));
  await assert.rejects(compileJourney(file,{signal:t.signal}),/literal|explicit request/i);
});
