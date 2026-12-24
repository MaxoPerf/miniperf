// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {newDeterministicRun,settleMarkers,FROZEN_TIME} from '../dist/journey/deterministic-replay.js';
import {native,serve,open} from './journey-deterministic-helpers.mjs';

const page='<title>x</title><script>document.title=[Date.now(),Math.random(),crypto.randomUUID(),crypto.getRandomValues(new Uint8Array(4)).join(".")].join("|")</script>';

async function output(t,origin,seed) {
  const session=await open(t,newDeterministicRun(seed));
  await session.page.goto(origin+'/');
  const title=await session.page.title();
  await session.close();
  return title;
}

test('two deterministic runs produce identical Date, Math.random and UUID output',native,async t=>{
  const live=await serve(t,(req,res)=>res.writeHead(200,{'content-type':'text/html'}).end(page));
  const seed='1234abcd'.repeat(8);
  const first=await output(t,live.origin,seed);
  await new Promise(ok=>setTimeout(ok,50));
  const second=await output(t,live.origin,seed);
  assert.equal(first,second);
  assert.equal(first.split('|')[0],String(FROZEN_TIME));
  assert.notEqual(await output(t,live.origin,'ffff0000'.repeat(8)),first);
});

test('settling waits out a clearing busy marker and fails naming a stuck one',native,async t=>{
  const clearing=await serve(t,(req,res)=>res.writeHead(200,{'content-type':'text/html'}).end(
    '<div aria-busy="true" id="b">loading</div><script>setTimeout(()=>b.remove(),200)</script>'));
  const session=await open(t,newDeterministicRun('ab'.repeat(32)));
  await session.page.goto(clearing.origin+'/');
  const start=Date.now();
  await settleMarkers(session.page,5000);
  assert.ok(Date.now()-start>=100);
  assert.equal(await session.page.locator('[aria-busy]').count(),0);
  const stuck=await serve(t,(req,res)=>res.writeHead(200,{'content-type':'text/html'}).end('<div aria-busy="true">loading</div>'));
  await session.page.goto(stuck.origin+'/');
  await assert.rejects(settleMarkers(session.page,500),/did not settle: .*aria-busy.* still present after 500 ms/);
});
