// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {assignmentFromEnv,bindAssignment} from '../dist/journey/managed.js';
import {compilationInputs} from '../dist/journey/dependencies.js';
import {parseProject} from '../dist/journey/project.js';
import {inferVersion,validate} from '../dist/schemas/index.js';

const drivers=['k6','jmeter','locust','gatling'];
const source=(driver,parameters={})=>({
  version:1,
  execution:[{scenario:'catalog',executor:'http',driver,concurrency:3,iterations:2,...parameters}],
  scenarios:{catalog:{steps:[
    {request:{url:'https://example.test/catalog',status:200}},
    {ai:{mode:'runtime',instruction:'Is the catalog available?'}},
  ]}},
});
const parse=value=>parseProject(JSON.stringify(value),'catalog.yml');
const pins=project=>compilationInputs(project,project.plans[0]).dependencies;

test('native HTTP execution is explicit, fixed, versioned and pinned',()=>{
  const fingerprints=new Set();
  for(const driver of drivers){
    const value=source(driver);
    const project=parse(value);
    assert.equal(project.plans[0].driver,driver);
    fingerprints.add(JSON.stringify(pins(project)));
    assert.equal(inferVersion('journey-project',value),'1.15.0');
    assert.deepEqual(validate('journey-project','1.15.0',value),[]);
    assert.ok(validate('journey-project','1.14.0',value).length);
  }
  assert.equal(fingerprints.size,drivers.length);
  // These aliases use the built-in HTTP executor. Runtime AI pins the
  // evidence source, but never a native driver or its load parameters.
  const runtime=pins(parse(source(undefined)));
  assert.match(runtime.authored,/^[a-f0-9]{64}$/);
  for(const driver of [undefined,'native','playwright']){
    const project=parse(source(driver));
    assert.equal(Object.hasOwn(project.plans[0],'driver'),false);
    assert.deepEqual(pins(project),{authored:runtime.authored});
    const deterministic=source(driver);
    deterministic.scenarios.catalog.steps.pop();
    assert.equal(pins(parse(deterministic)),undefined);
    assert.equal(inferVersion('journey-project',source(driver)),'1.10.0');
  }
  assert.notDeepEqual(pins(parse(source('k6'))),pins(parse(source('k6',{iterations:3}))));
  for(const override of [{executor:'browser'},{executor:'journey'},{executor:undefined},{duration:'1s'},
      {holdFor:'1s'},{'ramp-up':'0s'},{arrivalRate:5},{'initial-concurrency':2},{driver:['k6']}]){
    const value=source('k6',override);
    assert.throws(()=>parse(value));
    assert.ok(validate('journey-project','1.15.0',value).length);
  }
  const both=source('k6');
  both.execution.push(...source('native').execution);
  assert.throws(()=>parse(both));
  assert.ok(validate('journey-project','1.15.0',both).length);
  const extra=source('k6');
  extra.scenarios.other=extra.scenarios.catalog;
  assert.throws(()=>parse(extra));
  assert.throws(()=>parseProject(JSON.stringify(source('k6')),'catalog.yml',undefined,['chrome']));
});

test('native HTTP assignments match the approved driver and require an isolated broker',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'mp-assignment-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const manifestPath=join(dir,'manifest.json');
  await writeFile(manifestPath,JSON.stringify({version:1,scenarios:[
    {scenarioRef:'catalog',scenarioId:'scn-0000000001',executionIndex:0,executor:'http',artifactStem:'00-scn-0000000001'},
  ]}));
  const input={manifestPath,runId:'run',runnerId:'worker',broker:{path:join(dir,'broker'),handshake:'a'.repeat(64)}};
  for(const driver of drivers){
    const grant={...input,nativeApiEngine:driver};
    const approved=await bindAssignment(parse(source(driver)),grant);
    assert.equal(approved.nativeApiEngine,driver);
    assert.equal((await bindAssignment(parse(source(driver)),{
      ...grant,partition:{index:1,count:2},releasedAtUnixMs:Date.now(),
    })).nativeApiEngine,driver);
    await assert.rejects(bindAssignment(parse(source('native')),grant));
    await assert.rejects(bindAssignment(parse(source(driver)),input));
    await assert.rejects(bindAssignment(parse(source(driver)),{...grant,broker:undefined}));
    await assert.rejects(bindAssignment(parse(source(driver)),{...grant,nativeApiEngine:'other'}));
    await assert.rejects(bindAssignment(parse(source(driver)),{...grant,trace:{
      v:1,samplePercent:100,baggage:'maxoperf.run_id=run,maxoperf.test_id=test',tracestate:'maxoperf=run',
    }}));
  }
  await assert.rejects(bindAssignment(parse(source('locust')),{...input,nativeApiEngine:'k6'}));
});

