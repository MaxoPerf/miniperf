// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {getEventListeners} from 'node:events';
import {SharedOperations} from '../dist/journey/shared-operations.js';

function service(initial={}){
  const operations=new SharedOperations(initial);
  const controller=new AbortController();
  const apply=(input,signal=controller.signal)=>operations.apply(input,signal);
  return {
    apply,controller,
    snapshot:()=>apply({action:'snapshot'}),
    publish:(name,value)=>apply({action:'publish',name,value}),
    push:(name,value)=>apply({action:'push',name,value}),
    pop:(name,signal)=>apply({action:'pop',name,timeoutMs:1000},signal),
  };
}

test('variable aliases, broadcasts and increments share one isolated snapshot per run',async()=>{
  const initial=Object.assign(Object.create(null),{counter:3,nested:{a:[1]}});
  const {apply,snapshot,publish}=service(initial);
  initial.nested.a.push(2);
  const copy=await snapshot();
  assert.deepEqual(copy,{counter:3,nested:{a:[1]}});
  copy.nested.a.push(3);
  const waits=['shared.x','x'].map(name=>apply({action:'await',name,timeoutMs:1000}));
  const value={data:[null,false,2,'foo']};
  assert.equal(await publish('shared.x',value),null);
  const [a,b]=await Promise.all(waits);
  assert.deepEqual(a,value);
  a.data.pop();
  assert.deepEqual(b,value);
  value.data.pop();
  assert.deepEqual(await apply({action:'await',name:'x',timeoutMs:100}),b);
  assert.deepEqual(await Promise.all([2,-1,0].map(by=>apply({action:'increment',name:'shared.counter',by}))),[5,4,4]);
  assert.deepEqual(await snapshot(),{counter:4,nested:{a:[1]},x:b});
  assert.deepEqual(await service().snapshot(),{});
});

test('FIFO handles both stored jobs and waiting readers without crossing namespaces',async()=>{
  const {apply,push,pop,snapshot}=service({q:'variable'});
  const item={id:1};
  assert.equal(await push('q',item),null);
  item.id=9;
  await push('q',false);
  assert.deepEqual(await pop('q'),{id:1});
  assert.equal(await pop('q'),false);
  const leaving=new AbortController();
  const gone=assert.rejects(pop('q',leaving.signal),{name:'AbortError'});
  const readers=[pop('q'),pop('q')];
  leaving.abort();
  await gone;
  await push('q',null);
  await push('q',2);
  assert.deepEqual(await Promise.all(readers),[null,2]);
  assert.equal(await apply({action:'barrier',name:'q',count:1,timeoutMs:100}),null);
  assert.deepEqual(await snapshot(),{q:'variable'});
});

test('aborted operations cannot consume or publish and timed out waits leave no listener',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {apply,push,pop,snapshot,controller}=service();
  const waits=['await','pop','barrier'].map(action=>assert.rejects(
    apply({action,name:'x',timeoutMs:10,...(action==='barrier'&&{count:2})}),/timed out/));
  t.mock.timers.tick(10);
  await Promise.all(waits);
  assert.equal(getEventListeners(controller.signal,'abort').length,0);
  const aborted=AbortSignal.abort();
  await push('x',1);
  for(const op of [
    {action:'snapshot'},{action:'publish',name:'x',value:1},{action:'increment',name:'x',by:1},
    {action:'push',name:'x',value:2},{action:'pop',name:'x',timeoutMs:100},
  ])await assert.rejects(apply(op,aborted),{name:'AbortError'});
  assert.equal(await pop('x'),1);
  await push('x',3);
  assert.equal(await pop('x'),3);
  assert.deepEqual(await snapshot(),{});
});

test('barrier cancellation breaks only its generation and prevents stale arrivals',async()=>{
  const {apply}=service();
  const leaving=new AbortController();
  const meet=(count,signal)=>apply({action:'barrier',name:'phase',count,timeoutMs:1000},signal);
  const lost=assert.rejects(meet(3,leaving.signal),{name:'AbortError'});
  const peer=assert.rejects(meet(3),/lost a participant/);
  await assert.rejects(meet(2),/inconsistent/);
  leaving.abort();
  await Promise.all([lost,peer]);
  assert.deepEqual(await Promise.all([meet(2),meet(2)]),[null,null]);
});

