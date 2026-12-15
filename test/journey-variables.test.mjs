import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, writeFileSync, rmSync, symlinkSync} from 'node:fs';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {resolve} from 'node:path';
import {assign, createVariables, interpolate, SharedState, resetVariables, unsetVariable, scriptInputs} from '../dist/journey/variables.js';

test('references preserve types, avoid recursive expansion and reject unknown or inherited names', () => {
  const scope = {user:{age:20},nested:[false,null,{id:'${secret.bad}'}]};
  const result = interpolate({age:'${user.age}',msg:'age-${user.age}',a:['${nested.0}','${nested.1}','${nested.2}']},scope);
  assert.deepEqual(result,{age:20,msg:'age-20',a:[false,null,{id:'${secret.bad}'}]});
  result.a[2].id='changed';
  assert.equal(scope.nested[2].id,'${secret.bad}');
  for(const path of ['missing','__proto__','user.constructor','nested.toString','user..age'])
    assert.throws(()=>interpolate('${'+path+'}',scope));
  assert.throws(()=>interpolate('x${user}',scope),/scalar/);
  assert.equal(interpolate('$${user.age}',scope),'${user.age}');
  assert.throws(()=>assign(scope,'user.__proto__.foo',1));
  assert.throws(()=>assign(scope,'config.key',1));
});

test('project settings and user data survive iterations, while temporary bindings reset', () => {
  const project={config:{host:'A',base:'https://${config.host}'},profiles:{qa:{host:'${env.APP}'}},
    datasets:{users:{rows:[{email:'one'},{email:'two'}]}},
    variables:{user:{email:'${data.users.email}'},greeting:'Hi ${user.email}',pin:'${secret.PIN}'}};
  const vars = createVariables(project,'.',{profile:'qa',env:{APP:'shop.example'},secrets:{PIN:'abc123'}});
  const first=vars.user(1,{variables:{greeting:'Welcome ${user.email}'}}), second=vars.user(2);
  const scope=first(1);
  assert.equal(scope.greeting,'Welcome one');
  assert.equal(second(1).greeting,'Hi two');
  assert.equal(scope.config.base,'https://shop.example');
  assert.equal(scope.pin,'abc123');
  assert.equal(vars.redact('pin=abc123'),'pin=[REDACTED]');
  assign(scope,'user.address.city','Milan');
  assign(scope,'name','private');
  assert.equal(first(2).user.address.city,'Milan');
  assert.equal(first(2).name,undefined);
  assert.equal(second(2).user.address,undefined);
  assert.throws(()=>vars.user(3)(1),/exhausted/);
  assert.throws(()=>createVariables(project,'.',{profile:'bad'}),/profile/);
  assert.throws(()=>createVariables({config:{a:'${config.b}',b:'${config.a}'}},'.'),/cycle/);
});

