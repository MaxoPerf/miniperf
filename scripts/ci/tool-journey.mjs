// Exercise a real local chat model and MCP stdio peer using a fresh browser target.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {parse} from 'yaml';

const [endpoint,model]=process.argv.slice(2);
if(!endpoint||!model)throw Error('Supply a loopback chat endpoint and model');
const id='reserve-'+randomBytes(4).toString('hex');
const dir=await mkdtemp(resolve('.tool-journey-'));
const visits=[];
const server=createServer((req,res)=>{
  if(req.url==='/favicon.ico')return res.writeHead(204).end();
  visits.push(req.url);
  res.writeHead(200,{'content-type':'text/html'}).end(req.url==='/'?
    '<a id="'+id+'" href="/done">Reserve book</a>':'<output>Reserved</output>');
});
const cli=(...args)=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),...args,'--json'],{cwd:dir,timeout:60000});
try{
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  await writeFile(join(dir,'lookup.mjs'),`
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {appendFileSync} from 'node:fs';
const peer=new McpServer({name:'fixture',version:'1.0.0'});
peer.registerTool('locate',{},()=>{
  appendFileSync(new URL('./calls',import.meta.url),'lookup\\n');
  return {structuredContent:{css:'#${id}'},content:[]};
});
await peer.connect(new StdioServerTransport());
`);
  await writeFile(join(dir,'shop.yaml'),`version: 1
mcp:
  servers:
    local: {command: node, args: [lookup.mjs]}
tools:
  shop:
    mcp: local
    functions:
      locate: {ai: true, parameters: []}
scenarios:
  guest:
    steps:
      - go: http://127.0.0.1:${server.address().port}/
      - ai:
          instruction: Ask shop.locate with empty arguments for the reservation button CSS selector, then click it.
          tools: [shop.locate]
          action: [click]
      - assertText: {css: output, expected: Reserved}
`);
  await cli('compile','shop.yaml','--provider','local','--endpoint',endpoint,'--model',model,'--trust-tools');
  const lock=parse(await readFile(join(dir,'shop.lock.yaml'),'utf8'));
  assert.deepEqual(lock.scenarios.guest.steps.map(step=>step.actions),[[{click:{css:'#'+id}}]]);
  assert.deepEqual(visits,[]);
  const preview=JSON.parse((await cli('project','freeze','shop.yaml')).stdout);
  assert.equal(preview.compilerToolsOmitted,true);
  await cli('project','freeze','shop.yaml','--output','release','--revision',preview.revision);
  const copy='release/shop.yaml';
  const revision=preview.frozenRevision;
  await cli('project','pack',copy,'--output','release.json','--revision',revision);
  const inspection=JSON.parse((await cli('project','inspect','release.json','--frozen','--revision',revision)).stdout);
  assert.deepEqual(inspection.plan.permissions,[]);
  const archive=JSON.parse(await readFile(join(dir,'release.json'),'utf8'));
  assert.ok(!Object.hasOwn(archive.files,'lookup.mjs'));
  await rm(join(dir,'lookup.mjs'));
  await cli('run',copy,'--project-revision',revision,'--frozen');
  assert.deepEqual(visits,['/','/done']);
  assert.equal(await readFile(join(dir,'calls'),'utf8'),'lookup\n');
  console.log(JSON.stringify({model,lookups:1,permissions:inspection.plan.permissions,compilerToolsOmitted:true,actions:['click'],visits}));
}finally{
  server.close();
  server.closeAllConnections();
  await rm(dir,{recursive:true,force:true});
}
