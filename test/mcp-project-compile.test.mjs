// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {access,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {ElicitRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {createMcpServer} from '../dist/mcp.js';
import {Client} from './mcp-client.mjs';

const path='shop.yaml';
const source=JSON.stringify({scenarios:{shop:{steps:[{id:'pick',ai:'Choose the buy button'}]}}});

async function listen(t,handler){
  const server=createServer(handler);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return 'http://127.0.0.1:'+server.address().port;
}

async function connect(t,approve){
  const workspace=await mkdtemp(join(tmpdir(),'mini-compile-'));
  t.after(()=>rm(workspace,{recursive:true,force:true}));
  await writeFile(join(workspace,path),source);
  let model=0;
  const provider=await listen(t,async(req,res)=>{
    let body='';
    for await(const chunk of req)body+=chunk;
    model++;
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({steps:[{click:{css:'#buy'}},...body.includes('\\"view\\"')?[{done:true,left:[]}]:[]],left:[]})},finish_reason:'stop'}]}));
  });
  const target=await listen(t,(_,res)=>res.end('{}'));
  const server=await createMcpServer({workspace,allowWrites:!!approve,allowLocalRun:target,httpAi:{origin:provider,model:'fixture'}});
  const client=new Client({name:'compile-test',version:'1'},{capabilities:{elicitation:{form:{}}}});
  if(approve)client.setRequestHandler(ElicitRequestSchema,async request=>
    (await approve(request.params.message))?{action:'accept',content:{confirm:true}}:{action:'decline'});
  const [a,b]=InMemoryTransport.createLinkedPair();
  await server.connect(a);await client.connect(b);
  t.after(async()=>{await client.close();await server.close();});
  return {client,workspace,models:()=>model};
}

// feature: mcpTools/project_compile
test('project_compile is write-gated, digest-bound, approval-gated and writes only the lock',async t=>{
  const reader=await connect(t);
  assert.ok(!(await reader.client.listTools()).tools.some(tool=>tool.name==='project_compile'));
  const prompts=[];
  let yes=false;
  const {client,workspace,models}=await connect(t,async message=>{prompts.push(message);return yes;});
  const manifest=JSON.parse((await client.callTool({name:'project_manifest',arguments:{path}})).content[0].text);
  const compile=(args={})=>client.callTool({name:'project_compile',arguments:{path,revision:manifest.revision,...args}});
  assert.equal((await compile({revision:'f'.repeat(64)})).isError,true);
  assert.equal(prompts.length,0);
  assert.equal((await compile()).isError,true);
  assert.equal(prompts.length,1);
  assert.equal(models(),0);
  await assert.rejects(access(join(workspace,'shop.lock.yaml')));
  yes=true;
  const done=await compile();
  assert.ok(!done.isError,JSON.stringify(done));
  assert.equal(JSON.parse(done.content[0].text).revision,manifest.revision);
  assert.ok(models()>0);
  await access(join(workspace,'shop.lock.yaml'));
});

const chrome=process.env.MINIPERF_TEST_CHROME;
test('project_compile puts an ambiguous live target to the client and writes only the answered choice',{skip:!chrome,timeout:60000},async t=>{
  const workspace=await mkdtemp(join(tmpdir(),'mini-answer-'));
  t.after(()=>rm(workspace,{recursive:true,force:true}));
  const url=await listen(t,(_,res)=>{res.setHeader('content-type','text/html');res.end('<button id="first">Duplicate</button><button id="second">Duplicate</button>');});
  await writeFile(join(workspace,path),JSON.stringify({scenarios:{shop:{browser:{timeout:'20s'},
    steps:[{go:url},{id:'pick',ai:'Click Duplicate'}]}}}));
  // A provider is required even when the person picks the target; this one must not be asked.
  let asked=0;
  const model=await listen(t,(_,res)=>{asked++;res.writeHead(500).end();});
  const server=await createMcpServer({workspace,allowWrites:true,allowLocalRun:url,httpAi:{origin:model,model:'fixture'}});
  const client=new Client({name:'compile-answer-test',version:'1'},{capabilities:{elicitation:{form:{}}}});
  const questions=[];
  let answer=false;
  client.setRequestHandler(ElicitRequestSchema,async({params})=>{
    const choices=params.requestedSchema.properties.option?.oneOf;
    if(!choices)return {action:'accept',content:{confirm:true}};
    questions.push(choices);
    return answer?{action:'accept',content:{option:choices[1].const}}:{action:'decline'};
  });
  const [a,b]=InMemoryTransport.createLinkedPair();
  await server.connect(a);await client.connect(b);
  t.after(async()=>{await client.close();await server.close();});
  const manifest=JSON.parse((await client.callTool({name:'project_manifest',arguments:{path}})).content[0].text);
  const compile=()=>client.callTool({name:'project_compile',arguments:{path,revision:manifest.revision,live:true}});
  assert.equal((await compile()).isError,true);
  assert.equal(questions.length,1);
  await assert.rejects(access(join(workspace,'shop.lock.yaml')));
  answer=true;
  const done=await compile();
  assert.ok(!done.isError,JSON.stringify(done));
  assert.ok(questions[1].length>=2);
  assert.match(await readFile(join(workspace,'shop.lock.yaml'),'utf8'),/Duplicate/);
  assert.equal(asked,0);
});
