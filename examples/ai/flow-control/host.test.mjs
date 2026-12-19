import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startControlHost } from '../../../test/fixtures/control-host.mjs';

test('v3 host gates observations and acknowledgements by visit and observation', async t => {
  const host = await startControlHost([false]);
  t.after(host.close);
  const send = async frame => { const r = await fetch(host.origin, {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(frame)}); return [r.status, await r.json()]; };
  const frame = (kind, fields) => ({schemaVersion:3,kind,...fields});
  const start = frame('visit-start',{visitId:'v1',nodeId:'n1',path:'steps[0]',user:0,iteration:0,loop:[]});
  assert.equal((await send(start))[0],409);
  assert.equal((await send(frame('handshake',{capability:'aiControlV1'})))[0],200);
  assert.equal((await send(start))[0],200);
  const obs = frame('observation',{visitId:'v1',observationId:'o1',attempt:1,evidence:{status:'pending'}});
  assert.deepEqual(await send(obs),[200,frame('decision',{observationId:'o1',value:false})]);
  assert.equal((await send(frame('acknowledgement',{visitId:'v1',observationId:'wrong'})))[0],409);
  assert.equal((await send(frame('acknowledgement',{visitId:'v1',observationId:'o1',extra:true})))[0],400);
  assert.equal((await send(frame('acknowledgement',{visitId:'v1',observationId:'o1'})))[0],200);
  assert.equal((await send(frame('terminal',{visitId:'v1',observationId:'o1',outcome:'passed',bodyCount:0,skippedSlots:['then']})))[0],200);
});

test('v3 host rejects unknown, ambiguous and out-of-order frames', async t => {
  const host = await startControlHost([true, 'pending', false]);
  t.after(host.close);
  const send = async frame => (await fetch(host.origin, {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(frame)})).status;
  const f = (kind, fields = {}) => ({schemaVersion:3,kind,...fields});
  const visit = id => f('visit-start',{visitId:id,nodeId:'n',path:'steps[0]',user:0,iteration:0,loop:[]});
  const observation = (id, attempt) => f('observation',{visitId:'v',observationId:id,attempt,evidence:{status:'pending'}});
  const ack = id => f('acknowledgement',{visitId:'v',observationId:id});
  assert.equal(await send(f('__proto__')),400);
  assert.equal(await send({'schemaVersion':3,kind:'handshake','capability,kind':'aiControlV1'}),400);
  assert.equal(await send(f('handshake',{capability:'aiControlV1'})),200);
  assert.equal(await send(visit('v')),200);
  assert.equal(await send(observation('o1',2)),409);
  assert.equal(await send(ack('o1')),409);
  assert.equal(await send(observation('o1',1)),200);
  assert.equal(await send(ack('o1')),200);
  assert.equal(await send(observation('o2',2)),200);
  assert.equal(await send(ack('o2')),200);
  assert.equal(await send(observation('o1',3)),409);
  assert.equal(await send(observation('o3',4)),409);
  assert.equal(await send(observation('o3',3)),200);
  assert.equal(await send(ack('o2')),409);
  assert.equal(await send(ack('o3')),200);
  assert.equal(await send(f('terminal',{visitId:'v',observationId:'o1',outcome:'passed',bodyCount:0,skippedSlots:[]})),409);
  assert.equal(await send(visit('empty')),200);
  assert.equal(await send(f('terminal',{visitId:'empty',observationId:null,outcome:'failed',bodyCount:0,skippedSlots:[]})),200);
});
