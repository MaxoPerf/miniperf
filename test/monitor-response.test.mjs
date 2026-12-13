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
