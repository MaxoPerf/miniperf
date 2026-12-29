// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,mkdir,readFile,rm,stat,writeFile,chmod} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {stringify} from 'yaml';
import {applyAiDefaults,expandProfile,resolveAi,useCommand,configPath} from '../dist/journey/provider-defaults.js';
import {validate} from '../dist/schemas/index.js';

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

test('ai use stores 0600 names only, supports roles, show and reset',async t=>{
  const {env}=await sandbox(t,['codex']);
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
  const {cli}=await cliFixture(t,['agy'],runtimeSteps);
  assert.equal((await cli(['ai','use','agy'])).code,0);
  const saved=await cli(['run','--frozen']);
  assert.doesNotMatch(saved.stderr+saved.stdout,/Runtime AI requires/);
  assert.match((await cli(['ai','use','--show'])).stdout,/runtime: agy/);
  const other=await cli(['run','--frozen','--runtime-provider','local','--runtime-model','m','--runtime-endpoint','http://127.0.0.1:9/v1']);
  assert.doesNotMatch(other.stderr+other.stdout,/Runtime AI requires/);
});

const capture=async fn=>{const log=console.log,lines=[];console.log=line=>lines.push(line);try{await fn();}finally{console.log=log;}return lines.join('\n');};
const gateway={provider:'byo',model:'M',endpoint:'https://models.example.com/v1',apiKeyEnv:'MY_KEY',apiKeyHeader:'X-Api-Key'};
const gatewayArgs=['gateway','--provider','byo','--endpoint',gateway.endpoint,'--model','M','--api-key-env','MY_KEY','--api-key-header','X-Api-Key'];
const saved=async env=>JSON.parse(await readFile(configPath(env),'utf8'));
const put=async(env,config)=>{await mkdir(join(env.XDG_CONFIG_HOME,'miniperf'),{recursive:true});await writeFile(configPath(env),typeof config==='string'?config:JSON.stringify(config));};

test('a 0.1.1 config keeps its defaults when a profile is saved, shown, activated, redefined and reset',async t=>{
  const {env}=await sandbox(t);
  const old={compile:{provider:'codex',model:'m1'},runtime:{provider:'agy'}};
  await put(env,old);
  await quiet(()=>useCommand(gatewayArgs,env));
  assert.deepEqual(await saved(env),{...old,profiles:{gateway}});
  assert.equal((await stat(configPath(env))).mode&0o777,0o600);
  const all=JSON.parse(await capture(()=>useCommand(['--show','--json'],env)));
  const {$schema,schemaVersion,...shape}=all;
  assert.deepEqual(validate('ai-settings','1.0.0',all),[]);
  assert.deepEqual(shape,{file:configPath(env),...old,profiles:{gateway}});
  const one=JSON.parse(await capture(()=>useCommand(['--show','gateway','--json'],env)));
  assert.deepEqual(validate('ai-settings','1.0.0',one),[]);
  assert.deepEqual(one.profiles,{gateway});
  assert.equal(one.compile,undefined);
  assert.match(await capture(()=>useCommand(['--show'],env)),/compile: codex[\s\S]*profile gateway: byo/);
  assert.match(await capture(()=>useCommand(['--show','gateway'],env)),/^profile gateway: byo .*\$MY_KEY/);

  await quiet(()=>useCommand(['gateway','--compile-only'],env));
  assert.deepEqual((await saved(env)).compile,{...gateway,profile:'gateway'});
  assert.deepEqual((await saved(env)).runtime,old.runtime);
  await quiet(()=>useCommand(['gateway','--provider','openai','--model','n'],env));
  assert.deepEqual((await saved(env)).compile,{provider:'openai',model:'n',profile:'gateway'});
  const before=await readFile(configPath(env),'utf8');
  await assert.rejects(useCommand(['gateway','--provider','maxoperf'],env),/maxoperf/);
  assert.equal(await readFile(configPath(env),'utf8'),before);
  await quiet(()=>useCommand(['free','--provider','maxoperf','--runtime-only'],env));
  assert.deepEqual((await saved(env)).runtime,{provider:'maxoperf',profile:'free'});

  const reset=JSON.parse(await capture(()=>useCommand(['--reset','gateway','--json'],env)));
  assert.deepEqual(validate('ai-settings','1.0.0',reset),[]);
  assert.equal(reset.reset,true);
  assert.equal(reset.profile,'gateway');
  assert.deepEqual(await saved(env),{runtime:{provider:'maxoperf',profile:'free'},profiles:{free:{provider:'maxoperf'}}});
});

