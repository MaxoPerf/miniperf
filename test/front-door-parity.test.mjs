// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile,spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {delimiter,join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {compileJourney} from '@maxoperf/miniperf';
import {runAssistantCommand} from '../dist/assistant/cli.js';
import {inspectServer} from '../scripts/agent-tools.mjs';

// One behaviour behind every front door: compare verdicts, not output shapes.
const home=await mkdtemp(join(tmpdir(),'mini-parity-home-'));
test.after(()=>rm(home,{recursive:true,force:true}));
for(const name of Object.keys(process.env))
  if(/^(MINIPERF_|ANTHROPIC_|OPENAI_|CODEX_|CURSOR_|GEMINI_|GOOGLE_)|API_KEY|TOKEN/.test(name))delete process.env[name];
process.env.HOME=process.env.XDG_CONFIG_HOME=home;
// No installed agent may answer for a missing provider.
process.env.PATH=process.env.PATH.split(delimiter)
  .filter(folder=>!['codex','claude','cursor-agent','agy'].some(name=>existsSync(join(folder,name)))).join(delimiter);

const cli=resolve('dist/cli.js');
const examples=resolve('examples/api/journey');
const privateText=/private-/;

async function workspace(t,files){
  const dir=await mkdtemp(join(tmpdir(),'mini-parity-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  for(const [name,content] of Object.entries(files))await writeFile(join(dir,name),content);
  return dir;
}
function miniperf(dir,...args){
  const {status,stdout,stderr}=spawnSync(process.execPath,[cli,...args],{cwd:dir,encoding:'utf8',timeout:60_000});
  return {ok:status===0,status,stdout,stderr};
}
async function assistant(t,dir,...args){
  let text='',stderr='';
  const code=await runAssistantCommand(args,dir,{stdout:chunk=>{text+=chunk;},stderr:chunk=>{stderr+=chunk;},signal:t.signal});
  return {ok:code===0,text,stderr};
}
const mcp=(dir,name,args)=>inspectServer(dir,[],async client=>{
  const reply=await client.callTool({name,arguments:args});
  return {ok:!reply.isError,text:reply.content[0].text};
});

async function freezeDoors(t,dir){
  return [
    miniperf(dir,'project','freeze','shop.yaml','--json'),
    await assistant(t,dir,'freeze','--file','shop.yaml'),
    await mcp(dir,'project_freeze_preview',{path:'shop.yaml'}),
  ];
}
const source=JSON.stringify({scenarios:{shop:{steps:[{id:'pick',ai:'Choose private-product'}]}}});
async function compiled(t){
  const dir=await workspace(t,{'shop.yaml':source});
  await compileJourney(join(dir,'shop.yaml'),{signal:t.signal,compileProvider:{compile:async()=>[{click:{css:'#private-locator'}}]}});
  return dir;
}

test('every door returns the same freeze revisions',async t=>{
  const [a,b,c]=await freezeDoors(t,await compiled(t));
  assert.ok(a.ok&&b.ok&&c.ok,a.stderr+b.text+c.text);
  const revisions=value=>({revision:value.revision,frozenRevision:value.frozenRevision});
  const expected=revisions(JSON.parse(a.stdout));
  assert.match(expected.revision,/^[a-f0-9]{64}$/);
  assert.match(expected.frozenRevision,/^[a-f0-9]{64}$/);
  assert.deepEqual(revisions(JSON.parse(b.text).preview),expected);
  assert.deepEqual(revisions(JSON.parse(c.text)),expected);
});

test('every door rejects a stale lock',async t=>{
  const dir=await compiled(t);
  await writeFile(join(dir,'shop.yaml'),source.replace('private-product','private-other'));
  const doors=await freezeDoors(t,dir);
  assert.deepEqual(doors.map(door=>door.ok),[false,false,false]);
});

async function previewDoors(dir){
  const before=await readdir(dir);
  const a=miniperf(dir,'compile','shop.yaml','--preview','--json');
  const b=await mcp(dir,'journey_compile',{path:'shop.yaml'});
  assert.deepEqual(await readdir(dir),before,'preview must not write');
  return [a,b];
}
const counts=scenarios=>Object.fromEntries(scenarios.map(s=>[s.name,Array.isArray(s.steps)?s.steps.length:s.steps]));

test('compile preview gives the same scenarios and step counts',async t=>{
  const projects={
    http:{scenarios:{api:{steps:[{request:{url:'http://127.0.0.1:1/a',status:200}},{request:{url:'http://127.0.0.1:1/b',status:200}}]}}},
    browser:{scenarios:{web:{steps:[{go:'http://127.0.0.1:1/'},{click:{css:'#buy'}}]}}},
  };
  for(const [label,project] of Object.entries(projects)){
    const [a,b]=await previewDoors(await workspace(t,{'shop.yaml':JSON.stringify(project)}));
    assert.ok(a.ok&&b.ok,label+': '+a.stderr+b.text);
    const [[name,{steps}]]=Object.entries(project.scenarios);
    assert.deepEqual(counts(JSON.parse(a.stdout).scenarios),{[name]:steps.length},label);
    assert.deepEqual(counts(JSON.parse(b.text).scenarios),{[name]:steps.length},label);
  }
});

test('compile preview agrees on projects that need a provider, page evidence or synthetic data',async t=>{
  const projects={
    provider:[{ai:'Choose private-product'}],
    evidence:[{go:'http://127.0.0.1:1/'},{ai:'Buy the private-product'}],
    synthetic:[{go:'http://127.0.0.1:1/'},{ai:{instruction:'Fill the form',data:'synthetic'}}],
  };
  for(const [label,steps] of Object.entries(projects)){
    const [a,b]=await previewDoors(await workspace(t,{'shop.yaml':JSON.stringify({scenarios:{shop:{steps}}})}));
    assert.deepEqual([a.ok,b.ok],[false,false],label+': '+a.stderr+b.text);
    assert.match(a.stderr,/needs an AI provider to compile\./,label);
    const {error}=JSON.parse(b.text);
    assert.match(error,/needs an AI provider to compile\.\nCompile it in a terminal first: miniperf compile shop\.yaml$/,label);
    // The message quotes the line that needs a provider. Nothing else of the source may reach an agent.
    assert.doesNotMatch(error.replace(/ "[^"\n]*" needs an AI provider/g,' needs an AI provider'),privateText,label);
  }
});

async function validationDoors(t,dir){
  const check=miniperf(dir,'check','shop.yaml','--json');
  const author=await assistant(t,dir,'author','--file','shop.yaml');
  const tool=await mcp(dir,'project_validate',{path:'shop.yaml'});
  // project_validate reports an invalid project as a successful call with valid:false.
  return {check,author,tool,verdicts:[check.ok,author.ok,tool.ok&&JSON.parse(tool.text).valid]};
}

test('every door rejects an invalid action without echoing source to agents',async t=>{
  const invalid=JSON.stringify({scenarios:{shop:{steps:[{explode:{css:'#private-locator'}}]}}});
  const {author,tool,verdicts}=await validationDoors(t,await workspace(t,{'shop.yaml':invalid}));
  assert.deepEqual(verdicts,[false,false,false]);
  assert.doesNotMatch(author.text+tool.text,privateText);
});

const datasets=await readFile(join(examples,'datasets.yaml'),'utf8');

test('every door accepts a valid journey and a valid dataset project',async t=>{
  for(const content of [source,datasets]){
    const {check,author,tool,verdicts}=await validationDoors(t,await workspace(t,{'shop.yaml':content}));
    assert.deepEqual(verdicts,[true,true,true],check.stdout+author.text+tool.text);
  }
});

test('every door rejects a dataset with too few rows',async t=>{
  const short=datasets.replace('concurrency: 3','concurrency: 4');
  assert.notEqual(short,datasets);
  const {check,verdicts}=await validationDoors(t,await workspace(t,{'shop.yaml':short}));
  assert.deepEqual(verdicts,[false,false,false]);
  assert.equal(check.status,1);
  const report=JSON.parse(check.stdout);
  assert.equal(report.valid,false);
  assert.equal(report.diagnostics.length,1);
  assert.deepEqual([report.diagnostics[0].line,report.diagnostics[0].column],[1,1]);
});

test('assistant and MCP accept a requests scenario',async t=>{
  const dir=await workspace(t,{'shop.yaml':'execution:\n  - executor: jmeter\n    scenario: {requests: ["http://127.0.0.1:1/"]}\n'});
  const author=await assistant(t,dir,'author','--file','shop.yaml');
  const tool=await mcp(dir,'project_validate',{path:'shop.yaml'});
  assert.ok(author.ok&&tool.ok&&JSON.parse(tool.text).valid,author.text+tool.text);
});

// Recorded from `miniperf check` before it gained the dataset capacity check.
// Both are step fragments that other projects include, not projects.
const rejectedBefore=['lookup.yaml','reserve.yaml'];

test('check still accepts every example journey it accepted before',async()=>{
  const run=promisify(execFile);
  const names=(await readdir(examples)).filter(name=>/(?<!\.lock)\.ya?ml$/.test(name));
  assert.ok(names.length>40);
  const rejected=[];
  const queue=[...names];
  await Promise.all(Array.from({length:8},async()=>{
    for(let name;(name=queue.pop());)
      await run(process.execPath,[cli,'check',name],{cwd:examples,timeout:60_000}).catch(()=>rejected.push(name));
  }));
  assert.deepEqual(rejected.sort(),rejectedBefore);
});
