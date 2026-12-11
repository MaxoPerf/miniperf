import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RuntimeAssistant } from '../dist/assistant/runtime.js';

test('enforces explicit capability, approval and budget before any browser action', async () => {
  let calls=0;
  const runtime=new RuntimeAssistant({allowed:['read','type'],maxActions:1,authorize:()=>true,executor:async()=>{calls++;return {status:'ok',value:'seen'};}});
  assert.equal((await runtime.execute({actionId:'1',kind:'type',target:'name',value:'x',confirmed:false},new AbortController().signal)).status,'refused');
  assert.equal(calls,0);
  assert.equal((await runtime.execute({actionId:'2',kind:'read',target:'name'},new AbortController().signal)).status,'ok');
  assert.equal((await runtime.execute({actionId:'3',kind:'read',target:'name'},new AbortController().signal)).status,'refused');
  assert.equal(calls,1);
});

test('uncertain timed-out actions are never retried, including duplicate action IDs', async () => {
  let calls=0;
  const runtime=new RuntimeAssistant({allowed:['act'],maxActions:3,authorize:()=>true,timeoutMs:10,executor:async()=>{calls++; await new Promise(resolve=>setTimeout(resolve,30)); return {status:'ok'};}});
  const action={actionId:'x',kind:'act',target:'button',confirmed:true};
  const first=await runtime.execute(action,new AbortController().signal);
  assert.equal(first.status,'uncertain');
  assert.equal((await runtime.execute(action,new AbortController().signal)).status,'uncertain');
  assert.equal((await runtime.execute({...action,target:'different'},new AbortController().signal)).status,'refused');
  assert.equal(calls,1);
});

test('maps assertion failure separately from unavailable provider and cancellation', async () => {
  const runtime=new RuntimeAssistant({allowed:['assert','read'],maxActions:2,authorize:()=>true,executor:async()=>({status:'assertion_failed',message:'not visible'})});
  assert.equal((await runtime.execute({actionId:'a',kind:'assert',target:'element'},new AbortController().signal)).status,'assertion_failed');
  const controller=new AbortController(); controller.abort();
  assert.equal((await runtime.execute({actionId:'b',kind:'read',target:'element'},controller.signal)).status,'cancelled');
  const offline=new RuntimeAssistant({allowed:['read'],maxActions:1,authorize:()=>true});
  assert.equal((await offline.execute({actionId:'c',kind:'read',target:'element'},new AbortController().signal)).status,'unavailable');
});
