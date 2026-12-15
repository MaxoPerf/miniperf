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
  await stopChild(child,once(child,'close'),20,{platform:'win32',taskkill:async()=>assert.fail('no live root')});
  assert.equal(child.destroyed,1);
});
