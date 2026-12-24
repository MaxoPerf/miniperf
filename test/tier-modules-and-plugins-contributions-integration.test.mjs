// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {createMcpServer} from '../dist/mcp.js';
import {compilePlan} from '../dist/plan.js';
import {runPluginTool} from '../dist/plugin-tool.js';
import {runSession} from '../dist/session.js';

// The fixture packages are unsigned. Each test file runs in its own process.
process.env.MINIPERF_ALLOW_UNSIGNED_PLUGINS='1';

/** A project folder with an installed plugin package. */
async function project(t,contributions,{capabilities=[],configSchema={type:'object'}}={}) {
  const root=await mkdtemp(join(tmpdir(),'plugin-parts-')),pack=join(root,'node_modules/acme-pack');
  t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(pack,{recursive:true});
  await writeFile(join(root,'package.json'),'{"private":true}');
  await writeFile(join(root,'data.jtl'),'timeStamp,elapsed,label,responseCode,responseMessage,success\n1700000000000,25,cart,200,OK,true\n1700000001000,75,cart,500,No,false\n');
  await writeFile(join(pack,'package.json'),JSON.stringify({name:'acme-pack',version:'1.0.0',type:'module',exports:'./index.js'}));
  await writeFile(join(pack,'index.js'),`import {appendFileSync} from 'node:fs';import {isMainThread} from 'node:worker_threads';
const log=line=>appendFileSync(${JSON.stringify(join(root,'calls'))},line+'\\n');
export default {manifest:${JSON.stringify({id:'acme',packageVersion:'1.0.0',sdkVersion:'^0.1.0',configSchema,hooks:[],sampleKinds:[],controls:[],capabilities})},contributions:${contributions}};`);
  return {root,calls:async()=>(await readFile(join(root,'calls'),'utf8').catch(()=>'')).split('\n').filter(Boolean),
    run:(change={},options={})=>{
      const config={settings:{plugins:['acme-pack']},execution:[{executor:'external-results-loader','data-file':'data.jtl'}],...change};
      return runSession(compilePlan(config),config,{projectDir:root,artifactsDir:root,...options});
    }};
}

// feature: pluginContributions/panels
test('a run offers the panels of a plugin and renders them outside the main thread',async t=>{
  const {run}=await project(t,`{panels:{view:{renderView:s=>s.label+' '+s.p95Ms+' ms '+isMainThread},plain:{render:()=>'plain text'},broken:{renderView:()=>7}}}`);
  let panels;
  await run({},{onPanels:list=>{panels=Object.fromEntries(list.map(panel=>[panel.id,panel]));}});
  const live=new AbortController().signal;
  assert.equal(await panels['acme:view'].render({label:'cart',p95Ms:75},live),'cart 75 ms false');
  assert.equal(await panels['acme:plain'].render({},live),'plain text');
  await assert.rejects(panels['acme:broken'].render({},live),/Panel must return text/);
  await run({settings:{}},{onPanels:list=>{panels=list;}});
  assert.deepEqual(panels,[]);
});

// feature: pluginContributions/tools
test('a command tool gets its arguments and project, and its number is the exit code',async t=>{
  const {root,calls}=await project(t,`{tools:{echo:{run(args,ctx){log(JSON.stringify([args,ctx.projectDir,ctx.offline]));return 7;}},bad:{run:()=>'done'}}}`);
  assert.equal(await runPluginTool(['--offline','--plugin','acme-pack','acme:echo','--','--plugin','a b'],root),7);
  assert.deepEqual((await calls()).map(line=>JSON.parse(line)),[[['--plugin','a b'],root,true]]);
  await assert.rejects(runPluginTool(['--plugin','acme-pack','acme:bad'],root),/Command tool acme:bad must return an integer exit code from 0 to 255/);
  await assert.rejects(runPluginTool(['--plugin','acme-pack','acme:none'],root),/No command tool registered for "acme:none" in acme-pack/);
});

