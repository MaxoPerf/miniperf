// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {parse} from 'yaml';
import {join} from 'node:path';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {ElicitRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {compileJourney,packJourney,previewJourneyBundle} from '@maxoperf/miniperf';
import {runAssistantCommand} from '../dist/assistant/cli.js';
import {createMcpServer} from '../dist/mcp.js';
import {Client} from './mcp-client.mjs';

const path='shop.yaml';
const source=JSON.stringify({scenarios:{shop:{steps:[
  {id:'pick',ai:'Choose private-product'},
  {id:'verify',ai:{mode:'runtime',action:'assert',instruction:'Check private-total'}}
]}}});
const privateText=/private-product|private-total|private-locator/;

async function fixture(t){
  const workspace=await mkdtemp(join(tmpdir(),'mini-freeze-'));
  t.after(()=>rm(workspace,{recursive:true,force:true}));
  const file=join(workspace,path);
  await writeFile(file,source);
  await compileJourney(file,{signal:t.signal,compileProvider:{compile:async()=>[{click:{css:'#private-locator'}}]}});
  const lock=join(workspace,'shop.lock.yaml');
  const original=await readFile(lock,'utf8');
  return {workspace,file,lock,original};
}

async function connect(t,workspace,approve){
  const server=await createMcpServer({workspace,allowWrites:!!approve});
  const client=new Client({name:'freeze-test',version:'1'},{capabilities:{elicitation:{form:{}}}});
  if(approve)client.setRequestHandler(ElicitRequestSchema,async request=>{
    const yes=await approve(request.params.message);
    return yes?{action:'accept',content:{confirm:true}}:{action:'decline'};
  });
  const [a,b]=InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  t.after(async()=>{await client.close();await server.close();});
  return client;
}

test('freeze preview stays offline and apply binds the reviewed lock and approved destination',async t=>{
  const {workspace,file,lock,original}=await fixture(t);
  const reader=await connect(t,workspace);
  const names=(await reader.listTools()).tools.map(tool=>tool.name);
  assert.ok(names.includes('project_freeze_preview'));
  assert.ok(!names.includes('project_freeze'));
  const preview=await reader.callTool({name:'project_freeze_preview',arguments:{path}});
  assert.doesNotMatch(JSON.stringify(preview),privateText);
  assert.ok(!preview.isError);
  const review=JSON.parse(preview.content[0].text);
  assert.equal(review.instructions,1);
  assert.equal(review.actions,1);
  const {revision}=review;
  const prompts=[];
  let decision='decline';
  const client=await connect(t,workspace,async message=>{
    prompts.push(message);
    if(decision==='mutate')await writeFile(file,source.replace('private-product','different'));
    return decision!=='decline';
  });
  const apply=(args={})=>client.callTool({name:'project_freeze',arguments:{path,revision,output:'release',...args}});
  await symlink(workspace,join(workspace,'link'));
  for(const args of [{path:'link/shop.yaml'},{output:'link'},{output:'link/out'},{output:'../outside'},
    {output:workspace},{revision:'f'.repeat(64)}]){
    const result=await apply(args);
    assert.equal(result.isError,true);
    assert.doesNotMatch(JSON.stringify(result),privateText);
  }
  assert.equal(prompts.length,0);
  assert.equal((await apply()).isError,true);
  assert.equal(prompts.length,1);
  assert.ok(prompts[0].includes('release')&&prompts[0].includes(revision));
  decision='mutate';
  assert.equal((await apply()).isError,true);
  await assert.rejects(readFile(join(workspace,'release',path)),{code:'ENOENT'});
  await writeFile(file,source);
  decision='accept';
  const result=await apply();
  assert.ok(!result.isError);
  assert.doesNotMatch(JSON.stringify({prompts,result}),privateText);
  assert.equal(JSON.parse(result.content[0].text).frozenRevision,review.frozenRevision);
  const copy=join(workspace,'release',review.entry);
  assert.equal(previewJourneyBundle(copy).revision,review.frozenRevision);
  const steps=parse(await readFile(copy,'utf8')).scenarios.shop.steps;
  assert.equal(steps[0].ai.compiled[0].click.css,'#private-locator');
  assert.equal(steps[1].ai.mode,'runtime');
  assert.equal((await apply()).isError,true);
  assert.equal(prompts.length,3);
  assert.equal(await readFile(file,'utf8'),source);
  assert.equal(await readFile(lock,'utf8'),original);
});

// integration feature: cliFlags/confirm
test('assistant freeze requires explicit approval and a pinned revision, with no inference options',async t=>{
  const {workspace}=await fixture(t);
  async function run(argv){
    let text='',errors='';
    const code=await runAssistantCommand(argv,workspace,{stdout:chunk=>{text+=chunk;},stderr:chunk=>{errors+=chunk;},signal:t.signal});
    assert.doesNotMatch(text+errors,privateText);
    return {code,text,errors};
  }
  const note='assistant: freeze is deprecated; use miniperf project freeze\n';
  async function invoke(...args){
    const result=await run(['freeze','--file',path,...args]);
    assert.equal(result.errors.split(note).length,2,result.errors);
    return result;
  }
  const help=await run(['--help']);
  assert.match(help.text,/^Usage: miniperf assistant freeze \(deprecated\) --file PATH /m);
  assert.equal(help.errors,'');
  assert.equal((await run(['author','--file',path])).errors,'');
  const first=await invoke();
  assert.equal(first.code,0);
  const {revision,frozenRevision}=JSON.parse(first.text).preview;
  const args=['--output','copy','--revision',revision,'--apply'];
  assert.equal((await invoke(...args)).code,1);
  assert.equal((await invoke(...args,'--confirm','--send')).code,1);
  assert.equal((await invoke('--output','copy','--apply','--confirm')).code,1);
  await assert.rejects(readFile(join(workspace,'copy',path)),{code:'ENOENT'});
  const saved=await invoke(...args,'--confirm');
  assert.equal(saved.code,0);
  assert.equal(JSON.parse(saved.text).applied.frozenRevision,frozenRevision);
  assert.equal((await invoke(...args,'--confirm')).code,1);
});

// integration feature: mcpTools/project_freeze_preview mcpTools/project_freeze
test('freeze approval identifies compiler-only exclusions without disclosing tool configuration',async t=>{
  const {workspace,file}=await fixture(t);
  const doc=JSON.parse(source);
  doc.tools={private:{module:'private-locator.mjs',functions:{lookup:{ai:true}}}};
  doc.scenarios.shop.steps[0].ai={instruction:'Choose private-product',tools:['private.lookup']};
  await writeFile(join(workspace,'private-locator.mjs'),'throw Error("offline")');
  await writeFile(file,JSON.stringify(doc));
  await compileJourney(file,{signal:t.signal,trustTools:true,compileProvider:{compile:async()=>[{click:{css:'#private-locator'}}]}});
  const messages=[];
  const client=await connect(t,workspace,async message=>{messages.push(message);return true;});
  const review=await client.callTool({name:'project_freeze_preview',arguments:{path}});
  const {revision,compilerToolsOmitted}=JSON.parse(review.content[0].text);
  assert.equal(compilerToolsOmitted,true);
  const result=await client.callTool({name:'project_freeze',arguments:{path,revision,output:'release'}});
  assert.equal(JSON.parse(result.content[0].text).compilerToolsOmitted,true);
  assert.match(messages[0],/compilerToolsOmitted/);
  assert.doesNotMatch(JSON.stringify({messages,result,review}),privateText);
  await assert.rejects(readFile(join(workspace,'release','private-locator.mjs')),{code:'ENOENT'});
});

test('CLI and local MCP report scheduled calls and partial exclusions without exposing tool configuration',async t=>{
  const {workspace,file}=await fixture(t);
  const doc=JSON.parse(source);
  const stock=parse(await readFile('examples/api/journey/mcp-tunnel.yaml','utf8'));
  doc.tools={...stock.tools,private:{module:'private-locator.mjs',functions:{lookup:{ai:true}}}};
  doc.mcp=stock.mcp;
  doc.scenarios.policy=stock.scenarios.policy;
  doc.scenarios.shop.steps[0].ai={instruction:'Choose private-product',tools:['private.lookup']};
  await writeFile(join(workspace,'private-locator.mjs'),'throw Error("offline")');
  await writeFile(file,JSON.stringify(doc));
  await compileJourney(file,{signal:t.signal,trustTools:true,compileProvider:{compile:async()=>[{click:{css:'#private-locator'}}]}});
  const messages=[];
  const client=await connect(t,workspace,async message=>{messages.push(message);return true;});
  const review=await client.callTool({name:'project_freeze_preview',arguments:{path}});
  assert.equal(review.isError,undefined);
  const preview=JSON.parse(review.content[0].text);
  assert.equal(preview.compilerNamespacesOmitted,1);
  assert.equal(preview.scheduledCalls,1);
  assert.match(preview.resourceReview.sha256,/^[a-f0-9]{64}$/);
  assert.equal(preview.resourceReview.worker,2);
  assert.equal(preview.resourceReview.evidence,0);
  const {execFileSync}=await import('node:child_process');
  const cli=JSON.parse(execFileSync(process.execPath,['dist/cli.js','project','freeze',file,'--json']));
  assert.deepEqual(cli,preview);
  const result=await client.callTool({name:'project_freeze',arguments:{path,revision:preview.revision,output:'release'}});
  assert.deepEqual(JSON.parse(result.content[0].text),{...preview,output:'release'});
  assert.match(messages[0],/scheduledCalls/);
  assert.match(messages[0],/compilerNamespacesOmitted/);
  assert.doesNotMatch(JSON.stringify({messages,result,review}),/private-|warehouse|inventory/);
  await assert.rejects(readFile(join(workspace,'release','private-locator.mjs')),{code:'ENOENT'});
});

// integration feature: mcpTools/project_inspect
test('read-only project_inspect previews frozen load workers without exposing or executing source',async t=>{
  const workspace=await mkdtemp(join(tmpdir(),'mini-load-'));
  t.after(()=>rm(workspace,{recursive:true,force:true}));
  const file=join(workspace,'private-load.yaml');
  await writeFile(file,`execution:
  - {executor: k6, scenario: private-cart, concurrency: 9, loadSource: yaml, holdFor: 4s, rampUp: 1s}
  - {executor: jmeter, scenario: private-read, concurrency: 6, iterations: 3}
scenarios:
  private-cart: {script: private-script.js}
  private-read: {requests: ['https://private-host.invalid/private-request']}
`);
  await writeFile(join(workspace,'private-script.js'),'throw Error("private-executed")');
  const {revision}=previewJourneyBundle(file);
  const bundle=join(workspace,'bundle.json');
  await packJourney(file,bundle,revision);
  const original=await readFile(bundle,'utf8');
  const client=await connect(t,workspace);
  const tool=(await client.listTools()).tools.find(tool=>tool.name==='project_inspect');
  assert.equal(tool?.annotations?.readOnlyHint,true);
  async function inspect(args={},fail=false){
    const reply=await client.callTool({name:'project_inspect',arguments:{path:'bundle.json',...args}});
    const output=JSON.stringify(reply);
    assert.doesNotMatch(output,/private-|base64|bindings|assets/);
    assert.ok(!output.includes(workspace));
    assert.equal(!!reply.isError,fail,output);
    if(!fail)return JSON.parse(reply.content[0].text);
  }
  assert.deepEqual(await inspect(),{revision,fileCount:2,users:15,maxWorkers:6,executions:[
    {executor:'k6',users:9,iterations:null,durationMs:4000,rampMs:1000},
    {executor:'jmeter',users:6,iterations:3,durationMs:null,rampMs:0},
  ]});
  const flat=await inspect({revision,workers:2});
  assert.deepEqual(flat.workers.map(w=>w.users),[8,7]);
  assert.ok(flat.workers.every(w=>!Object.hasOwn(w,'groupIndex')));
  const workerGroups=[{count:2,weight:2},{count:1,weight:1}];
  const grouped=await inspect({workerGroups});
  assert.deepEqual(grouped.workers,[0,0,1].map((groupIndex,index)=>({
    index,groupIndex,users:5,executions:[
      {executor:'k6',users:3,totalIterations:null,durationMs:4000,rampMs:1000},
      {executor:'jmeter',users:2,totalIterations:6},
    ],
  })));
  const weighted=await inspect({workerGroups:[{count:1,weight:2},{count:1,weight:1}]});
  assert.deepEqual(weighted.workers.map(w=>w.users),[10,5]);
  await symlink(bundle,join(workspace,'link.json'));
  await symlink(workspace,join(workspace,'linked'));
  await writeFile(join(workspace,'invalid.json'),'private-malformed');
  for(const args of [
    {workers:0},{workers:1.5},{workers:7},{workers:2,workerGroups},{workerGroups:[]},
    {workerGroups:[{count:1,weight:0}]},{workerGroups:[{count:1,weight:1,extra:true}]},
    {workerGroups:[{count:2,weight:1},{count:1,weight:100}]},{revision:'f'.repeat(64)},
    ...[bundle,'../bundle.json','link.json','linked/bundle.json','invalid.json','missing.json'].map(path=>({path}))
  ])await inspect(args,true);
  assert.equal(await readFile(bundle,'utf8'),original);
  await writeFile(bundle,original.replace(revision,'0'.repeat(64)));
  await inspect({},true);
});
