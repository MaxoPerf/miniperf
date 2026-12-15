import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {access,mkdtemp,rm,writeFile} from 'node:fs/promises';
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
    for await(const _ of req);
    model++;
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({steps:[{click:{css:'#buy'}}]})},finish_reason:'stop'}]}));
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
