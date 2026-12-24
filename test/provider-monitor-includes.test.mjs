// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {compileConfig} from '../dist/config.js';
import {applyBinding,previewBinding} from '../dist/services/provider-binding.js';

const source=`monitorVersion: 1
parameters:
  queue: {type: identifier}
services:
  - module: monitoring
    prometheus:
      - endpoint: http://127.0.0.1:9090
        query: 'lag_ms{queue="{{queue}}"}'
        label: queue
        metric: lag
        unit: milliseconds
`.replaceAll('\n','\r\n');
const pin=createHash('sha256').update(source).digest('hex');
const include=as=>({path:'queue.yaml',as,with:{queue:as},sha256:pin});
async function project(t){
  const projectDir=await mkdtemp(join(tmpdir(),'miniperf-provider-'));
  t.after(()=>rm(projectDir,{recursive:true,force:true}));
  const write=(file,data)=>writeFile(join(projectDir,file),typeof data==='string'?data:JSON.stringify(data));
  await write('queue.yaml',source);
  const input={projectDir,entrypoint:'run.yaml',expectedProjectId:'prj-0000000001',
    expectedWorkspaceId:'ws-0000000001',testId:'tst-0000000001'};
  const uploads=[];
  const client={
    preview:async()=>({workspaceId:input.expectedWorkspaceId,projectId:input.expectedProjectId}),
    request:async(url,options)=>{
      if(!options)return {files:[]};
      uploads.push(JSON.parse(options.body));
      return {fileId:'file-id',uploadUrl:'https://example.invalid/upload'};
    },
    putPresigned:async()=>{}
  };
  return {input,client,write,uploads};
}

test('repeated monitor imports upload one copy and discover both data source spellings',async t=>{
  const {input,client,write,uploads}=await project(t);
  await write('run.yaml',{includedConfigs:['common.yaml',include('orders')],
    execution:[{scenario:{dataSources:['items.csv']}}]});
  await write('common.yaml',{'included-configs':[include('returns')],
    scenarios:{checkout:{'data-sources':[{path:'items.csv'}]},cart:{dataSources:[{path:'cart.csv'}]}}});
  await write('items.csv','item\nbook');
  await write('cart.csv','count\n2');
  const review=await previewBinding(client,input);
  const files=['run.yaml','common.yaml','queue.yaml','items.csv','cart.csv'];
  assert.deepEqual(review.files.map(file=>file.filename),files);
  assert.equal(review.files.find(file=>file.filename==='queue.yaml').sha256,pin);
  await applyBinding(client,input,review,{approved:true,digest:review.digest});
  assert.deepEqual(uploads.filter(row=>row.filename).map(row=>row.filename),files);
});

test('each include pin is checked even when an earlier occurrence was valid or assets were supplied',async t=>{
  const {input,client,write,uploads}=await project(t);
  await write('run.yaml',{'included-configs':[include('orders'),{...include('returns'),sha256:'a'.repeat(64)}]});
  for(const assets of [undefined,['queue.yaml']]){
    await assert.rejects(previewBinding(client,{...input,assets}),/SHA-?256|digest/i);
  }
  await write('run.yaml',{includedConfigs:[include('orders')]});
  const review=await previewBinding(client,input);
  await write('queue.yaml',source.replaceAll('\r\n','\n'));
  await assert.rejects(applyBinding(client,input,review,{approved:true,digest:review.digest}),/SHA-?256|digest/i);
  assert.deepEqual(uploads,[]);
});

test('binding rejects ambiguous aliases, malformed imports and unreviewed local references',async t=>{
  const {input,client,write,uploads}=await project(t);
  for(const config of [
    {includedConfigs:[], 'included-configs':[]},
    {execution:{scenario:{dataSources:[], 'data-sources':[]}}},
    {includedConfigs:[{...include('orders'),sha256:'bad'}]},
    {includedConfigs:[{...include('orders'),path:'https://example.invalid/queue.yaml'}]},
    {includedConfigs:[{as:'orders'}]},
    {includedConfigs:include('orders')},
    {includedConfigs:[['queue.yaml']]},
  ]){
    await write('run.yaml',config);
    await assert.rejects(previewBinding(client,input));
  }
  await write('run.yaml',{includedConfigs:[include('orders')]});
  await assert.rejects(previewBinding(client,{...input,assets:[]}),/missing from binding/);
  assert.deepEqual(uploads,[]);
});

test('compiler and binding discover an unpinned monitor inherited through a YAML merge key',async t=>{
  const {input,client,write}=await project(t);
  await write('run.yaml',`<<:
  includedConfigs:
    - path: queue.yaml
      as: orders
      with: {queue: orders}
`);
  const compiled=await compileConfig([input.entrypoint],{cwd:input.projectDir});
  assert.equal(compiled.config.services[0].prometheus[0].label,'orders.queue');
  const review=await previewBinding(client,input);
  assert.deepEqual(review.files.map(file=>file.filename),['run.yaml','queue.yaml']);
});