// feature: pluginContributions/mcpTools
test('the MCP server gives a plugin tool the selected results and checks its options',async t=>{
  const tool=`{mcpTools:{budget:{schemaVersion:'1.0.0',source:'results',description:'Budget',
    inputSchema:{type:'object',properties:{max:{type:'number'}},required:['max'],additionalProperties:false},
    evaluate:({max},{data})=>({count:data.count,over:data.p95Ms>max})}}}`;
  const {root}=await project(t,tool,{capabilities:['mcp:read']});
  const row={schema_version:1,source_kind:'kpi',timestamp:1,scenario_id:'s',scenario_ref:'cart',executor:'fixture',label:'cart',sample_kind:'transaction',
    count:1,sum_rt_ms:20,sumsq_rt_ms:400,min_rt_ms:20,max_rt_ms:20,rt_hist:{20:1}};
  await writeFile(join(root,'results.ldjson'),['all','passed'].map(outcome=>JSON.stringify({...row,outcome})+'\n').join(''));
  const client=new Client({name:'reader',version:'1'}),[here,there]=InMemoryTransport.createLinkedPair();
  await (await createMcpServer({workspace:root,plugins:['acme-pack']})).connect(there);
  await client.connect(here);
  t.after(()=>client.close());
  const call=max=>client.callTool({name:'plugin.acme.budget',arguments:{path:'results.ldjson',options:{max}}});
  assert.deepEqual((await call(15)).structuredContent,{count:1,over:true});
  assert.deepEqual((await call(25)).structuredContent,{count:1,over:false});
  assert.equal((await call('low')).isError,true);
  const {root:plain}=await project(t,tool);
  await assert.rejects(createMcpServer({workspace:plain,plugins:['acme-pack']}),/requires mcp:read/);
});

// feature: pluginContributions/monitorSources
test('a monitor source of a plugin needs a grant, then its values are saved and judged',async t=>{
  const {root,run,calls}=await project(t,`{monitorSources:{depth:{create(spec){log(JSON.stringify(spec));return async()=>({value:42,unit:'count',labels:{tenant:'a'}});}}}}`);
  const services=[{module:'monitoring','acme:depth':[{label:'queue',metric:'depth',unit:'count',logging:true,queue:'mail'}]}];
  await assert.rejects(run({services}),/allow-monitor acme:depth/);
  assert.deepEqual(await calls(),[]);
  const samples=[];
  await run({services},{monitorPermissions:['acme:depth'],onMonitoring:sample=>{samples.push(sample);}});
  // The host keeps the scheduling fields.
  assert.deepEqual(await calls(),['{"queue":"mail"}']);
  assert.ok(samples.length);
  for(const {source,metric,value,unit} of samples)assert.deepEqual([source,metric,value,unit],['queue','depth{tenant=a}',42,'count']);
  assert.match(await readFile(join(root,'monitor-queue-depth.csv'),'utf8'),/,42,count,tenant=a\n/);
});

// feature: pluginContributions/installers
test('a tool check runs the installer of a plugin and nothing else',async t=>{
  const {run,calls}=await project(t,`{installers:{helper:{install(config,ctx){log(config.version+' '+ctx.offline);if(config.version==='9')throw Error('no such release');}}},
    reporters:{out:{flush(){log('flush');}}}}`,{configSchema:{type:'object',properties:{version:{type:'string'}}}});
  const check=version=>run({modules:{'acme:helper':{version},'install-checker':{include:['acme:helper'],offline:true}},services:['install-checker'],reporting:['acme:out']});
  await check('2');
  assert.deepEqual(await calls(),['2 true']);
  await assert.rejects(check('9'),/Tool checks failed: acme:helper/);
  await assert.rejects(check(3),/Tool checks failed: acme:helper/);
  assert.deepEqual(await calls(),['2 true','9 true']);
});
