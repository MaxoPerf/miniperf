// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stringify} from 'yaml';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {createMcpServer} from '../dist/mcp.js';
import {Client} from './mcp-client.mjs';

const cli=(...args)=>spawnSync(process.execPath,['dist/cli.js','inspect',...args],{encoding:'utf8'});
async function workspace(t){
  const dir=await mkdtemp(join(tmpdir(),'inspect-policy-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'shop.yaml'),stringify({scenarios:{shop:{steps:[
    {ai:{instruction:'Click Buy',ai_fallback:false,heal:{max_attempts:2,confidence:0.95}}},
    {ai:{instruction:'Order is visible',mode:'runtime',action:'assert'}}]}}}));
  const heal={detectedAt:'2026-12-20T00:00:00Z',from:{by:'testId',value:'a'},to:{by:'text',value:'Buy'},confidence:0.91,reason:'text match',axis:'deterministic',attempt:1};
  await writeFile(join(dir,'run1.ai.ldjson'),[
    JSON.stringify({scenario:'shop',stepId:'checkout.click',iteration:1,heal}),
    JSON.stringify({scenario:'shop',stepId:'other',iteration:1,aiMs:3})].join('\n')+'\n');
  return dir;
}

test('inspect policy prints effective mode, ai_fallback and heal with source',async t=>{
  const dir=await workspace(t);
  const human=cli('policy',join(dir,'shop.yaml'));
  assert.equal(human.status,0,human.stderr);
  assert.match(human.stdout,/ai_fallback=false/);
  assert.match(human.stdout,/heal=maxAttempts:2,confidence:0.95/);
  assert.match(human.stdout,/heal=forbidden/);
  assert.match(human.stdout,/mode=\w+ \(\w+\)/);
  const rows=JSON.parse(cli('policy',join(dir,'shop.yaml'),'--json').stdout);
  assert.equal(rows.length,2);
  assert.equal(rows[0].aiFallback,false);
  assert.equal(rows[1].heal,'forbidden');
  assert.ok(rows.every(r=>r.modeSource));
});

test('inspect heal lists heal events only and ignores other receipt rows',async t=>{
  const dir=await workspace(t);
  const human=cli('heal',dir);
  assert.equal(human.status,0,human.stderr);
  assert.match(human.stdout,/stepId=checkout.click  axis=deterministic  attempt=1  confidence=0.91/);
  assert.equal(human.stdout.trim().split('\n').length,1);
  const rows=JSON.parse(cli('heal',dir,'--json').stdout);
  assert.equal(rows[0].reason,'text match');
  assert.equal(cli('heal').status===0,false);
});

// integration feature: mcpTools/inspect_heal mcpTools/inspect_policy
test('MCP inspect_policy and inspect_heal mirror the CLI and stay in the workspace',async t=>{
  const dir=await workspace(t);
  const server=await createMcpServer({workspace:dir});
  const [a,b]=InMemoryTransport.createLinkedPair();
  const client=new Client({name:'t',version:'1'});
  await Promise.all([server.connect(a),client.connect(b)]);
  t.after(()=>client.close());
  const call=async(name,args)=>{const r=await client.callTool({name,arguments:args});return {error:r.isError,body:JSON.parse(r.content[0].text)}};
  const policy=await call('inspect_policy',{project:'shop.yaml'});
  assert.equal(policy.body.length,2);
  assert.equal(policy.body[0].aiFallback,false);
  const heal=await call('inspect_heal',{runId:'.'});
  assert.equal(heal.body[0].stepId,'checkout.click');
  assert.equal((await call('inspect_policy',{project:'../x.yaml'})).error,true);
});