test('the worker consumes the native driver once and rejects partial or invalid grants',t=>{
  const before=process.env;
  t.after(()=>{process.env=before;});
  process.env={MAXOPERF_NATIVE_API_ENGINE:'k6'};
  assert.throws(()=>assignmentFromEnv());
  assert.equal(process.env.MAXOPERF_NATIVE_API_ENGINE,undefined);
  process.env={MAXOPERF_SCENARIO_MANIFEST:'manifest.json',MAXOPERF_RUN_ID:'run',MAXOPERF_RUNNER_ID:'worker'};
  for(const invalid of ['','K6','other','playwright','native']){
    process.env.MAXOPERF_NATIVE_API_ENGINE=invalid;
    assert.throws(()=>assignmentFromEnv());
    assert.equal(process.env.MAXOPERF_NATIVE_API_ENGINE,undefined);
  }
  process.env.MAXOPERF_NATIVE_API_ENGINE='gatling';
  assert.equal(assignmentFromEnv().nativeApiEngine,'gatling');
  assert.equal(process.env.MAXOPERF_NATIVE_API_ENGINE,undefined);
  assert.equal(assignmentFromEnv().nativeApiEngine,undefined);
});

test('the worker consumes one browser driver and requires the reviewed plan, broker and partition release',async t=>{
  const before=process.env;
  t.after(()=>{process.env=before;});
  const dir=await mkdtemp(join(tmpdir(),'mp-assignment-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const manifestPath=join(dir,'manifest.json');
  await writeFile(manifestPath,JSON.stringify({version:1,scenarios:[
    {scenarioRef:'catalog',scenarioId:'scn-0000000001',executionIndex:0,executor:'browser',artifactStem:'00-scn-0000000001'},
  ]}));
  const env={MAXOPERF_SCENARIO_MANIFEST:manifestPath,MAXOPERF_RUN_ID:'run',MAXOPERF_RUNNER_ID:'worker'};
  for(const extra of [{MAXOPERF_NATIVE_BROWSER_DRIVER:'playwright',MAXOPERF_NATIVE_API_ENGINE:'k6'},
      {MAXOPERF_NATIVE_BROWSER_DRIVER:'k6'},{MAXOPERF_NATIVE_BROWSER_DRIVER:''}]){
    process.env={...env,...extra};
    assert.throws(()=>assignmentFromEnv());
    assert.equal(process.env.MAXOPERF_NATIVE_BROWSER_DRIVER,undefined);
    assert.equal(process.env.MAXOPERF_NATIVE_API_ENGINE,undefined);
  }
  for(const driver of ['playwright','selenium','k6-browser']){
    process.env={...env,MAXOPERF_NATIVE_BROWSER_DRIVER:driver};
    const input=assignmentFromEnv();
    assert.equal(input.browserDriver,driver);
    assert.equal(assignmentFromEnv().browserDriver,undefined);
    const project=parse({version:1,execution:[{scenario:'catalog',executor:'browser',driver,concurrency:3}],
      scenarios:{catalog:{steps:[{go:'https://example.test/catalog'},{decide:{ai:'Ready?',mode:'runtime'},save:'ready'}]}}});
    await assert.rejects(bindAssignment(project,input),/broker/);
    const broker={path:join(dir,'broker'),handshake:'a'.repeat(64)};
    await assert.rejects(bindAssignment(project,{...assignmentFromEnv(),broker}),/matching driver/);
    const other=driver==='selenium'?'k6-browser':'selenium';
    await assert.rejects(bindAssignment(project,{...input,broker,browserDriver:other}),/matching driver/);
    const grant={...input,broker,partition:{index:1,count:2}};
    await assert.rejects(bindAssignment(project,grant),/shared release/);
    const assigned=await bindAssignment(project,{...grant,releasedAtUnixMs:Date.now()});
    assert.equal(assigned.browserDriver,driver);
    assert.deepEqual(assigned.partition,{index:1,count:2});
  }
});
