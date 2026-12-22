import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {compileSteps} from '../dist/journey/compile.js';

function setup(t){
  const dir=mkdtempSync(join(tmpdir(),'secret-words-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(join(dir,'login.yaml'),'scenarios: {}');
  const asked=[];
  const compile=(instruction,actions)=>compileSteps([{ai:instruction}],{file:join(dir,'login.yaml'),scenario:'login',frozen:false,signal:t.signal,
    provider:async prompt=>{asked.push(prompt);return actions;}});
  return {asked,compile,lock:join(dir,'login.lock.yaml')};
}
const type=(css,name)=>({type:{css,value:'${secret.'+name+'}'}});
const click={click:{css:'#go'}};

test('natural sentences that name a secret reach the provider with the reference only',async t=>{
  const s=setup(t);
  const user=type('#user','USER'),pass=type('#password','PASS'),pin=type('#pin','PIN'),token=type('#token','TOKEN');
  for(const [sentence,actions] of [
    ['Log in as ${secret.USER} with password ${secret.PASS}',[user,pass]],
    ['Sign in with ${secret.USER} with password ${secret.PASS} and click button "Sign in"',[user,pass,click]],
    ['Use ${secret.PIN} as the PIN',[pin]],
    ['Enter ${secret.PIN} as the PIN and click #go',[pin,click]],
    ['Fill in the password field with ${secret.PASS}',[pass]],
    ['Type ${secret.TOKEN} as the access token',[token]],
  ])await s.compile(sentence,actions);
  assert.equal(s.asked.length,6);
});

test('a literal beside a reference is refused before any provider call',async t=>{
  const s=setup(t);
  for(const sentence of ['Log in as ${secret.USER} with password hunter2','Use hunter2 as the password',
    'Fill in the password field with ${secret.PASS} then type hunter2','Sign in with password ${secret.PASS} hunter2'])
    await assert.rejects(s.compile(sentence,[click]),/use a secret reference for sensitive instructions/,sentence);
  assert.deepEqual(s.asked,[]);
});

test('a new result must type each named secret as a whole value and use it nowhere else',async t=>{
  const s=setup(t),sentence='Log in as ${secret.USER} with password ${secret.PASS}';
  const user=type('#user','USER'),pass=type('#password','PASS');
  for(const actions of [[user],[user,{type:{css:'#password',value:'x${secret.PASS}'}}],
    [user,pass,{assertText:{css:'#note',expected:'${secret.PASS}'}}],[click]])
    await assert.rejects(s.compile(sentence,actions),/as the whole value of a type action|invalid or unsafe compiled action/);
  assert.equal(existsSync(s.lock),false);
});