test('CSV rows are partitioned, quoted and bound inside the project only', t => {
  const root=mkdtempSync(join(process.cwd(),'.vars-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  writeFileSync(join(root,'users.csv'),'email,id\n"a,a",1\nb,2\nc,3\nd,4');
  const spec={file:'users.csv',allocation:'unique-per-iteration',exhaustion:'reuse'};
  const project={datasets:{users:spec}};
  const a=createVariables(project,root,{partition:{index:0,count:2}}).user(1);
  const b=createVariables(project,root,{partition:{index:1,count:2}}).user(1);
  assert.deepEqual([a(1),b(1),a(2),b(2),a(3)].map(s=>s.data.users.email),['a,a','b','c','d','a,a']);
  spec.file='../package.json';
  assert.throws(()=>createVariables(project,root),/outside/);
  symlinkSync(process.cwd(),join(root,'external'),'junction');
  spec.file='external/package.json';
  assert.throws(()=>createVariables(project,root),/outside/);
});

test('a reusing dataset smaller than the worker count still serves every worker', t => {
  const project={datasets:{users:{rows:[{id:1}],allocation:'unique-per-iteration',exhaustion:'reuse'}}};
  for(const index of [0,1,2]){
    const next=createVariables(project,'.',{partition:{index,count:3}}).user(1);
    assert.deepEqual([next(1).data.users.id,next(2).data.users.id],[1,1]);
  }
  const strict={datasets:{users:{rows:[{id:1}],allocation:'unique-per-iteration'}}};
  assert.throws(()=>createVariables(strict,'.',{partition:{index:1,count:2}}).user(1)(1),/exhausted/);
});

test('shared values, FIFO, barriers, timeouts and cancellation are isolated per run', async () => {
  const shared=new SharedState();
  const waiting=shared.wait('ready',1000);
  shared.publish('ready',false);
  assert.equal(await waiting,false);
  assert.equal(shared.increment('n',2),2);
  assert.equal(shared.increment('n'),3);
  assert.equal(new SharedState().increment('n'),1);
  const item=shared.pop('jobs',1000);
  shared.push('jobs',1);
  shared.push('jobs',2);
  assert.equal(await item,1);
  assert.equal(await shared.pop('jobs',1000),2);
  await Promise.all([shared.barrier('users',2,1000),shared.barrier('users',2,1000)]);
  await assert.rejects(shared.wait('absent',1),/timed out/);
  const cancel=new AbortController();
  const stopped=shared.pop('jobs',1000,cancel.signal);
  cancel.abort();
  await assert.rejects(stopped,{name:'AbortError'});
  shared.push('jobs',3);
  assert.equal(await shared.pop('jobs',1000),3);
});

// feature: projectKeys/profiles
test('configuration sets can be layered, profiled, overridden and explained', () => {
  const project={config:{region:'default',url:'https://${config.region}'},
    profiles:{local:{region:'west',port:80},proxy:{port:443},qa:{extends:['local','proxy'],secure:true}}};
  const vars=createVariables(project,'.',{profile:'qa'});
  assert.deepEqual(vars.config,{region:'west',url:'https://west',port:443,secure:true});
  assert.deepEqual(vars.sources,{region:'profiles.local',url:'config',port:'profiles.proxy',secure:'profiles.qa'});
  assert.throws(()=>createVariables({profiles:{loop:{extends:'loop'}}},'.',{profile:'loop'}),/cycle/);
  assert.throws(()=>createVariables({profiles:{qa:{extends:'missing'}}},'.',{profile:'qa'}),/profile/);
});

test('generated rows respect runner partitions, shared.name aliases and await cancellation', async () => {
  const project={datasets:{users:{generate:{username:'user-${row.id}',id:'${row.id}'}}},
    variables:{shared:{done:0},user:{name:'${data.users.username}'}}};
  const vars=createVariables(project,'.',{partition:{index:1,count:3}});
  const a=vars.user(1)(1), b=vars.user(2)(1);
  assert.equal(a.user.name,'user-2');
  assert.equal(b.data.users.id,5);
  assert.equal(vars.shared.increment('shared.done'),1);
  assert.equal(interpolate('${shared.done}',a),1);
  const queued=vars.shared.wait('value',100);
  vars.shared.publish('shared.value',{first:true});
  const result=await queued;
  result.first=false;
  assert.equal(interpolate('${shared.value.first}',b),true);
  await assert.rejects(vars.shared.wait('never',-1),/timeout/);
  assert.throws(()=>vars.shared.publish('shared.__proto__',{}));
  await assert.rejects(vars.shared.barrier('stuck',2,1),/timed out/);
  await vars.shared.barrier('stuck',1,100);
});

test('rejects invalid scope declarations and bulk credential references', () => {
  const cyclic={};
  cyclic.alias=cyclic;
  assert.throws(()=>interpolate(cyclic,{}),/cyclic/i);
  for(const key of ['env','secret']) {
    assert.throws(()=>interpolate('${'+key+'}',{[key]:{token:'private'}}),/named/);
  }
  assert.throws(()=>createVariables({datasets:{users:{rows:[1],exhaustion:['reuse']}}},'.'),/Invalid dataset/);
  assert.throws(()=>createVariables({},'.').user(1,{variables:{shared:{foo:1}}}),/shared/);
  assert.throws(()=>createVariables({variables:{user:{id:3}}},'.').user(1)(1),/Read-only/);
});

// feature: projectKeys/variables scenarioKeys/variables
test('user-specific variables support dependencies in either declaration order', () => {
  const project={variables:{host:'${config.host}',greeting:'Hi ${user.name}',user:{name:'${user.first} ${user.last}',first:'Ann',last:'Lee'}},config:{host:'local'}};
  const scope=createVariables(project,'.').user(1)(1);
  assert.equal(scope.user.name,'Ann Lee');
  assert.equal(scope.greeting,'Hi Ann Lee');
  assert.equal(scope.host,'local');
  assert.throws(()=>createVariables({variables:{x:'${y}',y:'${x}'}},'.').user(1)(1),/cycle/);
});

test('virtualUser preserves writes per user, refreshes unmodified rows and resets to current defaults',()=>{
 const vars=createVariables({variablesLifetime:'virtualUser',
   datasets:{rows:{allocation:'unique-per-iteration',generate:{id:'${row.id}'}}},
   variables:{token:'from-${data.rows.id}',fresh:'fresh-${iteration.id}',nested:{value:'start'}}},'.');
 const alice=vars.user(1),bob=vars.user(2);
 const first=alice(1);
 assign(first,'token','alice');
 assign(first,'nested.value','changed');
 assign(first,'extra','only-a');
 assign(first,'step.temp','temp');
 assign(first,'user.persistent','yes');
 assign(first,'scenario.temp','temp');
 const other=bob(1);
 assert.equal(other.token,'from-2');
 assert.equal(other.extra,undefined);
 const second=alice(2);
 assert.equal(second.token,'alice');
 assert.equal(second.data.rows.id,3);
 assert.equal(second.fresh,'fresh-2');
 assert.equal(second.extra,'only-a');
 assert.equal(second.nested.value,'changed');
 assert.deepEqual(second.scenario,{});
 assert.deepEqual(second.step,{});
 resetVariables(second,['token','extra','nested']);
 assert.equal(second.token,'from-3');
 assert.equal(second.nested.value,'start');
 assert.equal(second.extra,undefined);
 assert.equal(second.user.persistent,'yes');
 const third=alice(3);
 assert.equal(third.token,'from-4');
 assert.equal(third.extra,undefined);
 for(const names of [['user'],['data'],['__proto__'],['config'],['secret'],['step.ref'],'anything'])
   assert.throws(()=>resetVariables(third,names));
 const ordinary=vars.user(3,{variablesLifetime:'iteration'});
 assign(ordinary(1),'extra','local');
 assert.equal(ordinary(2).extra,undefined);
});

test('page script deletion persists for one user until reset and write grants do not pass previous values',()=>{
 const vars=createVariables({variablesLifetime:'virtualUser',variables:{cart:'initial',privateName:'private'}},'.');
 const alice=vars.user(1),bob=vars.user(2);
 const first=alice(1);
 assert.deepEqual(scriptInputs(first,['cart'],['privateName']),{values:{cart:'initial'},start:{}});
 unsetVariable(first,'cart');
 const next=alice(2);
 assert.ok(!Object.hasOwn(next,'cart'));
 assert.equal(bob(1).cart,'initial');
 resetVariables(next,['cart']);
 assert.equal(next.cart,'initial');
 assert.equal(alice(3).cart,'initial');
});

test('plan --explain names the layer that set each config key and prints no value',async t=>{
  const {mkdtemp,rm,writeFile}=await import('node:fs/promises');
  const {execFile}=await import('node:child_process');
  const {tmpdir}=await import('node:os');
  const root=await mkdtemp(join(tmpdir(),'sources-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'journey.yaml');
  await writeFile(file,JSON.stringify({config:{host:'http://plain.test',region:'private-default'},
    profiles:{base:{region:'private-base'},ci:{extends:'base',retries:2}},
    scenarios:{main:{steps:[{request:{url:'${config.host}'}}]}}}));
  const run=async(...args)=>(await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'plan',file,'--profile','ci',...args])).stdout;
  const [plan]=JSON.parse(await run('--explain','--json')).scenarios;
  assert.deepEqual(plan.config,{host:'config',region:'profiles.base',retries:'profiles.ci'});
  const text=await run('--explain');
  assert.match(text,/config\.region · from profiles\.base/);
  assert.doesNotMatch(text,/private-/);
  assert.equal(JSON.parse(await run('--json')).scenarios[0].config,undefined);
});

test('explain names every defining layer and the winner without exposing values', () => {
  const project={config:{port:80,only:1},profiles:{local:{port:81},qa:{extends:'local',port:82}},
    variables:{port:'v',pin:'${secret.PIN}'}};
  const vars=createVariables(project,'.',{profile:'qa',secrets:{PIN:'abc123'}});
  assert.deepEqual(vars.explain('only'),{name:'only',winner:'config',layers:['config']});
  assert.deepEqual(vars.explain('port'),{name:'port',winner:'variables',layers:['config','profiles.local','profiles.qa','variables']});
  assert.deepEqual(vars.explain('port',{variables:{port:'s'}}),{name:'port',winner:'scenario.variables',
    layers:['config','profiles.local','profiles.qa','variables','scenario.variables']});
  assert.deepEqual(vars.explain('nope'),{name:'nope',winner:null,layers:[]});
  assert.ok(!JSON.stringify(vars.explain('pin')).includes('abc123'));
  assert.equal(vars.explain('pin').winner,'variables');
});

test('a scenario value lasts one visit and never shadows a plain name',()=>{
  const user=createVariables({variablesLifetime:'virtualUser',variables:{note:'project'}},process.cwd())
    .user(1,{variables:{note:'declared'}});
  const first=user(1);
  assign(first,'scenario.note','visit');
  assert.equal(interpolate('${scenario.note}/${note}',first),'visit/declared');
  assert.throws(()=>resetVariables(first,['scenario']),/plain variable names/);
  assert.throws(()=>interpolate('${scenario.note}',user(2)),/Unknown variable/);
});
