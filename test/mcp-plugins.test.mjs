// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const cli = fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const example = fileURLToPath(new URL('../examples/integrations/mcp-result-tools',import.meta.url));
async function connect(t, workspace, flags) {
  const client = new Client({name:'external-extension-reader',version:'1'});
  const transport = new StdioClientTransport({command:process.execPath,args:[cli,'mcp','--workspace',workspace,'--allow-unsigned-plugin',...flags],stderr:'pipe'});
  t.after(() => client.close());
  await client.connect(transport);
  return client;
}
// feature: cliFlags/plugin pluginContributions/mcpTools
test('installed developer package is opt-in and its stdio tool receives the selected result cohort',async t=>{
  const dir = await mkdtemp(join(tmpdir(),'miniperf-mcp-package-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const project = join(dir,'project');
  await mkdir(project);
  await writeFile(join(project,'package.json'),'{"name":"consumer","version":"1.0.0","private":true}');
  const npm = (args,cwd) => execFileSync('npm',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']});
  const archive = JSON.parse(npm(['pack','--json','--ignore-scripts','--pack-destination',dir],example))[0].filename;
  npm(['install','--offline','--ignore-scripts','--no-fund','--no-audit','--legacy-peer-deps',join(dir,archive)],project);
  const base = {schema_version:1,source_kind:'kpi',timestamp:1,scenario_id:'s',scenario_ref:'cart',executor:'fixture',label:'checkout',sample_kind:'transaction'};
  const rows = ['all','passed'].map(outcome=>({...base,outcome,count:1,sum_rt_ms:20,sumsq_rt_ms:400,min_rt_ms:20,max_rt_ms:20,rt_hist:{'20':1}}));
  await writeFile(join(project,'results.ldjson'),rows.map(JSON.stringify).join('\n')+'\n');
  const name = 'plugin.latency.budget';
  const baseClient = await connect(t,project,[]);
  assert.equal((await baseClient.listTools()).tools.some(tool=>tool.name===name),false);
  const client = await connect(t,project,['--plugin','example-miniperf-latency']);
  const tools = (await client.listTools()).tools;
  assert.ok(tools.some(tool=>tool.name==='project_validate'));
  const extension = tools.find(tool=>tool.name===name);
  assert.equal(extension.annotations.readOnlyHint,true);
  assert.equal(extension.inputSchema.properties.options.properties.budgetMs.minimum,0);
  const args = {path:'results.ldjson',filter:{outcome:'passed'},options:{budgetMs:15}};
  assert.deepEqual((await client.callTool({name,arguments:args})).structuredContent,{p95Ms:20,budgetMs:15,overBudget:true});
  assert.equal((await client.callTool({name,arguments:{...args,options:{budgetMs:-1}}})).isError,true);
  assert.equal((await client.callTool({name,arguments:{...args,path:'../outside'}})).isError,true);
});

async function diagnosticPackage(workspace,name,id,toolId,capabilities=['mcp:read']) {
  const pkg = join(workspace,'node_modules',name);
  await mkdir(pkg,{recursive:true});
  await writeFile(join(pkg,'package.json'),JSON.stringify({name,version:'1.0.0',type:'module',exports:'./index.js'}));
  await writeFile(join(pkg,'index.js'),`export default {
    manifest:{id:${JSON.stringify(id)},packageVersion:'1.0.0',sdkVersion:'^0.1.0',configSchema:{type:'object'},
      hooks:[],sampleKinds:[],controls:[],capabilities:${JSON.stringify(capabilities)}},
    contributions:{mcpTools:{[${JSON.stringify(toolId)}]:{
      schemaVersion:'1.0.0', source:'diagnostics',description:'Diagnostic fixture',
      inputSchema:{type:'object',properties:{mode:{type:'string'}},required:['mode'],additionalProperties:false},
      async evaluate({mode},{data,signal}){
        console.log('fixture log outside the protocol');
        if (mode === 'pidhold') { await (await import('node:fs/promises')).writeFile(process.env.MP_PID_FILE,String(process.pid)); await new Promise(()=>{}); }
        if (mode === 'hold') await new Promise((resolve,reject) => signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true}));
        if (mode === 'large') return {output:'x'.repeat(65537)};
        return {valid:data.valid,fields:Object.keys(data).sort()};
      }
    }}}
  };`);
}
test('diagnostic tools bound calls and transfer sizes, cancel active work and keep stdout valid', {timeout:30000}, async t=>{
  const dir = await mkdtemp(join(tmpdir(),'miniperf-mcp-limits-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  await diagnosticPackage(dir,'diagnostic-package','diagnostic','check');
  await writeFile(join(dir,'run.yml'),'execution:\n  - executor: jmeter\n    scenario: {requests: ["http://example.test"]}\n');
  const client = await connect(t,dir,['--plugin','diagnostic-package']);
  const call = (mode,signal) => client.callTool({name:'plugin.diagnostic.check',arguments:{path:'run.yml',options:{mode}}},undefined,{signal});
  assert.deepEqual((await call('inspect')).structuredContent,{valid:true,fields:['diagnostics','valid']});
  assert.match((await call('large')).content[0].text,/64 KiB/);
  assert.match((await call('x'.repeat(17000))).content[0].text,/16 KiB/);
  const controller = new AbortController();
  const waiting = Promise.allSettled(Array.from({length:4},()=>call('hold',controller.signal)));
  const busy = await call('inspect');
  assert.equal(busy.isError,true);
  assert.match(busy.content[0].text,/active/);
  controller.abort();
  assert.ok((await waiting).every(result=>result.status==='rejected'));
  const deadline = Date.now()+4000;
  let probe;
  do {
    await new Promise(resolve=>setTimeout(resolve,100));
    probe = await call('inspect');
  } while (probe.isError && Date.now()<deadline);
  assert.equal(probe.structuredContent?.valid,true);
  const timedOut = await call('hold');
  assert.equal(timedOut.isError,true);
  assert.match(timedOut.content[0].text,/timeout|timed out/i);
});
test('registration rejects ambiguous namespaces and undeclared read capability',async t=>{
  const {createMcpServer} = await import('../dist/mcp.js');
  process.env.MINIPERF_ALLOW_UNSIGNED_PLUGINS='1';
  t.after(() => { delete process.env.MINIPERF_ALLOW_UNSIGNED_PLUGINS; });
  const dir = await mkdtemp(join(tmpdir(),'miniperf-mcp-collision-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  await diagnosticPackage(dir,'alpha','a.b','c');
  await diagnosticPackage(dir,'beta','a','b.c');
  await diagnosticPackage(dir,'no-read','absent','capability',[]);
  await assert.rejects(createMcpServer({workspace:dir,plugins:['alpha','beta']}),/duplicate MCP tool name/);
  await assert.rejects(createMcpServer({workspace:dir,plugins:['no-read']}),/requires mcp:read/);
});

test('agent disconnect while a plugin workload is held ends the server process and leaves no draining worker',{timeout:30000},async t=>{
  const dir = await mkdtemp(join(tmpdir(),'miniperf-mcp-disconnect-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  await diagnosticPackage(dir,'diagnostic-package','diagnostic','check');
  await writeFile(join(dir,'run.yml'),'execution:\n  - executor: jmeter\n    scenario: {requests: ["http://example.test"]}\n');
  const idx = join(dir,'node_modules','diagnostic-package','index.js');
  await writeFile(idx,(await readFile(idx,'utf8')).replace('process.env.MP_PID_FILE',JSON.stringify(join(dir,'pid.txt'))));
  const client = await connect(t,dir,['--plugin','diagnostic-package']);
  const held = client.callTool({name:'plugin.diagnostic.check',arguments:{path:'run.yml',options:{mode:'pidhold'}}}).catch(e=>e);
  let pid = 0;
  for (let i=0;i<100&&!pid;i++) { try { pid = Number(await readFile(join(dir,'pid.txt'),'utf8')) || 0; } catch { await new Promise(r=>setTimeout(r,100)); } }
  assert.ok(pid>0,'plugin worker started and reported its process');
  assert.doesNotThrow(()=>process.kill(pid,0),'server alive while the workload is held');
  await client.close();
  await held;
  let alive = true;
  for (let i=0;i<100&&alive;i++) { try { process.kill(pid,0); await new Promise(r=>setTimeout(r,100)); } catch(e) { if (e.code==='ESRCH') alive=false; else throw e; } }
  assert.equal(alive,false,'server process and its held plugin worker exit after the agent disconnects');
});
