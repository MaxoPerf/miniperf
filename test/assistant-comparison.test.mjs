// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Client } from './mcp-client.mjs';
import * as library from '../dist/index.js';
import { runAssistantCommand } from '../dist/assistant/cli.js';

const cli = fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const path = 'maxoperf-kpis.ldjson';
const filter = {sampleKind:'request',outcome:'failed_assertion',scenarioRef:'private-shop',fromMs:2000,toMs:3000};
const comparison = {
  sampleKind:'request', outcome:'failed_assertion',
  selected:{count:1,p95Ms:80}, all:{count:2,p95Ms:80}, passed:{count:1,p95Ms:15},
  failures:{assertion:1,errorCode:0,unclassified:0}, knownFailures:1,unknownVerdicts:0,p95DifferenceMs:65,
};
const request = ['explain','--results',path,'--tier','request','--filter','failed_assertion',
  '--scenario-ref',filter.scenarioRef,'--from-ms','2000','--to-ms','3000',
  '--endpoint','http://127.0.0.1:1/v1','--prompt','Compare p95','--model','local'];

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(),'assistant-compare-'));
  t.after(() => rm(cwd,{recursive:true,force:true}));
  const writer = await library.LdjsonWriter.create({directory:cwd,flushIntervalMs:0});
  for (const change of [{timestampMs:1000,elapsedMs:500},{},{outcome:'failed_assertion',elapsedMs:80},
    {scenarioRef:'other',elapsedMs:1000},{timestampMs:3000,elapsedMs:400}]) {
    await writer.add({timestampMs:2000,scenarioRef:filter.scenarioRef,scenarioId:'private-id',
      executor:'k6',sampleKind:'request',label:'private-label',elapsedMs:15,outcome:'passed',...change});
  }
  await writer.finalize();
  return cwd;
}

// feature: commands/mcp mcpTools/results_explain
// feature: cliFlags/workspace
test('library and stdio MCP return the same opt-in aggregate comparison, retaining existing defaults', async t => {
  const workspace = await fixture(t);
  const client = new Client({name:'compare',version:'1'},{capabilities:{}});
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({command:process.execPath,args:[cli,'mcp','--workspace',workspace]}));
  const call = (options) => client.callTool({name:'results_explain',arguments:{path,filter,...options}});
  const tool = (await client.listTools()).tools.find(item => item.name==='results_explain');
  assert.equal(tool.inputSchema.properties.includeResultComparison.type,'boolean');
  for (const options of [{}, {includeResultComparison:true}]) {
    const mcp = JSON.parse((await call(options)).content[0].text);
    const sdk = await library.explainResults(workspace,path,filter,options);
    assert.deepEqual(JSON.parse(JSON.stringify(sdk)),mcp);
    assert.deepEqual(mcp.comparison,options.includeResultComparison ? comparison : undefined);
    assert.equal(mcp.explanation.p95DifferenceMs,65);
  }
  for (const invalid of [{...filter,fromMs:1},{...filter,outcome:'failed'},{...filter,scenario:'shop'}]) {
    assert.equal((await call({filter:invalid})).isError,true);
    await assert.rejects(library.explainResults(workspace,path,invalid));
  }
  await assert.rejects(library.explainResults(workspace,'../outside.ldjson',filter),/outside workspace/);
  await assert.rejects(library.explainResults(workspace,path,filter,{includeResultComparison:'true'}));
});

// feature: commands/assistant
test('comparison context is aggregate-only, distinct from selected summary and bound to approval', async t => {
  const cwd = await fixture(t);
  const {stdout} = await promisify(execFile)(process.execPath,[cli,'assistant',...request,'-include-result-comparison'],{cwd,signal:t.signal});
  const [local,provider] = stdout.trim().split('\n').map(JSON.parse);
  assert.deepEqual(local.results.comparison, comparison);
  assert.deepEqual(JSON.parse(provider.preview.request.messages[0].content.split('\n').at(-1)), comparison);
  assert.doesNotMatch(JSON.stringify(provider), /private-|maxoperf-kpis|fromMs|toMs/);
  for (const [args,expected] of [
    [[...request,'--include-result-summary','--include-result-comparison'],/choose/i],
    [[...request,'--include-result-comparison','--from-ms=1000'],/repeated/i],
    [['explain','--results',path,'--include-result-comparison'],/provider/i],
    [['author',...request.slice(1),'--include-result-comparison'],/diagnose or explain/i],
    [[...request,'--include-result-summary','--send','--approve-digest',provider.preview.digest],/differs from approved preview/],
  ]) {
    let error='';
    assert.equal(await runAssistantCommand(args,cwd,{stdout:()=>{},stderr:s=>{error+=s;}}),1);
    assert.match(error,expected);
  }
});