test('strict operation shapes and JSON values reject invalid inputs without effects',async()=>{
  const {apply,snapshot}=service({limit:Number.MAX_SAFE_INTEGER});
  const cyclic={};
  cyclic.self=cyclic;
  let reads=0;
  const getter={get value(){reads++;return 1;}};
  for(const value of [undefined,BigInt(1),NaN,Infinity,()=>1,{foo:undefined},[undefined],Array(1),
    new Date(),new Set(),cyclic,getter]){
    for(const action of ['publish','push'])await assert.rejects(apply({action,name:'v',value}));
  }
  for(const op of [
    null,[],{},Object.create({action:'snapshot'}),{action:'read'},{action:'snapshot',name:'v'},
    {action:'publish',name:'v'},{action:'push',name:'v',value:1,extra:true},
    {action:'increment',name:'v'},{action:'increment',name:'v',by:0.1},
    {action:'increment',name:'limit',by:1},{action:'pop',name:'v',timeoutMs:2147483648},
    {action:'await',name:'v',timeoutMs:0},{action:'await',name:'v',timeoutMs:'1'},
    {action:'barrier',name:'v',count:10001,timeoutMs:1},{action:'barrier',name:'v',count:0,timeoutMs:1},
    ...['',' ','__proto__','shared.constructor','shared.','v.child','x'.repeat(257),'é'.repeat(129)]
      .map(name=>({action:'publish',name,value:'x'})),
  ])await assert.rejects(apply(op));
  assert.equal(reads,0);
  assert.deepEqual(await snapshot(),{limit:Number.MAX_SAFE_INTEGER});
  for(const initial of [null,[],{constructor:1},{x:NaN},getter])assert.throws(()=>service(initial));
  assert.equal(reads,0);
});

test('key limits and oversized values reject before mutation or delivery',async()=>{
  const full=Object.fromEntries(Array.from({length:1024},(_,i)=>['k'+i,i]));
  const {apply,publish,snapshot}=service(full);
  await assert.rejects(publish('extra',null),/capacity/);
  await assert.rejects(apply({action:'increment',name:'extra',by:1}),/capacity/);
  await assert.rejects(publish('k0','é'.repeat(32768)),/capacity/);
  assert.deepEqual(await snapshot(),full);
  await publish('shared.k0',1);
  assert.equal((await snapshot()).k0,1);
  assert.throws(()=>service({...full,extra:1}),/capacity/);
  const fresh=service();
  const reader=fresh.pop('jobs');
  await assert.rejects(fresh.push('jobs','é'.repeat(32768)),/capacity/);
  await fresh.push('jobs','delivered');
  assert.equal(await reader,'delivered');
  const waiting=fresh.apply({action:'await',name:'x',timeoutMs:1000});
  await assert.rejects(fresh.publish('x','a'.repeat(65535)),/capacity/);
  await fresh.publish('x','valid');
  assert.equal(await waiting,'valid');
});

test('snapshot accounts for JSON punctuation and counter growth before committing a change',async()=>{
  const initial={counter:9,last:''};
  for(let i=0;i<7;i++)initial['field'+i]='x'.repeat(65534);
  initial.last='x'.repeat(512*1024-Buffer.byteLength(JSON.stringify(initial)));
  const {apply,snapshot,publish}=service(initial);
  assert.throws(()=>service({...initial,last:initial.last+'x'}),/capacity/);
  await assert.rejects(publish('last',initial.last+'x'),/capacity/);
  await assert.rejects(apply({action:'increment',name:'shared.counter',by:1}),/capacity/);
  assert.deepEqual(await snapshot(),initial);
  await publish('last',initial.last.slice(1));
  assert.equal(await apply({action:'increment',name:'counter',by:1}),10);
  assert.equal(Buffer.byteLength(JSON.stringify(await snapshot())),512*1024);
});

test('queue capacity spans names and successful delivery returns both item and byte credit',async()=>{
  const {push,pop}=service();
  for(let i=0;i<1024;i++)await push('q',i);
  await assert.rejects(push('other',false),/capacity/);
  assert.equal(await pop('q'),0);
  await push('other',true);
  assert.equal(await pop('other'),true);
  const bytes=service();
  const chunk='x'.repeat(65534);
  for(let i=0;i<64;i++)await bytes.push('q',chunk);
  await assert.rejects(bytes.push('other',0),/capacity/);
  assert.equal(await bytes.pop('q'),chunk);
  await bytes.push('other',chunk);
  assert.equal(await bytes.pop('other'),chunk);
});
