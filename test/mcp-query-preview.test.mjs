// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {ElicitRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {createMcpServer} from '../dist/mcp.js';
import {Client} from './mcp-client.mjs';

const path='shop.yaml';
const block=`version: 1
scenarios:
  shop:
    steps:
      - request:
          url: https://example.test
          params:
            - - token
              - PRIVATE-old
            - - filter
              - public-old
            - - token
              - |-
                PRIVATE-first
                PRIVATE-next
`;
const compact=`version: 1
scenarios:
  shop:
    steps:
      - request: {url: https://example.test, query: [[sort, public-order], [API-Key, PRIVATE-compact], [session, PRIVATE-session]]}
`;
const json=JSON.stringify({version:1,scenarios:{shop:{steps:[{request:{
  url:'https://example.test',params:[['filter','public-new'],['token','PRIVATE-json']],
  query:[['Authorization','PRIVATE-auth'],['csrf','PRIVATE-csrf']]
}}]}}}).replace('"token"','"to\\u006ben"');

async function fixture(t){
  const workspace=await mkdtemp(join(tmpdir(),'mp-query-'));
  t.after(()=>rm(workspace,{recursive:true,force:true}));
  const server=await createMcpServer({workspace,allowWrites:true});
  const client=new Client({name:'query-preview',version:'1'},{capabilities:{elicitation:{form:{}}}});
  client.setRequestHandler(ElicitRequestSchema,async()=>({action:'accept',content:{confirm:true}}));
  const [a,b]=InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  t.after(async()=>{await client.close();await server.close();});
  const call=async(name,args)=>{
    const result=await client.callTool({name,arguments:{path,...args}});
    assert.ok(!result.isError);
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE-/);
    return JSON.parse(result.content[0].text);
  };
  const file=join(workspace,path);
  async function preview(before,content){
    await writeFile(file,before);
    const review=await call('project_preview',{content});
    assert.equal(review.valid,true);
    assert.match(review.diff,/REDACTED/);
    assert.equal(await readFile(file,'utf8'),before);
    return review;
  }
  return {file,preview,call,client};
}

test('project_preview masks both sides of ordered query edits without modifying approved bytes',async t=>{
  const {file,preview,call,client}=await fixture(t);
  const review=await preview(block,compact);
  assert.match(review.diff,/public-old/);
  assert.match(review.diff,/public-order/);
  const {previewId,baseDigest,diff}=await preview(compact,json);
  assert.match(diff,/public-new/);
  // An approval prompt cannot show credential values, so the write is refused.
  const refused=await client.callTool({name:'project_apply',arguments:{path,content:json,baseDigest,previewId,confirmed:true}});
  assert.match(refused.content[0].text,/cannot be shown safely/);
  assert.doesNotMatch(JSON.stringify(refused),/PRIVATE-/);
  assert.equal(await readFile(file,'utf8'),compact);
  // A change the prompt can show is written byte for byte.
  // Lines with credentials that stay unchanged do not block an edit elsewhere.
  const open=compact+'# reviewed\n';
  const next=await call('project_preview',{content:open});
  assert.ok((await call('project_apply',{content:open,baseDigest:next.baseDigest,previewId:next.previewId,confirmed:true})).applied);
  assert.equal(await readFile(file,'utf8'),open);
});

test('project_preview does not expose an alias target or malformed current YAML',async t=>{
  const {preview}=await fixture(t);
  for(const before of [
    'public: &v PRIVATE-alias\nquery: [[token, *v]]',
    'params: [[password, PRIVATE-unclosed]',
    'params: [[token, PRIVATE-a], [password, PRIVATE-b, invalid]]',
    'query: {sort: public-order, session: PRIVATE-sid}',
    'params: [[token, PRIVATE-before]]\n---\nquery: [[token, PRIVATE-after]]',
  ])assert.match((await preview(before,compact)).diff,/public-order/);
});

test('monitor previews expose kinds and counts but hide arbitrary values and validate thresholds',async t=>{
  const {preview,call}=await fixture(t);
  const content=`execution:
  - executor: external-results-loader
    dataFile: input.jtl
settings:
  env: {QUEUE: PRIVATE-queue}
services:
  - module: monitoring
    command:
      - label: queue
        metric: lag
        unit: milliseconds
        command: [/usr/bin/printf, PRIVATE-command]
    prometheus:
      - query: PRIVATE-expression
    newRelic:
      - query: PRIVATE-nrql
    criteria:
      - {source: queue, metric: lag, above: 1s}
`;
  const result=await preview(content.replace('PRIVATE-command','PRIVATE-old'),content);
  const summary={module:'monitoring',sources:[{kind:'prometheus',count:1},{kind:'new-relic',count:1},{kind:'command',count:1}],criteriaCount:1};
  assert.deepEqual(result.plan.services,[summary]);
  assert.deepEqual((await call('project_validate',{})).plan.services,[summary]);
  const invalid=await call('project_preview',{content:content.replace('above: 1s','above: PRIVATE-invalid')});
  assert.equal(invalid.valid,false);
  assert.equal(invalid.previewId,undefined);
});
