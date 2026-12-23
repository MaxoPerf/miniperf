import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {chmod,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const path=relative=>fileURLToPath(new URL(relative,import.meta.url));
const cli=path('../dist/cli.js'),library=new URL('../dist/journey/provider-defaults.js',import.meta.url).href;
const commands={codex:'codex',claude:'claude',cursor:'cursor-agent',agy:'agy'};
const KEY='sk-test-value-never-saved';

// Fake agent commands on a private PATH. Nothing here can reach a real provider.
async function sandbox(t,agents={},extra={}){
  const dir=await mkdtemp(join(tmpdir(),'mp-choice-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const bin=join(dir,'bin'),log=join(dir,'requests'),config=join(dir,'xdg/miniperf/config.json');
  await mkdir(bin);
  await writeFile(log,'');
  for(const [name,mode] of Object.entries(agents)){
    const file=join(bin,commands[name]);
    await writeFile(file,`#!${process.execPath}
const fs=require('node:fs');
let input='';
process.stdin.on('data',chunk=>input+=chunk).on('end',()=>{
  fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({name:${JSON.stringify(name)},pid:process.pid,input})+'\\n');
  const mode=${JSON.stringify(mode)};
  if(mode==='hangs')return setInterval(()=>{},1000);
  if(mode==='logged-out'){process.stderr.write('Not logged in');process.exitCode=1;return;}
  console.log(JSON.stringify({steps:[{click:{css:input.match(/#probe-[0-9a-f]{8}/)?.[0]??'#none'}}]}));
});
`);
    await chmod(file,0o755);
  }
  const env={PATH:bin,HOME:dir,XDG_CONFIG_HOME:join(dir,'xdg'),TMPDIR:dir,NO_COLOR:'1',...extra};
  const requests=async()=>(await readFile(log,'utf8')).split('\n').filter(Boolean).map(line=>JSON.parse(line));
  const saved=()=>readFile(config,'utf8').then(JSON.parse,error=>{if(error.code==='ENOENT')return undefined;throw error;});
  return {dir,env,requests,saved,log};
}

/** A loopback-free stand-in for the HTTP API: the process's own fetch answers and records the call. */
async function fakeApi(box){
  const file=join(box.dir,'api.mjs');
  await writeFile(file,`import {appendFileSync} from 'node:fs';
globalThis.fetch=async(url,init)=>{
  appendFileSync(${JSON.stringify(box.log)},JSON.stringify({name:'api',url:String(url),input:init.body})+'\\n');
  const css=init.body.match(/#probe-[0-9a-f]{8}/)[0];
  return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({steps:[{click:{css}}]})}}]});
};`);
  box.env.NODE_OPTIONS='--import='+pathToFileURL(file).href;
}

const run=(command,args,options,input='')=>new Promise(resolve=>{
  const child=execFile(command,args,{timeout:30000,...options},(error,stdout,stderr)=>resolve({code:error?error.code??1:0,stdout,stderr}));
  child.stdin.end(input);
});
/** Runs the CLI in a pseudo terminal. `actions` are keys to type and words to wait for. */
async function terminal(box,actions,{args=['ai','use'],exitCode=0,env={}}={}){
  const result=await run('/usr/bin/python3',[path('./fixtures/terminal-scope-pty.py'),process.execPath,cli,...args],
    {cwd:box.dir,env:{...box.env,...env}},JSON.stringify({size:[200,40],actions,exitCode,exitKeys:''}));
  assert.equal(result.code,0,result.stderr);
  return JSON.parse(result.stdout).join('');
}
const choose=(box,options={},input='')=>run(process.execPath,['--input-type=module','-e',
  `import {chooseProvider} from ${JSON.stringify(library)};
try{console.log('RESULT '+JSON.stringify(await chooseProvider(${JSON.stringify(options)})));}catch(error){console.error(error.message);process.exitCode=1;}`],
  {cwd:box.dir,env:box.env},input);

test('one working agent is used and saved without a question',async t=>{
  const box=await sandbox(t,{codex:'logged-out',claude:'works'});
  const screen=await terminal(box,[{expect:['Change it with: miniperf ai use']}]);
  assert.match(screen,/No AI provider chosen yet\. Checking codex, claude \(one small request each\)…/);
  assert.match(screen,/AI provider: claude \(saved for compile and run\)/);
  assert.doesNotMatch(screen,/Use which one/);
  assert.deepEqual(await box.saved(),{compile:{provider:'claude'},runtime:{provider:'claude'}});
  const requests=await box.requests();
  assert.deepEqual(requests.map(row=>row.name).sort(),['claude','codex']);
  // The fixed probe text only: no path or content of the project.
  for(const {input} of requests){
    assert.match(input,/Click the button with CSS selector #probe-/);
    assert.ok(!input.includes(box.dir));
  }
  const direct=await sandbox(t,{claude:'works'});
  const result=await choose(direct);
  assert.equal(result.code,0,result.stderr);
  assert.match(result.stdout,/RESULT \{"provider":"claude"\}/);
  assert.equal((await direct.saved()).compile.provider,'claude');
});

test('several working agents are offered in order and the answer is saved and used',async t=>{
  const box=await sandbox(t,{codex:'works',claude:'works',cursor:'logged-out'});
  const screen=await terminal(box,[{expect:['Use which one? [1]']},{key:'2\r',expect:['saved for compile and run']}]);
  assert.match(screen,/1  codex\s+2  claude\s+-  cursor +not logged in/);
  assert.equal((await box.saved()).compile.provider,'claude');
  const {resolveAi}=await import(library);
  assert.equal(resolveAi({role:'compile',flags:{},needed:true,managed:false,detect:true,env:box.env}).settings.provider,'claude');
  // Bare `ai use` asks again although something is saved. Enter takes the first.
  await terminal(box,[{expect:['Use which one? [1]']},{key:'\r',expect:['saved for compile and run']}]);
  assert.equal((await box.saved()).compile.provider,'codex');
});

test('Ctrl+C and end of input at the question save nothing',async t=>{
  const box=await sandbox(t,{codex:'works',claude:'works'});
  for(const key of ['\x03','\x04'])
    await terminal(box,[{expect:['Use which one? [1]']},{key,expect:['No AI provider was saved.']}],{exitCode:1});
  const piped=await choose(box);
  assert.equal(piped.code,1);
  assert.match(piped.stderr,/Cancelled\. No AI provider was saved\./);
  assert.equal(await box.saved(),undefined);
});

test('a key asks for a model, probes it and saves the variable name only',async t=>{
  const box=await sandbox(t,{},{OPENAI_API_KEY:KEY});
  await fakeApi(box);
  const screen=await terminal(box,[{expect:['Use which one? [1]']},{key:'\r',expect:['Model name:']},{key:'m1\r',expect:['saved for compile and run']}]);
  assert.match(screen,/1  openai +key found in OPENAI_API_KEY, asks for a model/);
  assert.doesNotMatch(screen,/Checking codex/);
  assert.ok(!screen.includes(KEY));
  const row={provider:'openai',model:'m1',apiKeyEnv:'OPENAI_API_KEY'};
  assert.deepEqual(await box.saved(),{compile:row,runtime:row});
  assert.equal((await box.requests()).length,1);
});

test('a key is offered beside one working agent',async t=>{
  const box=await sandbox(t,{codex:'works'},{ANTHROPIC_API_KEY:KEY});
  await terminal(box,[{expect:['1  codex','2  anthropic','Use which one? [1]']},{key:'\r',expect:['saved for compile and run']}]);
  assert.equal((await box.saved()).compile.provider,'codex');
});

test('an agent that hangs is ended after the limit and does not block the others',async t=>{
  const box=await sandbox(t,{codex:'hangs',claude:'works'});
  const result=await choose(box,{timeoutMs:3000});
  assert.equal(result.code,0,result.stderr);
  assert.equal((await box.saved()).compile.provider,'claude');
  const hung=(await box.requests()).find(row=>row.name==='codex');
  assert.throws(()=>process.kill(hung.pid,0),{code:'ESRCH'});
});

test('none works and none installed stop with their messages and save nothing',async t=>{
  const broken=await sandbox(t,{codex:'logged-out',claude:'hangs'});
  const result=await choose(broken,{timeoutMs:3000});
  assert.equal(result.code,1);
  assert.equal(result.stderr.trim(),'codex: not logged in\nclaude: no answer in 3 s\n'+
    'Sign in to one of them and run the command again, or use a key: miniperf ai use openai --model NAME --api-key-env OPENAI_API_KEY (or anthropic).');
  assert.equal(await broken.saved(),undefined);
  const empty=await sandbox(t);
  const screen=await terminal(empty,[{expect:['(or anthropic).']}],{exitCode:1});
  assert.match(screen,/No AI agent found\. Install codex, claude, cursor or agy, or use a key: miniperf ai use openai/);
  assert.doesNotMatch(screen,/Checking/);
  assert.equal(await empty.saved(),undefined);
});

test('without a terminal nothing is probed, asked or saved',async t=>{
  const box=await sandbox(t,{codex:'works',claude:'works'},{OPENAI_API_KEY:KEY});
  const piped=await run(process.execPath,[cli,'ai','use'],{cwd:box.dir,env:box.env});
  assert.notEqual(piped.code,0);
  assert.match(piped.stderr,/Usage: miniperf ai use/);
  await terminal(box,[{expect:['Usage: miniperf ai use']}],{exitCode:1,env:{CI:'1'}});
  await terminal(box,[{expect:['Usage: miniperf ai use']}],{exitCode:1,env:{MAXOPERF_RUN_ID:'r'}});
  await terminal(box,[{expect:['Usage: miniperf ai use']}],{exitCode:1,args:['ai','use','--json']});
  assert.deepEqual(await box.requests(),[]);
  assert.equal(await box.saved(),undefined);
});

test('onTerminal is false for CI, JSON, managed runs, ci and pipes',async t=>{
  const box=await sandbox(t);
  const script=join(box.dir,'on-terminal.mjs');
  await writeFile(script,`import {onTerminal} from ${JSON.stringify(library)};
console.log('RESULT '+[onTerminal(),onTerminal({json:true}),onTerminal({interactive:false}),onTerminal({},{CI:'1'}),onTerminal({},{MAXOPERF_RUN_ID:'r'})].join());`);
  const tty=await run('/usr/bin/python3',[path('./fixtures/terminal-scope-pty.py'),process.execPath,script],
    {cwd:box.dir,env:box.env},JSON.stringify({size:[200,40],actions:[{expect:['RESULT true,false,false,false,false']}],exitKeys:''}));
  assert.equal(tty.code,0,tty.stderr);
  assert.match((await run(process.execPath,[script],{cwd:box.dir,env:box.env})).stdout,/RESULT false,false/);
});

test('compile and ci send no probe, save nothing and name the way to another provider',async t=>{
  const box=await sandbox(t,{codex:'logged-out',claude:'works'});
  await writeFile(join(box.dir,'project.yaml'),`version: 1
execution:
  - scenario: shop
scenarios:
  shop:
    steps:
      - go: http://127.0.0.1:1/
      - ai: Press the big green button to confirm the order
`);
  const detected=await run(process.execPath,[cli,'compile','project.yaml'],{cwd:box.dir,env:box.env});
  assert.equal(detected.code,1);
  assert.match(detected.stderr,/compile provider failed \(unauthorized\)\. Choose another one: miniperf ai use/);
  // A saved provider gets the same words and is not replaced.
  await run(process.execPath,[cli,'ai','use','codex'],{cwd:box.dir,env:box.env});
  const screen=await terminal(box,[{expect:['Choose another one: miniperf ai use']}],{args:['compile','project.yaml'],exitCode:1});
  assert.doesNotMatch(screen,/Checking|Use which one/);
  assert.equal((await box.saved()).compile.provider,'codex');
  // A provider named on the command line is the user's choice for this run.
  const named=await run(process.execPath,[cli,'compile','project.yaml','--provider','codex'],{cwd:box.dir,env:box.env});
  assert.doesNotMatch(named.stderr,/Choose another one/);
  await run(process.execPath,[cli,'ai','use','--reset'],{cwd:box.dir,env:box.env});
  await terminal(box,[{expect:['ci: 1 selected']}],{args:['ci','--tests','project.yaml'],exitCode:1});
  assert.equal(await box.saved(),undefined);
  assert.ok((await box.requests()).every(row=>!row.input.includes('#probe-')));
});

test('the automatic choice keeps a saved default and says what it saved; bare ai use replaces both',async t=>{
  const box=await sandbox(t,{codex:'works'});
  assert.equal((await run(process.execPath,[cli,'ai','use','maxoperf','--runtime-only'],{cwd:box.dir,env:box.env})).code,0);
  const automatic=await choose(box);
  assert.equal(automatic.code,0,automatic.stderr);
  assert.match(automatic.stdout,/AI provider: codex \(saved for compile\)/);
  assert.deepEqual(await box.saved(),{runtime:{provider:'maxoperf'},compile:{provider:'codex'}});
  await terminal(box,[{expect:['saved for compile and run']}]);
  assert.deepEqual(await box.saved(),{runtime:{provider:'codex'},compile:{provider:'codex'}});
});

test('on a terminal a run that only needs AI while it runs asks which provider, and Ctrl+C saves nothing',async t=>{
  const box=await sandbox(t,{codex:'works',claude:'works'});
  await writeFile(join(box.dir,'project.yaml'),`version: 1
execution:
  - scenario: shop
scenarios:
  shop:
    steps:
      - go: http://127.0.0.1:1/
      - ai: {mode: runtime, instruction: Check six items show}
`);
  await terminal(box,[{expect:['Use which one? [1]']},{key:'\x03',expect:['No AI provider was saved.']}],{args:['run','project.yaml','--plain'],exitCode:1});
  assert.equal(await box.saved(),undefined);
});
