// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {ActiveControlRegistry} from '../dist/controls/registry.js';
import {ConcurrencySheet} from '../dist/terminal/controls.js';

function setup() {
  const registry = new ActiveControlRegistry({runId:'test',sessionId:'session'});
  const calls = [];
  function register(actorId, runnerId=actorId, options={}) {
    registry.registerNative(actorId,{runnerId,scenarioId:options.scenario ?? 'cart'},{
      capabilities: options.capabilities ?? [{kind:'concurrency',unit:'virtual-users'}],
      snapshot: options.snapshot ?? (async () => ({vus:1})),
      async apply(command) {
        calls.push({actorId,command});
        return {status:options.status ?? 'applied',observed:{vus:command.target},reason:options.reason};
      },
    });
  }
  return {registry,calls,register};
}
function view(registry, command=registry.command.bind(registry)) {
  const controls={targets:()=>registry.targets(),refreshRevisions:()=>registry.refreshRevisions(),
    refreshSnapshots:()=>registry.refreshSnapshots(),command};
  const sheet=new ConcurrencySheet(controls,()=>true,()=>{},value=>JSON.stringify(value));
  const frame=()=>sheet.lines(48).join('\n');
  async function wait(expectation) {
    for(let i=0;i<200;i++) { if(expectation.test(frame()))return; await delay(5); }
    assert.match(frame(),expectation);
  }
  return {sheet,frame,wait,keys:keys=>{for(const key of keys)sheet.key(key);}};
}
async function ready(registry, ui) {
  ui.sheet.show();
  await ui.wait(/"vus":1/);
  ui.keys('a');
}

test('a confirmed fleet command shows each matching receipt, including ambiguous delivery, exactly once', async()=>{
  const {registry,calls,register}=setup();
  register('one');register('two','two',{status:'partial',reason:'one worker draining'});
  register('three','three',{status:'rejected',reason:'capacity limited'});
  register('four');register('unrelated','other',{scenario:'billing'});
  const ui=view(registry,async (id,command)=>{
    const receipt=await registry.command(id,command);
    return id==='four' ? {...receipt,correlationId:'other-command'} : receipt;
  });
  await ready(registry,ui);
  ui.keys('5\r');
  assert.match(ui.frame(),/5 requested · 4 runners · 5 planned/);
  assert.equal(calls.length,0);
  ui.keys('yyyy\r');
  await ui.wait(/Control receipts · 1 of 4 applied/);
  assert.match(ui.frame(),/one: applied/);assert.match(ui.frame(),/two: partial/);
  assert.match(ui.frame(),/one worker draining/);assert.match(ui.frame(),/three: rejected/);
  assert.match(ui.frame(),/capacity limited/);assert.match(ui.frame(),/four: outcome unknown/);
  assert.match(ui.frame(),/does not match/);ui.keys('y\ry');
  assert.deepEqual(calls.map(x=>x.actorId).sort(),['four','one','three','two']);
  assert.equal(new Set(calls.map(x=>x.command.correlationId)).size,4);
  for(const {actorId,command} of calls) {
    assert.deepEqual(command.selector,{runnerId:actorId,scenarioId:'cart'});
    assert.equal(command.target,actorId==='four'?2:1);assert.equal(command.previousRevision,0);assert.equal(command.revision,1);
  }
});

test('scope changes, membership changes and replacement registrations invalidate a prior draft or review',async()=>{
  const {registry,calls,register}=setup();register('one');register('two');
  const ui=view(registry);
  await ready(registry,ui);
  ui.keys('4\r');assert.match(ui.frame(),/4 requested · 2 runners × 2 each · 4 planned/);
  ui.keys('t\r');assert.match(ui.frame(),/enter a concurrency value/);
  ui.keys('a0\r');assert.match(ui.frame(),/0 requested · 2 runners × 0 each · 0 planned/);
  ui.keys('n3');register('third');ui.keys('\r');assert.match(ui.frame(),/Targets changed/);
  registry.unregister('third');ui.keys('3\r');assert.match(ui.frame(),/Confirm this change/);
  registry.unregister('two');register('two');await registry.refreshRevisions();await registry.refreshSnapshots();
  ui.keys('y');await ui.wait(/Targets changed/);assert.equal(calls.length,0);
});

