// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {createServer} from 'node:https';
import {execFile,spawn} from 'node:child_process';
import {readdir} from 'node:fs/promises';
import {promisify} from 'node:util';
import {join,resolve} from 'node:path';
import {once} from 'node:events';
import {createMcpExpressApp} from '@modelcontextprotocol/sdk/server/express.js';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {compileJourney,runJourney,previewJourneyBundle} from '../dist/index.js';
import {inspectFrozenPlan} from '../dist/journey/api.js';

const exec=promisify(execFile);
async function fixture(t){
  const root=await mkdtemp(resolve('.resource-grant-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'policy.yaml'),manifestPath=join(root,'assignment.json');
  const assignment={runId:'run-1',runnerId:'worker-1',manifestPath};
  await writeFile(manifestPath,JSON.stringify({version:1,scenarios:[
    {executor:'journey',executionIndex:0,scenarioRef:'policy',scenarioId:'scn-0000000000',artifactStem:'00-scn-0000000000'}
  ]}));
  await writeFile(file,await readFile('examples/api/journey/mcp-tunnel.yaml'));
  await compileJourney(file,{signal:t.signal});
  const {revision}=previewJourneyBundle(file);
  const {mcpResources:{sha256}}=await inspectFrozenPlan(file,t.signal);
  const tunnels={stock:'https://warehouse.invalid'};
  const grant={version:1,runId:assignment.runId,runnerId:assignment.runnerId,revision,sha256,origins:tunnels,expiresAtMs:Date.now()+60000};
  const run=(resourceGrant,options={})=>runJourney(file,{assignment:{...assignment,resourceGrant},tunnels,
    signal:t.signal,frozen:true,directory:join(root,'out'),...options});
  return {root,assignment,file,tunnels,grant,run};
}

test('managed resource grants cannot be substituted or combined with local authority',async t=>{
  const {root,grant,run}=await fixture(t);
  for(const change of [{runnerId:'other'},{runId:'other'},{version:2},{expiresAtMs:1},{grant:true},
    {origins:{stock:'https://other.invalid'}},{sha256:'f'.repeat(64)},{revision:'e'.repeat(64)}]){
    await assert.rejects(run({...grant,...change}),/resource grant/i);
  }
  for(const patch of [{trustTools:true},{provider:{}},{frozen:false},{debug:{}},{secrets:{PASS:'private'}},{tunnels:undefined}])
    await assert.rejects(run(grant,patch),/resource grant/i);
  await assert.rejects(run(undefined),/isolated frozen replay/);
  await assert.rejects(readFile(join(root,'out')),{code:'ENOENT'});
});

test('the supervisor can grant only the reviewed fixed MCP reads over HTTPS',async t=>{
  const {root,file,assignment,grant}=await fixture(t);
  const cert=join(root,'server.crt'),key=join(root,'server.key');
  await exec('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=127.0.0.1',
    '-addext','subjectAltName=IP:127.0.0.1','-keyout',key,'-out',cert]);
  let requests=0,reads=0,version='1.0.0';
  const app=createMcpExpressApp();
  app.post('/mcp',async(req,res)=>{
    requests++;
    const server=new McpServer({name:'warehouse',version});
    server.registerResource('stock-policy','warehouse://books/policy',{},async uri=>{
      reads++;
      return {contents:[{uri:uri.href,text:'Reserve only books in stock.'}]};
    });
    const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined});
    res.on('close',()=>server.close());
    await server.connect(transport);
    await transport.handleRequest(req,res,req.body);
  });
  const listener=createServer({key:await readFile(key),cert:await readFile(cert)},app);
  listener.listen(0,'127.0.0.1');
  await once(listener,'listening');
  t.after(()=>{listener.closeAllConnections();listener.close()});
  grant.origins={stock:'https://127.0.0.1:'+listener.address().port};
  const invoke=(value,...args)=>exec(process.execPath,[resolve('dist/cli.js'),'run',file,'--frozen','--json',...args],{cwd:root,timeout:15000,
    env:{...process.env,NODE_EXTRA_CA_CERTS:cert,MAXOPERF_RUN_ID:assignment.runId,MAXOPERF_RUNNER_ID:assignment.runnerId,
      MAXOPERF_SCENARIO_MANIFEST:assignment.manifestPath,MAXOPERF_TUNNEL_ORIGINS:JSON.stringify(grant.origins),
      MAXOPERF_MCP_RESOURCE_GRANT:JSON.stringify(value)}});
  await assert.rejects(invoke({...grant,sha256:'0'.repeat(64)}),/resource grant/i);
  await assert.rejects(invoke(grant,'--trust-tools'),/isolated frozen assignment/);
  assert.equal(requests,0);
  // Server upgraded after the review: the approved read must not run.
  version='1.0.1';
  await assert.rejects(invoke(grant),error=>{
    assert.match(error.stderr+error.stdout,/MCP server version mismatch/);
    assert.doesNotMatch(error.stderr+error.stdout,/Reserve only books|warehouse:/);
    return true;
  });
  assert.ok(requests>0);
  assert.equal(reads,0);
  version='1.0.0';
  const {stdout,stderr}=await invoke(grant);
  assert.equal(JSON.parse(stdout).completed,1);
  assert.equal(reads,2);
  assert.doesNotMatch(stdout+stderr,/Reserve only books|warehouse:|MAXOPERF_MCP_RESOURCE_GRANT/);
});

