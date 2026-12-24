// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {stringify} from 'yaml';

const exec=promisify(execFile);
const bin=resolve('dist/cli.js');
const WARNING='Warning: 1 runtime AI step runs for each of 11 users and will slow the test and add provider load. Move it to a compiled step: write the check as a normal sentence (ai: "...") or an explicit assert/request, run miniperf compile, then replay with --frozen.';

async function project(t,concurrency,steps){
  const cwd=await mkdtemp(join(process.cwd(),'.runtime-ai-warn-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const file=join(cwd,'journey.yaml');
  await writeFile(file,stringify({execution:[{scenario:'shop',concurrency}],scenarios:{shop:{steps}}}));
  return file;
}
const runtimeStep=[{mode:'runtime',ai:{instruction:'Check the cart total',action:'assert'}}];
const run=(args,env={})=>exec(process.execPath,[bin,...args],{env:{...process.env,MINIPERF_RUNTIME_AI_WARN_USERS:'',...env}}).catch(error=>error);
const count=text=>text.split('Warning: ').length-1;

test('plan warns once on stderr above 10 users and keeps json stdout clean',async t=>{
  const file=await project(t,11,runtimeStep);
  const text=await run(['plan',file]);
  assert.equal(count(text.stderr),1);
  assert.ok(text.stderr.includes(WARNING),text.stderr);
  const json=await run(['plan',file,'--json']);
  assert.equal(count(json.stderr),1);
  assert.ok(!json.stdout.includes('Warning'));
  assert.doesNotThrow(()=>JSON.parse(json.stdout));
});

test('plan does not warn at 10 users or without a runtime step',async t=>{
  assert.equal(count((await run(['plan',await project(t,10,runtimeStep)])).stderr),0);
  assert.equal(count((await run(['plan',await project(t,50,[{open:'https://example.com'}])])).stderr),0);
});

test('the threshold is overridable by MINIPERF_RUNTIME_AI_WARN_USERS',async t=>{
  const file=await project(t,3,runtimeStep);
  assert.equal(count((await run(['plan',file],{MINIPERF_RUNTIME_AI_WARN_USERS:'2'})).stderr),1);
  assert.equal(count((await run(['plan',file])).stderr),0);
});

test('run warns once before it starts, above 10 users only',async t=>{
  const big=await run(['run',await project(t,11,runtimeStep)]);
  assert.equal(count(big.stderr),1);
  assert.ok(big.stderr.includes('for each of 11 users'));
  assert.equal(count((await run(['run',await project(t,10,runtimeStep)])).stderr),0);
});

test('native API plan and run warn above 10 users, not below',async t=>{
  const cwd=await mkdtemp(join(process.cwd(),'.runtime-ai-warn-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const write=async(users,name)=>{
    const file=join(cwd,name+'.yaml');
    await writeFile(file,stringify({version:1,execution:[{executor:'http',scenario:'books',concurrency:users}],scenarios:{books:{steps:[
      {id:'lookup',request:{method:'GET',url:'http://127.0.0.1:9/',status:200}},
      {id:'ok',ai:{mode:'runtime',action:'assert',instruction:'Is it available?'}}]}}}));
    return file;
  };
  const plan=await run(['plan',await write(11,'big'),'--executor','k6']);
  assert.equal(count(plan.stderr),1);
  assert.ok(plan.stderr.includes(WARNING),plan.stderr);
  assert.equal(count((await run(['plan',await write(10,'small'),'--executor','k6'])).stderr),0);
  const launched=await run(['run',await write(11,'run'),'--executor','k6','--allow-generated']);
  assert.equal(count(launched.stderr),1);
});