test('invalid profile names and fields are rejected and leave the file unchanged',async t=>{
  const {env}=await sandbox(t);
  await quiet(()=>useCommand(gatewayArgs,env));
  await quiet(()=>useCommand(['free','--provider','maxoperf'],env));
  const before=await readFile(configPath(env),'utf8');
  const profile=(provider,...rest)=>['p','--provider',provider,...rest];
  for(const args of [
    ['codex','--provider','codex'],['Bad','--provider','codex'],['-x','--provider','codex'],['a'.repeat(65),'--provider','codex'],
    ...['codex','claude','cursor','agy'].flatMap(kind=>[profile(kind,'--endpoint','https://h/v1'),profile(kind,'--stream'),profile(kind,'--api-key-env','K','--api-key-header','X')]),
    profile('agy','--api-key-env','K'),
    profile('maxoperf','--model','m'),profile('maxoperf','--api-key-env','K'),profile('maxoperf','--stream'),profile('maxoperf','--endpoint','https://h/v1'),profile('maxoperf','--api-key-header','X'),
    profile('anthropic','--stream'),profile('plugin:pkg#a:b','--stream'),profile('byo','--api-key-header','X'),
    profile('byo','--api-key-env','sk-not-a-name'),profile('gateway'),profile('nosuch'),profile(' '),
    ...['https://u:p@h/v1','https://h/v1?k=1','https://h/v1#f','http://h/v1','nonsense'].map(url=>profile('byo','--endpoint',url)),
    profile('local','--endpoint','https://h/v1'),
    ['gateway','--model','other'],['free'],['free','--compile-only'],
    ['--show','nosuch'],['--reset','nosuch'],['--show','constructor'],['--reset','gateway','--model','m'],['--show','--provider','byo'],
  ])await assert.rejects(quiet(()=>useCommand(args,env)),Error,args.join(' '));
  assert.equal(await readFile(configPath(env),'utf8'),before);
  await quiet(()=>useCommand(['free','--runtime-only'],env));
  assert.equal((await saved(env)).runtime.profile,'free');
});

test('legacy saves keep profiles and write no marker',async t=>{
  const {env}=await sandbox(t,['codex']);
  await quiet(()=>useCommand(gatewayArgs,env));
  await quiet(()=>useCommand(['codex','--compile-only'],env));
  assert.deepEqual(await saved(env),{compile:{provider:'codex'},profiles:{gateway}});
  const hints=[],error=console.error;
  console.error=m=>hints.push(m);
  try{await quiet(()=>useCommand(['unknown-thing','--runtime-only'],env));}finally{console.error=error;}
  assert.deepEqual(hints,['unknown provider or profile "unknown-thing" saved as a legacy provider']);
  assert.deepEqual((await saved(env)).runtime,{provider:'unknown-thing'});
});

test('expandProfile returns kinds untouched and overlays a saved profile without leaking its key',async t=>{
  const {env}=await sandbox(t);
  await put(env,'{broken');
  for(const provider of ['codex','plugin:pkg#a:b'])assert.deepEqual(expandProfile({provider,model:'m'},env),{provider,model:'m'});
  await put(env,{compile:{provider:'codex'},profiles:{gateway,claudeapi:{provider:'anthropic',model:'c',apiKeyEnv:'A_KEY'},bad:{provider:'nosuch'},worse:null}});
  assert.equal(resolveAi(input(env))?.settings.provider,'codex');
  assert.deepEqual(expandProfile({provider:'gateway'},env),gateway);
  assert.deepEqual(expandProfile({provider:'gateway',model:'o',endpoint:undefined,stream:true},env),{...gateway,model:'o',stream:true});
  assert.deepEqual(expandProfile({provider:'gateway',endpoint:gateway.endpoint},env),gateway);
  const other='https://other.example.com/v1';
  assert.deepEqual(expandProfile({provider:'gateway',endpoint:other},env),{provider:'byo',model:'M',endpoint:other});
  assert.deepEqual(expandProfile({provider:'gateway',endpoint:other,apiKeyEnv:'B'},env),{provider:'byo',model:'M',endpoint:other,apiKeyEnv:'B'});
  assert.throws(()=>expandProfile({provider:'claudeapi',endpoint:other},env),/--endpoint differs from AI profile "claudeapi", so its key is not reused\. Pass --api-key-env\./);
  for(const provider of ['nosuch','constructor'])assert.throws(()=>expandProfile({provider},env),{message:`Unknown provider or profile "${provider}". Run miniperf ai use --show.`});
  for(const provider of ['bad','worse'])assert.throws(()=>expandProfile({provider},env),new RegExp('AI profile "'+provider+'"'));
});

