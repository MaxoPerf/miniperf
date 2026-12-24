// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
import {BrowserSessionManager,SessionError,sessionProviderKinds} from '@maxoperf/miniperf';

const never=new AbortController().signal;
/** A fake provider that records every call. `caps` overrides what it claims to support. */
function fake(kind,id,caps={}) {
  const calls=[];
  let next=0;
  const provider={kind,id,calls,
    capabilities:()=>({browsers:['chromium','firefox'],install:false,pause:true,takeover:true,video:true,trace:true,har:true,...caps}),
    discover:async()=>[{browser:'chromium',version:'1',installed:true}],
    launch:async request=>{calls.push('launch');return {id:id+'-'+(++next),browser:request.browser,endpoint:'ws://fake/'+next};},
    pause:async s=>{calls.push('pause:'+s);},takeover:async s=>{calls.push('takeover:'+s);},resume:async s=>{calls.push('resume:'+s);},
    close:async s=>{calls.push('close:'+s);}};
  return provider;
}
const code=expected=>error=>error instanceof SessionError&&error.code===expected;

test('every provider kind reports its capabilities and discovers browsers',async()=>{
  const providers=sessionProviderKinds.map(kind=>fake(kind,kind));
  const manager=new BrowserSessionManager(providers);
  assert.deepEqual(manager.report().map(r=>r.kind),[...sessionProviderKinds]);
  for(const kind of sessionProviderKinds){
    assert.deepEqual(manager.report().find(r=>r.id===kind).browsers,['chromium','firefox']);
    assert.equal((await manager.discover(kind,never))[0].browser,'chromium');
  }
});

test('launch, inspect, pause, takeover, resume and close walk the state machine',async()=>{
  const p=fake('fleet','fleet');
  const manager=new BrowserSessionManager([p]);
  const info=await manager.launch('fleet',{browser:'chromium'},never);
  assert.equal(info.state,'running');assert.equal(info.endpoint,'ws://fake/1');
  await manager.pause(info.id);assert.equal(manager.inspect(info.id).state,'paused');
  await manager.takeover(info.id);assert.equal(manager.inspect(info.id).state,'takenOver');
  await assert.rejects(manager.pause(info.id),code('state'));
  await manager.resume(info.id);assert.equal(manager.inspect(info.id).state,'running');
  await assert.rejects(manager.resume(info.id),code('state'));
  await manager.close(info.id);await manager.close(info.id);
  assert.deepEqual(p.calls,['launch','pause:fleet-1','takeover:fleet-1','resume:fleet-1','close:fleet-1']);
  assert.throws(()=>manager.inspect(info.id),code('closed'));
  await assert.rejects(manager.takeover('nope'),code('unknown-session'));
});

test('operations a provider does not support are refused, not ignored',async()=>{
  const p=fake('attached','attached',{pause:false,takeover:false,install:false});
  const manager=new BrowserSessionManager([p]);
  const {id}=await manager.launch('attached',{browser:'chromium'},never);
  await assert.rejects(manager.pause(id),code('unsupported'));
  await assert.rejects(manager.takeover(id),code('unsupported'));
  await assert.rejects(manager.install('attached','chromium',never),code('unsupported'));
  await assert.rejects(manager.launch('attached',{browser:'webkit'},never),code('unsupported'));
  await assert.rejects(manager.launch('missing',{browser:'chromium'},never),code('unavailable'));
  assert.deepEqual(p.calls,['launch']);
});

test('install runs only for a provider that declares it',async()=>{
  const p=fake('downloaded','dl',{install:true});
  p.install=async browser=>({browser,installed:true});
  const manager=new BrowserSessionManager([p]);
  assert.deepEqual(await manager.install('dl','firefox',never),{browser:'firefox',installed:true});
});

test('an expired lease closes the session through the provider and refuses later calls',async()=>{
  const p=fake('third-party','tp');
  const manager=new BrowserSessionManager([p]);
  const {id}=await manager.launch('tp',{browser:'chromium',leaseMs:20},never);
  assert.equal(typeof manager.inspect(id).leaseExpiresAt,'number');
  await sleep(60);
  assert.deepEqual(p.calls,['launch','close:tp-1']);
  assert.throws(()=>manager.inspect(id),code('lease-expired'));
  await assert.rejects(manager.takeover(id),code('lease-expired'));
  await manager.close(id);
  assert.deepEqual(p.calls,['launch','close:tp-1']);
});

test('lease expiry is also enforced lazily from the injected clock',async()=>{
  let now=1000;
  const p=fake('fleet','f',{maxLeaseMs:5000});
  const manager=new BrowserSessionManager([p],()=>now);
  const {id,leaseExpiresAt}=await manager.launch('f',{browser:'chromium'},never);
  assert.equal(leaseExpiresAt,6000);
  now=6000;
  assert.throws(()=>manager.inspect(id),code('lease-expired'));
  await assert.rejects(manager.launch('f',{browser:'chromium',leaseMs:9000},never),code('unsupported'));
  await assert.rejects(manager.launch('f',{browser:'chromium',leaseMs:-1},never),code('state'));
  await manager.closeAll();
});

test('closeAll closes every open session and rejects duplicate or unknown providers',async()=>{
  const a=fake('installed','a');
  const manager=new BrowserSessionManager([a]);
  await manager.launch('a',{browser:'chromium'},never);await manager.launch('a',{browser:'firefox'},never);
  await manager.closeAll();
  assert.deepEqual(a.calls.filter(c=>c.startsWith('close')).sort(),['close:a-1','close:a-2']);
  assert.throws(()=>new BrowserSessionManager([a,fake('fleet','a')]),/Duplicate/);
  assert.throws(()=>new BrowserSessionManager([{...fake('x','b'),kind:'webdriver'}]),/Unknown session provider kind/);
});

