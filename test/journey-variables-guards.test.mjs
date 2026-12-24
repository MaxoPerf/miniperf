// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {tmpdir} from 'node:os';
import {startJourneyTlsCoordinator} from '@maxoperf/miniperf';
import {assign,createVariables,DatasetExhausted,interpolate,parseDatasetCsv,prepareDatasets,resetNames,resetVariables} from '../dist/journey/variables.js';

// No case here reads or writes files, so any existing directory serves as the project root.
const root=tmpdir();

test('templates reject cycles, excessive nesting, whole credential scopes and object interpolation',()=>{
  const cycle=[];cycle.push(cycle);
  assert.throws(()=>interpolate(cycle,{}),/Cyclic template value/);
  let deep='x';
  for(let i=0;i<129;i++)deep=[deep];
  assert.throws(()=>interpolate(deep,{}),/nesting exceeds 128/);
  for(const scope of ['env','secret','tunnel'])
    assert.throws(()=>interpolate('${'+scope+'}',{[scope]:{a:'1'}}),/Use a named credential reference/);
  assert.throws(()=>interpolate('id=${o}',{o:{a:1}}),/Expected scalar variable/);
  assert.throws(()=>interpolate('${a.__proto__}',{a:{}}),/Invalid variable name/);
  assert.throws(()=>interpolate({['constructor']:1},{}),/Invalid variable name/);
  assert.equal(interpolate('$${kept}',{}),'${kept}');
});

test('declarations reject cycles, reserved scopes and scenario level shared values',()=>{
  assert.throws(()=>createVariables({config:{a:'${config.b}',b:'${config.a}'}},root),/Variable cycle at /);
  assert.throws(()=>createVariables({profiles:{a:{extends:'b'},b:{extends:'a'}}},root,{profile:'a'}),/Profile cycle at a/);
  assert.throws(()=>createVariables({},root,{profile:'toString'}),/Unknown profile/);
  assert.throws(()=>createVariables({variables:{config:1}},root).user(1)(1),/Reserved scope: config/);
  assert.throws(()=>createVariables({},root).user(1,{variables:{shared:{a:1}}}),/Declare shared variables at project level/);
  for(const partition of [{index:2,count:2},{index:-1,count:1},{index:0,count:1.5}])
    assert.throws(()=>createVariables({},root,{partition}),/Invalid dataset partition/);
});

test('run scopes stay read only and reset accepts plain names only',()=>{
  const vars=createVariables({config:{a:1}},root,{env:{E:'1'},secrets:{k:'s'},run:{id:'r'}});
  const scope=vars.user(1)(1);
  for(const path of ['config.a','env.E','secret.k','run.id','data.x','shared.x','tunnel.x','user','user.id','iteration.id'])
    assert.throws(()=>assign(scope,path,2),/Read-only variable/,path);
  assert.throws(()=>assign(scope,'a.__proto__.b',1),/Invalid variable name/);
  assert.equal(({}).b,undefined);
  for(const names of ['a',[1],['a.b'],['user'],['loop']])
    assert.throws(()=>resetNames(names),/resetVariables expects/);
  assert.throws(()=>resetVariables({},['a']),/requires an active iteration/);
});

test('inline dataset declarations are validated before users start',()=>{
  const load=spec=>createVariables({datasets:{d:spec}},root);
  for(const spec of [{},{rows:[],file:'x'},{rows:[],allocation:'shared'},{rows:[],exhaustion:'wrap'},{rows:[],extra:1}])
    assert.throws(()=>load(spec),/Invalid dataset declaration: d/);
  assert.throws(()=>load({rows:'x'}),/Expected dataset rows/);
  assert.throws(()=>parseDatasetCsv('a,a\n1,2\n'),/duplicate CSV column/);
  assert.throws(()=>parseDatasetCsv('a,b\n1\n'),/Invalid CSV width at row 2/);
});

test('a short dataset is refused before users start and its diagnostic names no workspace data',()=>{
  const plan={concurrency:3,browsers:['api'],pacing:{durationMs:null,iterations:1}};
  const project={datasets:{privateCustomers:{rows:[{token:'row-secret'}]}}};
  assert.throws(()=>prepareDatasets(project,root,[plan]),error=>{
    assert.ok(error instanceof DatasetExhausted);
    assert.deepEqual(error.diagnostic,{code:'dataset_exhausted',message:'A dataset needs 3 rows, found 1.'});
    return true;
  });
  assert.doesNotThrow(()=>prepareDatasets({datasets:{d:{rows:[{a:1}],exhaustion:'reuse'}}},root,[plan]));
  const huge={...plan,pacing:{durationMs:null,iterations:Number.MAX_SAFE_INTEGER}};
  assert.throws(()=>prepareDatasets(project,root,[huge]),/exceeds the safe row count/);
});

test('rows that run out during a run carry the same code and name no workspace data in the diagnostic',()=>{
  const vars=createVariables({datasets:{privateCustomers:{rows:[{token:'row-secret'}],allocation:'unique-per-iteration'}}},root);
  const user=vars.user(1);
  assert.equal(user(1).data.privateCustomers.token,'row-secret');
  assert.throws(()=>user(2),error=>{
    assert.ok(error instanceof DatasetExhausted);
    assert.equal(error.message,'Dataset exhausted: privateCustomers');
    assert.deepEqual(error.diagnostic,{code:'dataset_exhausted',message:'A dataset ran out of rows during the run.'});
    return true;
  });
});

test('shared counters and barrier sizes reject inconsistent input',async()=>{
  const {shared}=createVariables({},root);
  shared.publish('word','x');
  assert.throws(()=>shared.increment('word'),/Invalid shared counter/);
  assert.throws(()=>shared.increment('n',1.5),/Invalid shared counter/);
  await assert.rejects(shared.barrier('b',0,10),/inconsistent barrier size/);
  const waiting=assert.rejects(shared.barrier('b',3,30),{name:'TimeoutError'});
  await assert.rejects(shared.barrier('b',2,30),/inconsistent barrier size/);
  await waiting;
});

test('the TLS coordinator refuses an ambiguous roster or unusable listener material',async()=>{
  const hash=c=>c.repeat(64);
  const good={runId:'r',runnerIds:['west','east'],host:'127.0.0.1',port:0,ca:'x',cert:'x',key:'private-key-marker',
    clientSha256:[hash('a'),hash('b')]};
  for(const patch of [{clientSha256:[hash('a'),hash('a')]},{clientSha256:[hash('a')]},{clientSha256:[hash('a'),'B']},
    {host:'localhost'},{port:70000},{ca:''},{}]){
    await assert.rejects(startJourneyTlsCoordinator({...good,...patch}),error=>{
      assert.equal(error.message,'Invalid shared coordinator TLS configuration',JSON.stringify(patch));
      return true;
    });
  }
});