test('ai use refuses an agent whose command is not installed and saves nothing',async t=>{
  for(const [kind,command] of [['codex','codex'],['claude','claude'],['cursor','cursor-agent'],['agy','agy']]){
    const {env}=await sandbox(t);
    await assert.rejects(quiet(()=>useCommand([kind],env)),{message:`${command} is not installed, so nothing was saved. Install it and run this again. Installed agents: miniperf ai discover`});
    await assert.rejects(stat(configPath(env)),{code:'ENOENT'});
    await assert.rejects(quiet(()=>useCommand(['--json',kind],env)),/is not installed/);
    await assert.rejects(stat(configPath(env)),{code:'ENOENT'});
  }
});

test('ai use refuses a profile and a saved profile that need a missing command, and keeps the file',async t=>{
  const {env}=await sandbox(t);
  await quiet(()=>useCommand(gatewayArgs,env));
  const before=await readFile(configPath(env),'utf8');
  await assert.rejects(quiet(()=>useCommand(['p','--provider','claude'],env)),/claude is not installed/);
  assert.equal(await readFile(configPath(env),'utf8'),before);
  const {env:withAgent}=await sandbox(t,['claude']);
  await quiet(()=>useCommand(['p','--provider','claude'],withAgent));
  await rm(join(withAgent.PATH,'claude'));
  const kept=await readFile(configPath(withAgent),'utf8');
  await assert.rejects(quiet(()=>useCommand(['p'],withAgent)),/claude is not installed/);
  assert.equal(await readFile(configPath(withAgent),'utf8'),kept);
});

test('ai use saves an installed agent, cursor through cursor-agent, and needs no command for the other providers',async t=>{
  const {env}=await sandbox(t,['cursor-agent','codex']);
  await quiet(()=>useCommand(['cursor'],env));
  await quiet(()=>useCommand(['codex','--runtime-only'],env));
  assert.deepEqual(await saved(env),{compile:{provider:'cursor'},runtime:{provider:'codex'}});
  const {env:bare}=await sandbox(t);
  for(const args of [['local','--model','m','--endpoint','http://127.0.0.1:1/v1'],['maxoperf','--runtime-only'],['openai','--model','m','--api-key-env','K']]){
    await quiet(()=>useCommand(args,bare));
    assert.equal((await saved(bare))[args[1]==='--runtime-only'?'runtime':'compile'].provider,args[0]);
  }
});

test('ai use saves claude when only an npm shim is on PATH, as on Windows',async t=>{
  const {env}=await sandbox(t);
  const target=join(env.PATH,'node_modules','@anthropic-ai','claude-code','bin');
  await mkdir(target,{recursive:true});
  await writeFile(join(target,'claude.exe'),'');
  // The text npm writes into claude.cmd, ending with the line that starts the program.
  await writeFile(join(env.PATH,'claude.cmd'),'@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\n'+
    '"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*\r\n');
  // The Windows lookup, also on the other systems: it reads the platform when it runs.
  const platform=Object.getOwnPropertyDescriptor(process,'platform');
  Object.defineProperty(process,'platform',{...platform,value:'win32'});
  t.after(()=>Object.defineProperty(process,'platform',platform));
  await quiet(()=>useCommand(['claude'],env));
  assert.deepEqual(await saved(env),{compile:{provider:'claude'},runtime:{provider:'claude'}});
});