for(const action of ['pause','takeover','resume']) for(const terminal of ['closed','lease-expired']){
  test(`late ${action} cannot reopen a ${terminal} session`,async()=>{
    // A provider reply used to restore a live state after close or expiry.
    // The operation must reject, keep the endpoint inaccessible and release only once.
    const provider=fake('third-party','tp');
    let now=0,finish;
    provider[action]=()=>new Promise(resolve=>{finish=resolve;});
    const manager=new BrowserSessionManager([provider],()=>now);
    const {id}=await manager.launch('tp',{browser:'chromium',leaseMs:60_000},never);
    if(action==='resume')await manager.pause(id);
    const pending=manager[action](id);
    if(terminal==='closed')await manager.close(id);
    else now=60_000;
    finish();
    await assert.rejects(pending,code(terminal));
    assert.throws(()=>manager.inspect(id),code(terminal));
    await manager.closeAll();
    assert.equal(provider.calls.filter(call=>call==='close:'+id).length,1);
  });
}

test('a late reply cannot change a replacement that uses the same provider ID',async()=>{
  const provider=fake('third-party','tp');
  let finish;
  provider.pause=()=>new Promise(resolve=>{finish=resolve;});
  provider.launch=async()=>({id:'reused',browser:'chromium'});
  const manager=new BrowserSessionManager([provider]);
  const {id}=await manager.launch('tp',{browser:'chromium'},never);
  const old=manager.pause(id);
  await manager.close(id);
  await manager.launch('tp',{browser:'chromium'},never);
  finish();
  await assert.rejects(old,code('closed'));
  assert.equal(manager.inspect(id).state,'running');
  await manager.closeAll();
  assert.equal(provider.calls.filter(call=>call==='close:'+id).length,2);
});

for(const terminal of ['closed','expired']) for(const fails of [false,true]){
  test(`concurrent cleanup joins ${terminal} provider close${fails?' failure':''}`,async()=>{
    const provider=fake('fleet','join');
    let now=0,resolveClose,rejectClose;
    const failure=new Error('cleanup failed');
    provider.close=id=>{provider.calls.push('close:'+id);return new Promise((resolve,reject)=>{resolveClose=resolve;rejectClose=reject;});};
    const manager=new BrowserSessionManager([provider],()=>now);
    const {id}=await manager.launch('join',{browser:'chromium',leaseMs:60_000},never);
    let first;
    if(terminal==='closed') first=manager.close(id);
    else {now=60_000;assert.throws(()=>manager.inspect(id),code('lease-expired'));}
    const second=manager.close(id), all=manager.closeAll();
    const pending=[...(first?[first]:[]),second,all];
    let settled=0;
    const observations=pending.map(p=>p.then(()=>{settled++;return null;},e=>{settled++;return e;}));
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(settled,0);
    assert.throws(()=>manager.inspect(id),code('closed'));
    assert.equal(provider.calls.filter(call=>call==='close:'+id).length,1);
    if(fails) rejectClose(failure); else resolveClose();
    assert.deepEqual(await Promise.all(observations),pending.map(()=>fails?failure:null));
    await manager.close(id);
    await manager.closeAll();
  });
}

for(const terminal of ['closed','expired']) for(const fails of [false,true]){
  test(`reused ID preserves pending ${terminal} cleanup${fails?' failure':''}`,async()=>{
    const provider=fake('fleet','reuse');
    let now=0,current=0,resolveOld,rejectOld;
    const closed=[];
    const failure=new Error('old cleanup failed');
    provider.launch=async()=>{current++;return {id:'same',browser:'chromium',endpoint:`ws://fake/${current}`};};
    provider.close=()=>{
      closed.push(current);
      if(current===1) return new Promise((resolve,reject)=>{resolveOld=resolve;rejectOld=reject;});
      return Promise.resolve();
    };
    const manager=new BrowserSessionManager([provider],()=>now);
    await manager.launch('reuse',{browser:'chromium',leaseMs:60_000},never);
    let first;
    if(terminal==='closed') first=manager.close('same').then(()=>null,e=>e);
    else {now=60_000;assert.throws(()=>manager.inspect('same'),code('lease-expired'));}
    const replacement=manager.launch('reuse',{browser:'chromium'},never);
    assert.deepEqual(closed,[1]);
    await replacement;
    let settled=false;
    const all=manager.closeAll().then(()=>{settled=true;return null;},e=>{settled=true;return e;});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(settled,false);
    assert.deepEqual(closed,[1,2]);
    if(fails) rejectOld(failure); else resolveOld();
    assert.equal(await all,fails?failure:null);
    if(first) assert.equal(await first,fails?failure:null);
    await manager.closeAll();
  });
}

test('synchronous provider close failures are shared and cleared',async()=>{
  const provider=fake('fleet','sync');
  const failure=new Error('synchronous failure');
  provider.close=()=>{throw failure;};
  const manager=new BrowserSessionManager([provider]);
  const {id}=await manager.launch('sync',{browser:'chromium'},never);
  const first=manager.close(id),second=manager.close(id),all=manager.closeAll();
  for(const result of await Promise.allSettled([first,second,all])){
    assert.equal(result.status,'rejected');assert.equal(result.reason,failure);
  }
  await manager.closeAll();
});
