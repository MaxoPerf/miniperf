// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {monitorChunks} from '../dist/services/monitor-response.js';

test('cancellation interrupts a stalled monitor read after headers even if the body ignores the original request signal',{timeout:2000},async()=>{
  let cancelled=0;
  const body=new ReadableStream({
    start(c){c.enqueue(Buffer.from('partial'));},
    cancel(){cancelled++;}
  });
  const control=new AbortController();
  const stream=monitorChunks(body,control.signal);
  assert.equal((await stream.next()).value.toString(),'partial');
  const read=stream.next();
  control.abort();
  await assert.rejects(read,{name:'AbortError'});
  assert.equal(cancelled,1);
  assert.equal(body.locked,false);
});

test('a stalled transport cleanup cannot block abort or retain the reader lock',{timeout:2000},async()=>{
  const cleanup=Promise.withResolvers();
  let calls=0;
  const body=new ReadableStream({cancel(){calls++;return cleanup.promise;}});
  const control=new AbortController();
  const stream=monitorChunks(body,control.signal);
  const read=stream.next();
  control.abort();
  let stalled=false;
  const timer=setTimeout(()=>{stalled=true;cleanup.resolve();},500);
  try{
    await assert.rejects(read,{name:'AbortError'});
    assert.equal(calls,1);
    assert.equal(body.locked,false);
    assert.equal(stalled,false);
  }finally{clearTimeout(timer);cleanup.resolve();}
});

test('HTTP errors settle even when a rejected response stalls cleanup',async t=>{
  const {prometheusSource}=await import('../dist/services/prometheus-source.js');
  const cleanup=Promise.withResolvers();
  let calls=0;
  t.mock.method(globalThis,'fetch',async()=>new Response(new ReadableStream({
    cancel(){calls++;return cleanup.promise;}
  }),{status:403}));
  const read=prometheusSource('prometheus',{endpoint:'http://127.0.0.1',query:'lag'});
  const timer=setTimeout(cleanup.resolve,500);
  try{
    await assert.rejects(read(AbortSignal.timeout(100)),/403/);
    assert.equal(calls,1);
  }finally{clearTimeout(timer);cleanup.resolve();}
});
