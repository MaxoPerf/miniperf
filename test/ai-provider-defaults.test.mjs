import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,mkdir,readFile,rm,stat,writeFile,chmod} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {stringify} from 'yaml';
import {applyAiDefaults,resolveAi,useCommand,configPath} from '../dist/journey/provider-defaults.js';

async function sandbox(t,agents=[]){
  const dir=await mkdtemp(join(tmpdir(),'mp-ai-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const bin=join(dir,'bin');
  await mkdir(bin);
  for(const name of agents){
    await writeFile(join(bin,name),'#!/bin/sh\nexit 1\n');
    await chmod(join(bin,name),0o755);
  }
  return {dir,env:{PATH:bin,XDG_CONFIG_HOME:join(dir,'xdg'),HOME:dir,TMPDIR:dir}};
}
const input=(env,extra={})=>({role:'compile',flags:{},needed:true,managed:false,detect:true,env,...extra});
const quiet=async fn=>{const log=console.log;console.log=()=>{};try{return await fn();}finally{console.log=log;}};

test('precedence: env role beats shared env beats saved config beats the first agent on PATH',async t=>{
  const {env}=await sandbox(t,['claude','codex']);
  assert.equal(resolveAi(input(env))?.settings.provider,'codex');
  await quiet(()=>useCommand(['claude','--model','m1'],env));
  assert.deepEqual(resolveAi(input(env)),{settings:{provider:'claude',model:'m1'},source:'config'});
  const shared={...env,MINIPERF_AI_PROVIDER:'local',MINIPERF_AI_MODEL:'s',MINIPERF_AI_ENDPOINT:'http://x/v1'};
  assert.deepEqual(resolveAi(input(shared))?.settings,{provider:'local',model:'s',endpoint:'http://x/v1',apiKeyEnv:undefined});
  const role={...shared,MINIPERF_COMPILE_PROVIDER:'agy'};
  assert.equal(resolveAi(input(role))?.settings.provider,'agy');
  assert.equal(resolveAi(input(role,{role:'runtime'}))?.settings.provider,'local');
});

test('flags always win and nothing is applied without a need, for managed runs or with a shared --provider',async t=>{
  const {env}=await sandbox(t,['codex']);
  const v={'compile-model':'only-a-model'};
  assert.equal(applyAiDefaults(v,{role:'compile',needed:true,managed:false,env}),false);
  assert.equal(v['compile-provider'],undefined);
  assert.equal(resolveAi(input(env,{needed:false})),undefined);
  assert.equal(resolveAi(input(env,{managed:true})),undefined);
  const shared={provider:'codex'};
  assert.equal(applyAiDefaults(shared,{role:'runtime',needed:true,managed:false,env}),false);
  assert.equal(shared['runtime-provider'],undefined);
});

test('autodetect order is codex, claude, cursor-agent as provider cursor, agy; only agent CLIs',async t=>{
  for(const [agents,want] of [[['agy','cursor-agent','claude'],'claude'],[['agy','cursor-agent'],'cursor'],[['agy'],'agy'],[[],undefined]]){
    const {env}=await sandbox(t,agents);
    assert.equal(resolveAi(input(env))?.settings.provider,want);
  }
  const {env}=await sandbox(t,['codex']);
  assert.equal(resolveAi(input(env,{detect:false})),undefined);
});

// feature: cliFlags/compile-only cliFlags/runtime-only cliFlags/show cliFlags/reset
test('ai use stores 0600 names only, supports roles, show and reset',async t=>{
  const {env}=await sandbox(t);
  const secret='sk-live-should-never-be-stored';
  await assert.rejects(useCommand(['local','--api-key-env',secret],env),/environment variable name/);
  await quiet(()=>useCommand(['local','--endpoint','http://h/v1','--model','m','--api-key-env','MY_KEY','--compile-only'],{...env,MY_KEY:secret}));
  await quiet(()=>useCommand(['codex','--runtime-only'],env));
  const file=configPath(env);
  assert.equal((await stat(file)).mode&0o777,0o600);
  const text=await readFile(file,'utf8');
  assert.doesNotMatch(text,/sk-live/);
  assert.deepEqual(JSON.parse(text),{compile:{provider:'local',model:'m',endpoint:'http://h/v1',apiKeyEnv:'MY_KEY'},runtime:{provider:'codex'}});
  assert.equal(resolveAi(input(env,{role:'runtime'}))?.settings.provider,'codex');
  await quiet(()=>useCommand(['--reset'],env));
  assert.equal(resolveAi(input({...env,PATH:''})),undefined);
});

async function cliFixture(t,agents,steps){
  const {dir,env}=await sandbox(t,agents);
  await writeFile(join(dir,'miniperf.yaml'),stringify({browser:{executablePath:join(dir,'missing-chrome')},scenarios:{shop:{steps}}}));
  const cli=(args,extra={})=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),...args],{cwd:dir,env:{...env,...extra},timeout:30000})
    .then(r=>({code:0,...r}),e=>({code:e.code,stdout:e.stdout,stderr:e.stderr}));
  return {cli};
}
const runtimeSteps=[{go:'http://127.0.0.1:9/p'},{ai:{action:'assert',mode:'runtime',instruction:'Check confirmation'}}];

test('run detects an installed agent when a step needs runtime AI and says how to save it',async t=>{
  const {cli}=await cliFixture(t,['codex'],runtimeSteps);
  const r=await cli(['run','--frozen','--json']);
  assert.match(r.stderr,/^AI provider: codex \(detected on PATH as codex\)\. Save it with: miniperf ai use codex$/m);
  assert.doesNotMatch(r.stdout,/AI provider/);
  assert.doesNotMatch(r.stderr+r.stdout,/Runtime AI requires/);
});

test('with nothing available the error names the fix commands',async t=>{
  const {cli}=await cliFixture(t,[],runtimeSteps);
  const r=await cli(['run','--frozen']);
  assert.match(r.stderr+r.stdout,/miniperf ai use codex/);
  assert.match(r.stderr+r.stdout,/miniperf ai discover/);
});

test('a project with no AI step neither needs nor detects a provider',async t=>{
  const {cli}=await cliFixture(t,['codex'],[{go:'http://127.0.0.1:9/p'}]);
  for(const args of [['run','--frozen'],['compile']]){
    const r=await cli(args);
    assert.doesNotMatch(r.stderr,/AI provider:/);
  }
});

test('saved settings apply to run and an explicit flag still wins',async t=>{
  const {cli}=await cliFixture(t,[],runtimeSteps);
  assert.equal((await cli(['ai','use','agy'])).code,0);
  const saved=await cli(['run','--frozen']);
  assert.doesNotMatch(saved.stderr+saved.stdout,/Runtime AI requires/);
  assert.match((await cli(['ai','use','--show'])).stdout,/runtime: agy/);
  const other=await cli(['run','--frozen','--runtime-provider','local','--runtime-model','m','--runtime-endpoint','http://127.0.0.1:9/v1']);
  assert.doesNotMatch(other.stderr+other.stdout,/Runtime AI requires/);
});
