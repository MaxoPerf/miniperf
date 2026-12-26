// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {parse,stringify} from 'yaml';
import {compileSteps,lockPath} from '../dist/journey/compile.js';
import {preparedControl} from '../dist/journey/control.js';
import {reader} from './helpers-reader.mjs';

const hash=value=>'sha256:'+createHash('sha256').update(JSON.stringify(value)).digest('hex');
const predicate=equals=>({version:1,domain:'http',cases:[{test:{kind:'status',equals},value:true}]});
const branch=mode=>({id:'choice',if:{ai:'Did it succeed?',mode},then:[]});
async function fixture(t){
  const dir=await mkdtemp(join(tmpdir(),'control-lock-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'project.yaml');
  await writeFile(file,'{}');
  const options={file,scenario:'shop',signal:t.signal,api:true};
  const lock=lockPath(file);
  return {options,lock,read:async()=>parse(await readFile(lock,'utf8'))};
}

test('replays a legacy action following a runtime decision without changing the old lock',async t=>{
  const {options,lock,read}=await fixture(t);
  const control={decide:{ai:'Is it ready?'},save:'ready'};
  const action={id:'pick',ai:'Choose a checkout lane'};
  const steps=[control,action];
  const result=await compileSteps(steps,{...options,provider:async()=>[{click:{css:'#lane'}}]});
  const old=await read();
  delete old.scenarios.shop.controls;
  const base=hash(['1.0.0','shop','auto',null]);
  old.scenarios.shop.steps[0].sourceHash=hash([hash([base,control]),action]);
  const bytes=stringify(old);
  await writeFile(lock,bytes);
  assert.deepEqual(await compileSteps(steps,{...options,frozen:true}),result);
  assert.equal(await readFile(lock,'utf8'),bytes);
});

test('controls negotiate a new lock reader and restore only a source-compatible inactive predicate',async t=>{
  const {catalog,checkCompatibility,minimumVersion,validate}=await import('../dist/schemas/index.js');
  const {options,read}=await fixture(t);
  let calls=0;
  const compiler=async()=>({kind:'compiled',predicate:predicate(++calls===1?200:201)});
  const run=mode=>compileSteps([branch(mode)],{...options,compilePredicate:compiler});
  await run('compiled');
  const active=await read();
  assert.equal(minimumVersion('journey-lock',active),'1.4.0');
  assert.deepEqual(validate('journey-lock','1.4.0',active),[]);
  const contract=version=>catalog.find(entry=>entry.id==='journey-lock'&&entry.version===version).schema;
  assert.deepEqual(checkCompatibility(contract('1.3.0'),contract('1.4.0'),'1.3.0','1.4.0','Add predicate records'),[]);
  const narrowed=structuredClone(contract('1.4.0'));
  narrowed.properties.scenarios.additionalProperties.required.push('controls');
  assert.ok(checkCompatibility(contract('1.3.0'),narrowed,'1.3.0','1.4.0','Require controls').length);
  assert.ok(validate('journey-lock','1.3.0',active).length);
  await run('runtime');
  const switched=await read();
  assert.equal(switched.scenarios.shop.controls,undefined);
  assert.deepEqual(switched.scenarios.shop.inactiveControls,active.scenarios.shop.controls);
  assert.equal(preparedControl((await run('compiled'))[0]).mode,'compiled');
  assert.equal(calls,1);
  await run('runtime');
  const changed=branch('compiled');
  changed.if.directives=['Use HTTP 201 only.'];
  await compileSteps([changed],{...options,compilePredicate:compiler});
  assert.equal(calls,2);
  assert.equal((await read()).scenarios.shop.inactiveControls,undefined);
});

test('preview, partial selectors, and prior action outputs preserve control lock integrity',async t=>{
  const {options,read,lock}=await fixture(t);
  const steps=[{id:'prerequisite',ai:'Choose a visible checkout lane'},branch('compiled'),{id:'later',decide:{ai:'Visible?',mode:'compiled'},save:'result'}];
  const order=[];
  const settings={...options,provider:async()=>{order.push('action');return [{click:{css:'#lane'}}];},
    compilePredicate:async request=>{order.push(request.question);return {kind:'compiled',predicate:predicate(200)};}};
  await assert.rejects(compileSteps(steps,{...settings,preview:true}),/needs an AI provider to compile/);
  assert.deepEqual(order,[]);
  await compileSteps(steps,settings);
  const original=await readFile(lock,'utf8');
  assert.deepEqual(order,['action','Did it succeed?','Visible?']);
  await compileSteps(steps,{...settings,until:'choice'});
  await compileSteps(steps,{...settings,preview:true});
  assert.equal(await readFile(lock,'utf8'),original);
  assert.equal(order.length,3);
  const controls=(await read()).scenarios.shop.controls;
  await compileSteps(steps,{...settings,provider:async()=>[{click:{css:'#changed'}}],step:'prerequisite'});
  await assert.rejects(compileSteps(steps,{...settings,frozen:true}),/stale/);
  await compileSteps(steps,settings);
  assert.notEqual((await read()).scenarios.shop.controls[0].sourceHash,controls[0].sourceHash);
  assert.equal(order.length,5);
});

test('auto requires explicit runtime resolution and permission; malformed replies leave the lock intact',async t=>{
  const {options,lock,read}=await fixture(t);
  const steps=[branch('auto')];
  const authorized={...options,authorizeRuntimeControl:()=>true};
  const deferred={...options,compilePredicate:async()=>({kind:'needs-runtime'})};
  await assert.rejects(compileSteps(steps,deferred),/authorized runtime/);
  await assert.rejects(compileSteps(steps,{...deferred,authorizeRuntimeControl:()=>'yes'}),/authorized runtime/);
  await compileSteps(steps,{...deferred,...authorized});
  assert.equal((await read()).scenarios.shop.controls[0].mode,'runtime');
  const bytes=await readFile(lock,'utf8');
  await assert.rejects(compileSteps(steps,{...options,frozen:true}),/authorization/);
  await compileSteps(steps,{...authorized,frozen:true});
  for(const output of [{kind:'needs-runtime',other:true},{kind:'compiled',predicate:true},{kind:'other'}])
    await assert.rejects(compileSteps(steps,{...authorized,step:'choice',compilePredicate:async()=>output}));
  assert.equal(await readFile(lock,'utf8'),bytes);
});

test('strict replay verifies a native predicate even if its output checksum was recomputed',async t=>{
  const {options,read,lock}=await fixture(t);
  const control=branch('compiled');
  control.if.directives=['Compare the JSON field $.status to the string confirmed.'];
  await compileSteps([control],{...options,compilePredicate:reader.compilePredicate});
  // Only an old lock holds a native entry: mark this one as the old reader would have written it.
  const modified=await read();
  const entry=modified.scenarios.shop.controls[0];
  const save=async()=>{
    entry.outputHash=hash([entry.id,entry.path,entry.sourceHash,entry.provider,entry.mode,entry.predicate]);
    await writeFile(lock,stringify(modified));
  };
  entry.provider='native';
  await save();
  await compileSteps([control],{...options,frozen:true});
  entry.predicate.cases[0].test.equals='pending';
  await save();
  await assert.rejects(compileSteps([control],{...options,frozen:true}),/modified native predicate/);
});

test('fresh compilation binds each invocation once and cancels a stalled provider without publishing',async t=>{
  const {options,lock}=await fixture(t);
  const control=branch('compile-on-run');
  const steps=[{repeat:4,steps:[control]}];
  let calls=0;
  const compiler=async()=>({kind:'compiled',predicate:predicate(200+calls++)});
  const first=await compileSteps(steps,{...options,compilePredicate:compiler});
  const second=await compileSteps(steps,{...options,compilePredicate:compiler});
  assert.equal(calls,2);
  assert.notDeepEqual(preparedControl(first[0].steps[0]),preparedControl(second[0].steps[0]));
  const before=await readFile(lock,'utf8');
  const abort=new AbortController();
  const stalled=()=>{abort.abort(Error('cancelled predicate'));return new Promise(()=>{});};
  await assert.rejects(compileSteps(steps,{...options,compilePredicate:stalled,signal:abort.signal}),/cancelled predicate/);
  assert.equal(await readFile(lock,'utf8'),before);
});

test('only independently verified control records seed a frozen snapshot',async t=>{
  const {reviewedActions,compileReviewedSnapshot}=await import('../dist/journey/compile.js');
  const {options}=await fixture(t),{options:snapshot,read}=await fixture(t);
  const reviewed=[branch('compile-on-run')];
  await compileSteps(reviewed,{...options,providerId:'compiler-A',compilePredicate:async()=>({kind:'compiled',predicate:predicate(202)})});
  const {resolved}=await reviewedActions(reviewed,options);
  const pinned=[branch('compiled')];
  const changed=structuredClone(pinned);
  changed[0].if.ai='Is it a redirect?';
  await assert.rejects(compileReviewedSnapshot(changed,snapshot,resolved),/differs/);
  await assert.rejects(compileReviewedSnapshot(pinned,snapshot,structuredClone(resolved)),/Missing reviewed control/);
  await compileReviewedSnapshot(pinned,snapshot,resolved);
  const replay=await compileSteps(pinned,{...snapshot,frozen:true});
  assert.deepEqual(preparedControl(replay[0]),{mode:'compiled',predicate:predicate(202)});
  assert.equal((await read()).scenarios.shop.controls[0].provider,'compiler-A');
});

test('live preflight rejects an unresolved compile-on-run control before dispatching earlier effects',async t=>{
  const {options,lock}=await fixture(t);
  const steps=[{ai:'Choose a checkout lane'},branch('compile-on-run')];
  let traversals=0,calls=0;
  const live={traverse:async()=>{traversals++;}};
  await assert.rejects(compileSteps(steps,{...options,live,provider:async()=>{calls++;return [];},
    compilePredicate:async()=>{calls++;return {kind:'needs-runtime'};}}),/reviewed or pinned prefix/);
  assert.equal(traversals,0);
  assert.equal(calls,0);
  await assert.rejects(readFile(lock),{code:'ENOENT'});
});

test('offline projection reads reviewed Auto without creating an executable binding',async t=>{
  const {compileJourney}=await import('@maxoperf/miniperf');
  const {readProject}=await import('../dist/journey/project.js');
  const {explainDeferred}=await import('../dist/journey/compile.js');
  const {projectedControl}=await import('../dist/journey/control.js');
  const {options}=await fixture(t);
  const steps=[{request:{url:'https://example.test/status'}},branch('auto')];
  steps[1].if.ai='Did it answer with 200?';
  await writeFile(options.file,stringify({execution:[{scenario:'shop',executor:'http'}],scenarios:{shop:{steps}}}));
  await compileJourney(options.file,{signal:t.signal,compileProvider:{compile:async()=>{throw Error('unexpected action');},compilePredicate:async()=>({kind:'compiled',predicate:predicate(200)})}});
  const bundle=readProject(options.file);
  explainDeferred(bundle);
  const row=bundle.plans[0].steps[1];
  assert.deepEqual(projectedControl(row),{mode:'compiled',predicate:predicate(200)});
  assert.equal(preparedControl(row),undefined);
  steps[1].if.ai='Does this require authentication?';
  await writeFile(options.file,stringify({execution:[{scenario:'shop',executor:'http'}],scenarios:{shop:{steps}}}));
  const stale=readProject(options.file);
  explainDeferred(stale);
  assert.equal(projectedControl(stale.plans[0].steps[1]),undefined);
});
