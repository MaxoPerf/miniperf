// tier: integration
import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {createMcpServer,parseMcpOptions} from '../dist/mcp.js';
import {Client} from './mcp-client.mjs';
import {model} from './from-words-model.mjs';

// feature: mcpTools/project_write_preview
test('the MCP tool shows what words change and writes nothing',async t=>{
  const workspace=await mkdtemp(join(tmpdir(),'mini-words-'));
  t.after(()=>rm(workspace,{recursive:true,force:true}));
  const file='version: 1\nbaseURL: http://127.0.0.1:9\nscenarios:\n  main:\n    steps:\n      - request: /health\n';
  await writeFile(join(workspace,'a.yaml'),file);
  const {origin,asked}=await model(t,()=>({execution:{concurrency:5,holdFor:'1m'},left:['from Frankfurt']}));
  for(const writes of [false,true]){
    const server=await createMcpServer(parseMcpOptions(['--workspace',workspace,'--allow-local-run','http://127.0.0.1:41417','--allow-http-ai',origin,'fixture',...(writes?['--allow-writes']:[])]));
    const client=new Client({name:'words',version:'1'}),[a,b]=InMemoryTransport.createLinkedPair();
    t.after(async()=>{await client.close();await server.close();});
    await server.connect(a);
    await client.connect(b);
    const reply=await client.callTool({name:'project_write_preview',arguments:{path:'a.yaml',words:'5 users for a minute from Frankfurt',kind:'load'}});
    const result=JSON.parse(reply.content[0].text);
    assert.equal(result.valid,true,reply.content[0].text);
    assert.match(result.diff,/\+ .*concurrency: 5/);
    assert.deepEqual(result.left,['from Frankfurt']);
    assert.equal('content' in result,writes);
  }
  assert.equal(await readFile(join(workspace,'a.yaml'),'utf8'),file);
  assert.equal(asked.length,2);
});