test('a reviewed tunnel token secret authorizes the MCP read and stays out of output and results',async t=>{
  const {root,file,assignment,grant}=await fixture(t);
  const cert=join(root,'server.crt'),key=join(root,'server.key');
  await exec('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=127.0.0.1',
    '-addext','subjectAltName=IP:127.0.0.1','-keyout',key,'-out',cert]);
  const token='mcp-token-canary-7f3a';
  let reads=0,current=token;
  const app=createMcpExpressApp();
  app.post('/mcp',async(req,res)=>{
    if(req.headers.authorization!=='Bearer '+current){res.status(401).end();return;}
    const server=new McpServer({name:'warehouse',version:'1.0.0'});
    server.registerResource('stock-policy','warehouse://books/policy',{},async uri=>{
      reads++;
      return {contents:[{uri:uri.href,text:'Reserve only books in stock.'}]};
    });
    const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined});
    res.on('close',()=>server.close());
    await server.connect(transport);
    await transport.handleRequest(req,res,req.body);
  });
  const listener=createServer({key:await readFile(key),cert:await readFile(cert)},app);
  listener.listen(0,'127.0.0.1');
  await once(listener,'listening');
  t.after(()=>{listener.closeAllConnections();listener.close()});
  grant.origins={stock:'https://127.0.0.1:'+listener.address().port};
  // The worker supervisor hands secrets over on descriptor 3, never in the environment.
  const invoke=async secrets=>{
    const child=spawn(process.execPath,[resolve('dist/cli.js'),'run',file,'--frozen','--json'],{cwd:root,
      stdio:['ignore','pipe','pipe','pipe'],timeout:30000,
      env:{...process.env,NODE_EXTRA_CA_CERTS:cert,MAXOPERF_RUN_ID:assignment.runId,MAXOPERF_RUNNER_ID:assignment.runnerId,
        MAXOPERF_SCENARIO_MANIFEST:assignment.manifestPath,MAXOPERF_TUNNEL_ORIGINS:JSON.stringify(grant.origins),
        MAXOPERF_MCP_RESOURCE_GRANT:JSON.stringify(grant),MAXOPERF_SECRET_FD:'3'}});
    let output='';
    for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>output+=chunk);
    child.stdio[3].on('error',()=>{});
    child.stdio[3].end(JSON.stringify(secrets));
    const [code]=await once(child,'close');
    assert.ok(!output.includes(token),'token in worker output');
    return {code,output};
  };
  const foreign=await invoke({PASS:token});
  assert.notEqual(foreign.code,0);
  assert.match(foreign.output,/resource grant/i);
  const wrong=await invoke({stock:'wrong-token'});
  assert.notEqual(wrong.code,0);
  current='revoked';
  assert.notEqual((await invoke({stock:token})).code,0);
  assert.equal(reads,0);
  current=token;
  const ok=await invoke({stock:token});
  assert.equal(ok.code,0,ok.output);
  assert.equal(reads,2);
  for(const entry of await readdir(root,{recursive:true,withFileTypes:true}))
    if(entry.isFile())assert.ok(!(await readFile(join(entry.parentPath,entry.name),'utf8')).includes(token),entry.name);
});

test('a resource grant cannot activate AI evidence, unused commands or project hooks',async t=>{
  const {file,run,grant}=await fixture(t);
  const {parse,stringify}=await import('yaml');
  const source=await readFile(file,'utf8');
  for(const change of [
    doc=>doc.scenarios.policy.steps.push({ai:{instruction:'Evaluate',mode:'runtime',tools:[{call:'inventory.policy'}]}}),
    doc=>doc.mcp.servers.extra={command:'echo'},
    doc=>doc.tools.inventory.functions.other={ai:true},
    doc=>doc.hooks={beforeRun:[{call:'inventory.policy'}]},
    doc=>doc.scenarios.policy.hooks={before:[{call:'inventory.policy'}]},
    doc=>doc.scenarios.policy.steps[0].with={uri:'other'}
  ]){
    const doc=parse(source);
    change(doc);
    await writeFile(file,stringify(doc));
    await compileJourney(file,{signal:t.signal});
    const {revision}=previewJourneyBundle(file);
    const plan=await inspectFrozenPlan(file,t.signal);
    await assert.rejects(run({...grant,revision,sha256:plan.mcpResources?.sha256??grant.sha256}),/resource grant/i);
  }
});

test('resource envelope is canonical, bounded and cleared on every parse attempt',async t=>{
  const {takeResourceGrant}=await import('../dist/journey/managed.js');
  const {grant}=await fixture(t);
  const name='MAXOPERF_MCP_RESOURCE_GRANT',saved=process.env[name];
  t.after(()=>{if(saved===undefined)delete process.env[name];else process.env[name]=saved;});
  const canonical=JSON.stringify(grant);
  for(const raw of ['','null','x'.repeat(9217),canonical+' ',canonical.replace('{','{"version":1,'),JSON.stringify({...grant,extra:1})]){
    process.env[name]=raw;
    assert.throws(takeResourceGrant,/resource grant/i);
    assert.equal(process.env[name],undefined);
  }
  process.env[name]=canonical;
  assert.deepEqual(takeResourceGrant(),grant);
  assert.equal(takeResourceGrant(),undefined);
});
