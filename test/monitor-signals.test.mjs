// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {createSignalClient} from '../dist/services/monitor-signals.js';
import {createMonitoringService} from '../dist/services/monitoring.js';

const kind='orders:lag';
const config={label:'queue',metric:'lag',unit:'milliseconds',interval:'10ms',timeout:'40ms',queue:'orders'};
const options=create=>({
  monitorSources:{[kind]:{create}},
  monitorPermissions:[kind],
  onMonitoring:()=>{}
});
function fixture(poll,settings={}) {
  const values=[],gaps=[],warnings=[],failures=[];
  const cancel=new AbortController();
  const context={signal:cancel.signal,reportFailure:error=>failures.push(error)};
  const client=createSignalClient(kind,{...config,...settings},{
    ...options((settings,{timeoutMs})=>{
      assert.deepEqual(settings,{queue:'orders'});
      assert.equal(timeoutMs,Number.parseInt(config.timeout));
      return poll;
    }),
    onMonitoring:row=>values.push(row.value),
    onMonitoringGap:(source,metric)=>gaps.push([source,metric]),
    warning:text=>warnings.push(text)
  });
  return {client,cancel,context,values,gaps,warnings,failures};
}
async function bounded(work) {
  let timer;
  try {
    await Promise.race([work,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(new Error('monitor did not settle')),700);
    })]);
  } finally {clearTimeout(timer);}
}

test('deadline interrupts initial poll, records one gap, and suppresses retries until late work settles',async()=>{
  const pending=Promise.withResolvers(),recovered=Promise.withResolvers();
  let firstSignal,calls=0;
  const {client,context,values,gaps,warnings,failures}=fixture(async signal=>{
    if(++calls===1){firstSignal=signal;return pending.promise;}
    recovered.resolve();
    return 17;
  });
  try {
    await client.prepare(context);
    await bounded(client.startup(context));
    assert.equal(firstSignal.aborted,true);
    await delay(65);
    assert.equal(calls,1);
    assert.deepEqual(gaps,[['queue','lag']]);
    assert.match(warnings[0],/timed out/);
    pending.resolve(999);
    await bounded(recovered.promise);
    await delay(5);
    assert.ok(values.length && values.every(value=>value===17));
    assert.deepEqual(failures,[]);
  } finally {
    pending.resolve(0);
    await bounded(client.shutdown(context));
  }
});

test('shutdown cancels an uncooperative periodic poll, closes once and ignores its eventual rejection',async()=>{
  const pending=Promise.withResolvers(),started=Promise.withResolvers();
  let calls=0,closed=0;
  const poll=async signal=>{
    if(!calls++)return 0;
    started.resolve(signal);
    return pending.promise;
  };
  poll.close=async()=>{closed++;};
  const {client,context,values,gaps,warnings,failures}=fixture(poll);
  await client.prepare(context);
  await bounded(client.startup(context));
  await bounded(started.promise);
  try{
    await bounded(Promise.all([client.shutdown(context),client.shutdown(context)]));
    assert.ok((await started.promise).aborted);
    assert.equal(closed,1);
  }finally{pending.reject(new Error('private response'));}
  await delay(15);
  assert.deepEqual(values,[0]);
  assert.deepEqual([gaps,warnings,failures],[[],[],[]]);
  assert.equal(calls,2);
});

test('pre-cancelled sessions do not poll and external abort releases startup even when the plugin ignores it',async()=>{
  for(const pre of [true,false]){
    let count=0;
    const pending=Promise.withResolvers();
    const {client,context,cancel,values,gaps,warnings}=fixture(signal=>{
      count++;
      return pending.promise;
    });
    try {
      await client.prepare(context);
      if(pre)cancel.abort();
      const started=client.startup(context);
      await delay(1);
      cancel.abort();
      await bounded(started);
      assert.equal(count,pre?0:1);
      assert.deepEqual([values,gaps,warnings],[[],[],[]]);
    } finally {pending.resolve(1);await bounded(client.shutdown(context));}
  }
});

test('custom close is bounded, non-reentrant and redacts plugin errors',async()=>{
  for(const hung of [false,true]){
    const poll=async()=>1;
    let closes=0;
    poll.close=async()=>{closes++;if(hung)return new Promise(()=>{});throw Error('private close error');};
    const {client,context}=fixture(poll);
    await client.prepare(context);
    await client.startup(context);
    const shutdown=()=>assert.rejects(client.shutdown(context),error=>
      !error.message.includes('private') && (hung?/timed out/:/close/).test(error.message));
    await bounded(Promise.all([shutdown(),shutdown()]));
    assert.equal(closes,1);
  }
});

test('validate host grants and entire configuration before opening SDK resources',async()=>{
  let created=0,closed=0;
  const factory=()=>{
    created++;
    return Object.assign(async()=>1,{close:()=>{closed++;}});
  };
  for(const grant of [undefined,[],['lag'],kind,'another:'+kind]){
    assert.throws(()=>createSignalClient(kind,config,{...options(factory),monitorPermissions:grant}),/allow-monitor/);
  }
  assert.throws(()=>createMonitoringService({[kind]:[config,config]},options(factory)),/Duplicate/);
  assert.equal(created,0);
  const service=createMonitoringService({[kind]:[config,{...config,label:'other'}]},options(()=>{
    if(created)throw Error('private client configuration');
    return factory();
  }));
  const context={signal:new AbortController().signal};
  await assert.rejects(service.prepare(context),e=>!e.message.includes('private') && /monitor/i.test(e.message));
  assert.equal(closed,1);
});

test('malformed SDK factories, close hooks and nonfinite measurements fail without leaking details',async()=>{
  for(const bad of [{},Object.assign(async()=>1,{close:true})]){
    const {client,context}=fixture(bad);
    await assert.rejects(client.prepare(context),/monitor source/i);
  }
  for(const value of [NaN,Infinity,'10',undefined]){
    const {client,context,values,gaps}=fixture(async()=>value);
    await client.prepare(context);
    await client.startup(context);
    await client.shutdown(context);
    assert.deepEqual(values,[]);
    assert.deepEqual(gaps,[['queue','lag']]);
  }
});

test('a late resolution cannot win just because the event loop missed the timer',async()=>{
  // Mimic a plugin that performs blocking work before its first await.
  const poll=async()=>{
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,70);
    return 17;
  };
  const {client,context,values,gaps,warnings}=fixture(poll);
  await client.prepare(context);
  await client.startup(context);
  await client.shutdown(context);
  assert.deepEqual(values,[]);
  assert.deepEqual(gaps,[['queue','lag']]);
  assert.match(warnings[0],/timed out/);
});
