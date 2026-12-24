// tier: e2e
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Client } from './mcp-client.mjs';
import { runAssistantCommand } from '../dist/assistant/cli.js';
import { LdjsonWriter } from '../dist/ldjson.js';

const cli = fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const path = 'maxoperf-kpis.ldjson';
const scope = {
  scenarioId:'private-id', scenarioRef:'private-ref', executor:'k6', label:'-private=label',
  stepLabel:'private step', sampleKind:'request',
};
const provider = ['--endpoint','http://127.0.0.1:1/v1','--prompt','Explain','--model','local','--include-result-summary'];

async function fixture(t, changes) {
  const directory = await mkdtemp(join(tmpdir(),'assistant-selection-'));
  t.after(() => rm(directory,{recursive:true,force:true}));
  const writer = await LdjsonWriter.create({directory,flushIntervalMs:0});
  for (const change of changes) await writer.add({...scope,timestampMs:2000,outcome:'passed',elapsedMs:10,...change});
  await writer.finalize();
  return directory;
}

test('assistant explain matches stdio MCP for an exact time window, scope and outcome', async t => {
  const cwd = await fixture(t, [
    {timestampMs:1000}, {}, {outcome:'failed_assertion',elapsedMs:200},
    {scenarioId:'other'}, {scenarioRef:'other'}, {executor:'other'}, {label:'other'},
    {stepLabel:'other'}, {sampleKind:'step'}, {timestampMs:3000},
  ]);
  const args = ['assistant','explain','-results',path,'--scenario-id',scope.scenarioId,
    '-scenario-ref='+scope.scenarioRef,'--executor=k6','-label',scope.label,'--step-label',scope.stepLabel,
    '-tier=request','--filter=failed_assertion','--from-ms','2000','-to-ms=3000',...provider];
  const {stdout} = await promisify(execFile)(process.execPath,[cli,...args],{cwd,signal:t.signal});
  const [local,preview] = stdout.trim().split('\n').map(JSON.parse);
  const filter = {...scope,outcome:'failed_assertion',fromMs:2000,toMs:3000};
  assert.deepEqual(local.results.evidence.filter,filter);
  assert.deepEqual(local.results.evidence.p95, {
    binMs:200, binCount:1, firstWindow:{fromMs:2000,toMs:3000,binCount:1},
  });
  const {selected,all,passed} = local.results.explanation;
  assert.deepEqual([selected,all,passed], [{count:1,p95Ms:200},{count:2,p95Ms:200},{count:1,p95Ms:10}]);
  assert.doesNotMatch(JSON.stringify(preview), /private|maxoperf-kpis/);
  const context = preview.preview.request.messages[0].content.split('\n').at(-1);
  assert.deepEqual(JSON.parse(context),{samples:1,failures:[{category:'assertion',count:1}],p95Ms:200,p99Ms:200});

  const client = new Client({name:'assistant-parity',version:'1'},{capabilities:{}});
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({command:process.execPath,args:[cli,'mcp','--workspace',cwd]}));
  const result = await client.callTool({name:'results_explain',arguments:{path,filter}});
  assert.deepEqual(JSON.parse(result.content[0].text),local.results);
});

test('scoped diagnosis preserves an unavailable verdict count in the provider preview', async t => {
  const cwd = await fixture(t,[{elapsedMs:null,outcome:'unclassified'}]);
  let output='';
  const code = await runAssistantCommand(['diagnose','--results',path,'-sample-kind','request','--outcome','passed',...provider],cwd,{
    stdout:s=>{output+=s;},stderr:s=>{output+=s;},
  });
  assert.equal(code,0,output);
  const [local,preview] = output.trim().split('\n').map(JSON.parse);
  assert.equal(local.results.explanation.selected.count,null);
  assert.equal(local.results.evidence.p95,null);
  assert.deepEqual(JSON.parse(preview.preview.request.messages[0].content.split('\n').at(-1)),
    {samples:null,failures:null,p95Ms:null,p99Ms:null});
});

test('invalid or ambiguous selections fail before provider preview', async t => {
  const cwd = await fixture(t,[{}]);
  for (const extra of [
    ['--filter','invalid'], ['--tier','invalid'], ['--tier','step','-sample-kind','request'],
    ['--filter=passed','-outcome=all'], ['--from-ms=1001'], ['--from-ms','1e3'], ['--to-ms='],
    ['--from-ms=3000','--to-ms=1000'], ['--from-ms=9007199254741000'], ['--label'],
  ]) {
    let output='';
    const code = await runAssistantCommand(['explain','--results',path,...provider,...extra],cwd,{
      stdout:s=>{output+=s;}, stderr:()=>{},
    });
    assert.equal(code,1,extra.join(' '));
    assert.equal(output,'');
  }
  let error='';
  assert.equal(await runAssistantCommand(['explain','-tier=step'],cwd,{stderr:s=>{error+=s;}}),1);
  assert.match(error,/--results/);
});

test('exclude-failed-transactions uses the passed outcome and keeps the selected tier', async t => {
  const cwd = await fixture(t,[{},{outcome:'failed_error_code'}]);
  let output='';
  const code = await runAssistantCommand(['explain','--results='+path,'-exclude-failed-transactions','--tier','request'],cwd,{
    stdout:s=>{output+=s;},stderr:s=>{output+=s;},
  });
  assert.equal(code,0,output);
  const {results} = JSON.parse(output);
  assert.deepEqual(results.evidence.filter,{outcome:'passed',sampleKind:'request'});
  assert.equal(results.explanation.selected.count,1);
  assert.equal(results.explanation.all.count,2);
});

test('the first cited second contributes to the selected histogram even across ties, aliases and other outcomes', async t => {
  const cwd = await fixture(t, [
    {timestampMs:1000,elapsedMs:80},
    {timestampMs:2000,elapsedMs:80,outcome:'failed_assertion'},
    {timestampMs:3000,elapsedMs:80,scenarioId:'another'},
    {timestampMs:7000,elapsedMs:80}, {timestampMs:4000,elapsedMs:80},
    {timestampMs:5000,elapsedMs:null,outcome:'failed_error_code'},
    ...Array.from({length:17},()=>({timestampMs:2000,elapsedMs:1})),
    {timestampMs:6000,elapsedMs:160},
  ]);
  const {explainResults} = await import('../dist/index.js');
  const filter = {sampleKind:'request',scenarioId:scope.scenarioId,outcome:'passed',fromMs:2000};
  const report = await explainResults(cwd,path,filter);
  assert.equal(report.summary.count,20);
  assert.equal(report.summary.p95Ms,80);
  const {p95} = report.evidence;
  assert.deepEqual(p95,{binMs:80,binCount:2,firstWindow:{fromMs:4000,toMs:5000,binCount:1}});
  const replay = await explainResults(cwd,path,{...filter,fromMs:p95.firstWindow.fromMs,toMs:p95.firstWindow.toMs});
  assert.equal(replay.summary.rtHist[p95.binMs],p95.firstWindow.binCount);
  for (const change of [{outcome:'all'}, {fromMs:8000}]) {
    const missing = await explainResults(cwd,path,{...filter,...change});
    assert.equal(missing.evidence.p95,null);
  }
});
