// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Client} from './mcp-client.mjs';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {writeCapture} from '../dist/index.js';

const rec=(i,extra={})=>({timestamp:1760000000000+i*1000,sampleKind:'transaction',label:'checkout',outcome:'passed',elapsedMs:10+i,...extra});

// feature: mcpTools/results_import_preview
test('results_import_preview summarizes a saved capture offline over stdio MCP and reports a bad path',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'miniperf-import-preview-'));
  await writeFile(join(dir,'run.ndjson'),writeCapture([rec(0),rec(1,{outcome:'failed_assertion'})]));
  const code=`import {runMcpServer} from ${JSON.stringify(new URL('../dist/mcp.js',import.meta.url).href)}; await runMcpServer({workspace:process.argv[1]});`;
  const client=new Client({name:'fixture-client',version:'1.0.0'},{capabilities:{}});
  await client.connect(new StdioClientTransport({command:process.execPath,args:['--input-type=module','-e',code,dir],stderr:'pipe'}));
  t.after(async()=>{await client.close();await rm(dir,{recursive:true,force:true});});
  const ok=await client.callTool({name:'results_import_preview',arguments:{path:'run.ndjson',format:'miniperf-capture'}});
  assert.ok(!ok.isError,ok.content[0].text);
  const summary=JSON.parse(ok.content[0].text);
  assert.match(JSON.stringify(summary),/failed_assertion/);
  const bad=await client.callTool({name:'results_import_preview',arguments:{path:'missing.ndjson',format:'miniperf-capture'}});
  assert.equal(bad.isError,true);
  assert.match(bad.content[0].text,/\S/);
});
