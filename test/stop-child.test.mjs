// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter,once} from 'node:events';
import {stopChild} from '../dist/stop-child.js';

function fake(exitCode=null) {
  const child=Object.assign(new EventEmitter(),{pid:4321,exitCode,signalCode:null,killed:[],destroyed:0});
  child.kill=signal=>{child.killed.push(signal);child.emit('close');};
  child.stdout={destroy:()=>{child.destroyed++;child.emit('close');}};
  return child;
}

test('Windows cancellation kills the whole process tree',async()=>{
  const child=fake(),trees=[];
  await stopChild(child,once(child,'close'),50,{platform:'win32',taskkill:async pid=>{trees.push(pid);child.emit('close');}});
  assert.deepEqual(trees,[4321]);
  assert.deepEqual(child.killed,[]);
});

test('Windows falls back to the child when taskkill fails',async()=>{
  const child=fake();
  await stopChild(child,once(child,'close'),50,{platform:'win32',taskkill:async()=>{throw Error('missing');}});
  assert.deepEqual(child.killed,['SIGKILL']);
});

test('Windows releases pipes held by orphans of an exited child',async()=>{
  const child=fake(0);
  await stopChild(child,once(child,'close'),20,{platform:'win32',taskkill:async()=>assert.fail('no live root'),orphans:async()=>[]});
  assert.equal(child.destroyed,1);
});

test('Windows ends the workers an exited launcher left behind',async()=>{
  const child=fake(0),trees=[];
  await stopChild(child,once(child,'close'),20,{platform:'win32',orphans:async pid=>pid===4321?[11,12]:[],
    taskkill:async pid=>{trees.push(pid);if(pid===11) throw Error('already gone');}});
  assert.deepEqual(trees,[11,12]);
});

test('Windows reports a failed orphan lookup after releasing the pipes',async()=>{
  const child=fake(0);
  await assert.rejects(stopChild(child,once(child,'close'),20,{platform:'win32',taskkill:async()=>{},orphans:async()=>{throw Error('no powershell');}}),/no powershell/);
  assert.equal(child.destroyed,1);
});