test('incompatible units, missing capabilities and duplicate runners fail before fanout',async t=>{
  const cases=[
    ['mixed units','two',{capabilities:[{kind:'concurrency',unit:'cases'}]},/incompatible/],
    ['missing concurrency','two',{capabilities:[{kind:'stop'}]},/concurrency is unavailable/],
    ['mixed direction','two',{capabilities:[{kind:'concurrency',unit:'virtual-users',direction:'increase-only'}]},/incompatible/],
    ['duplicate runner','one',{},/same runner/],
    ['unavailable measurement','two',{snapshot:async()=>({})},/capacity or concurrency unit is unavailable/],
    ['wrong observation scope','two',{snapshot:async()=>({vus:1,runnerId:'other'})},/observed scope changed/],
  ];
  for(const [name,runner,options,expected] of cases) await t.test(name,async()=>{
    const {registry,register,calls}=setup();register('one');register('another',runner,options);
    const ui=view(registry);await ready(registry,ui);ui.keys('3\ry');
    assert.match(ui.frame(),expected);assert.equal(calls.length,0);
  });
});

test('a fresh observation failure at confirmation fences the entire fleet before any write',async()=>{
  const {registry,register,calls}=setup();let failed=false;register('one');
  register('two','two',{snapshot:async()=>{if(failed)throw Error('observation unavailable');return {vus:1};}});
  const ui=view(registry);await ready(registry,ui);ui.keys('3\r');
  assert.match(ui.frame(),/one · planned 2/);assert.match(ui.frame(),/two · planned 1/);failed=true;ui.keys('yy');await ui.wait(/observation unavailable/);
  assert.equal(calls.length,0);assert.equal(registry.history().length,0);
});

test('revision changes and cancellation during preflight prevent every fleet command',async t=>{
  await t.test('another client advances one runner',async()=>{
    const {registry,register,calls}=setup();register('one');register('two');
    const ui=view(registry);await ready(registry,ui);ui.keys('3\r');
    await registry.command('two',{runId:'test',sessionId:'session',revision:1,previousRevision:0,
      correlationId:'external',kind:'concurrency',target:2,unit:'virtual-users',selector:{runnerId:'two',scenarioId:'cart'}});
    ui.keys('y');await ui.wait(/Targets changed/);
    assert.deepEqual(calls.map(x=>x.command.correlationId),['external']);
  });
  await t.test('escape before the refreshed observation arrives',async()=>{
    const {registry,register,calls}=setup();let hold=false,release,started;
    const discovered=new Promise(resolve=>{started=resolve;});
    register('one');register('two','two',{snapshot:async()=>{
      if(hold){started();await new Promise(resolve=>{release=resolve;});}
      return {vus:1};
    }});
    const ui=view(registry);await ready(registry,ui);ui.keys('3\r');hold=true;ui.keys('y');
    await discovered;ui.keys('\x1b');assert.equal(ui.sheet.open,false);
    ui.sheet.show();release();await ui.wait(/review expired/);assert.equal(calls.length,0);
  });
});

test('journey actions require confirmation and stay on the selected scenario',async()=>{
  const {registry,calls,register}=setup();
  const capabilities=['pause','resume','stop'].map(kind=>({kind}));
  register('one','local',{capabilities});
  register('two','local',{capabilities,scenario:'billing'});
  const ui=view(registry);
  ui.sheet.show();
  await ui.wait(/"vus":1/);
  assert.doesNotMatch(ui.frame(),/Requested concurrency/);
  ui.keys('pn');
  assert.equal(calls.length,0);
  ui.keys('t');
  for(const [key,kind] of [['p','pause'],['r','resume'],['s','stop']]){
    ui.keys(key);
    assert.match(ui.frame(),new RegExp('Confirm '+kind));
    ui.keys('y');
    await ui.wait(/1 of 1 applied/);
    const {actorId,command}=calls.at(-1);
    assert.equal(actorId,'two');
    assert.equal(command.kind,kind);
    assert.deepEqual(command.selector,{scenarioId:'billing',runnerId:'local'});
    assert.equal('target' in command,false);
  }
  assert.equal(calls.length,3);
});

test('smaller fleet target shows zero shares and sums exactly before dispatch',async()=>{
  const {registry,calls,register}=setup();
  for(const name of ['z','b','a'])register(name);
  const ui=view(registry);
  await ready(registry,ui);
  ui.keys('1\r');
  assert.match(ui.frame(),/a · planned 1/);
  assert.match(ui.frame(),/b · planned 0/);
  assert.equal(calls.length,0);
  ui.keys('y');
  await ui.wait(/3 of 3 applied/);
  assert.deepEqual(Object.fromEntries(calls.map(c=>[c.actorId,c.command.target])),{a:1,b:0,z:0});
});

test('zero share on an increase-only runner blocks the entire split',async()=>{
  const {registry,calls,register}=setup();
  const options={capabilities:[{kind:'concurrency',unit:'virtual-users',direction:'increase-only'}]};
  register('one','one',options);
  register('two','two',options);
  const ui=view(registry);
  await ready(registry,ui);
  ui.keys('1\ry');
  assert.match(ui.frame(),/two supports increases only/);
  assert.equal(calls.length,0);
  assert.equal(registry.history().length,0);
});
