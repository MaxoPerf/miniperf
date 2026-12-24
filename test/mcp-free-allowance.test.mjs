// tier: e2e
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {freeRuntimeAllowance} from '../dist/journey/free-runtime.js';
import test from 'node:test';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {createMcpServer,parseMcpOptions} from '../dist/mcp.js';
import {validate} from '../dist/schemas/index.js';
import {Client} from './mcp-client.mjs';

const name='free_runtime_allowance';
const schemaVersion='1.0.0';
const available={code:'available',remaining:30,freeRemaining:8,resetAt:new Date(Date.now()+86400000).toISOString()};

async function fixture(t,respond){
  const root=await mkdtemp(join(tmpdir(),'free-check-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(join(root,'miniperf.yaml'),'private-project-marker');
  const requests=[];
  const server=createServer(async (req,res)=>{
    let body='';
    for await(const part of req)body+=part;
    requests.push({method:req.method,url:req.url,headers:req.headers,body});
    respond(res,requests.length);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  async function connect(...flags){
    const client=new Client({name:'allowance-test',version:'1'});
    const transport=new StdioClientTransport({command:process.execPath,
      args:[resolve('dist/cli.js'),'mcp',...flags],cwd:root,stderr:'pipe',
      env:{PATH:process.env.PATH,CLOUD_TOKEN:'private-cloud-token'}});
    t.after(()=>client.close());
    await client.connect(transport);
    const tool=(await client.listTools()).tools.find(tool=>tool.name===name);
    const {contents}=await client.readResource({uri:'miniperf://capabilities'});
    assert.equal(JSON.parse(contents[0].text).freeRuntimeAllowance,tool?true:undefined);
    const call=(args={},signal)=>client.callTool({name,arguments:{schemaVersion,...args}},undefined,{signal});
    return {tool,call};
  }
  return {root,origin,requests,connect};
}

// feature: cliFlags/account cliFlags/origin cliFlags/token-env
// feature: cliFlags/allow-free-check
test('free check has its own startup grant and requires one fixed HTTPS or loopback origin',async t=>{
  const {root,origin,connect,requests}=await fixture(t,res=>res.end());
  for(const flag of ['--allow-free-check','-allow-free-check']){
    assert.equal(parseMcpOptions([flag,origin]).allowFreeCheck,origin);
    assert.throws(()=>parseMcpOptions([flag]));
    assert.throws(()=>parseMcpOptions([flag,'--allow-writes']));
    assert.throws(()=>parseMcpOptions([flag,origin,'--allow-free-check',origin]));
  }
  for(const allowFreeCheck of ['',false,'http://example.org','https://user:pass@example.org',origin+'/extra',origin+'?key']){
    await assert.rejects(createMcpServer({workspace:root,allowFreeCheck}));
  }
  assert.equal((await connect()).tool,undefined);
  assert.equal((await connect('--workspace',root,'--allow-cloud','--origin',origin,'--account','test',
    '--project','test','--name','test','--token-env','CLOUD_TOKEN','--allow-writes')).tool,undefined);
  assert.equal(requests.length,0);
});

// feature: mcpTools/free_runtime_allowance
test('allowance discovery is offline and each explicit call sends only an anonymous GET',async t=>{
  // A session cap can exhaust capacity while decisions remain.
  const replies=[available,{...available,code:'exhausted'},{...available,code:'exhausted',freeRemaining:0}];
  const {origin,connect,requests}=await fixture(t,(res,n)=>res.end(JSON.stringify(replies[n-1])));
  const {tool,call}=await connect('--allow-free-check',origin);
  assert.equal(tool.annotations.readOnlyHint,true);
  assert.equal(tool.annotations.openWorldHint,true);
  for(const input of [{origin},{path:'miniperf.yaml'},{token:'private-cloud-token'},{schemaVersion:'1.1.0'}]){
    assert.equal((await call(input)).isError,true);
  }
  assert.equal(requests.length,0);
  for(const reply of replies){
    const result=await call();
    assert.ok(!result.isError);
    assert.deepEqual(result.structuredContent,{schemaVersion,startsTest:false,...reply});
    assert.deepEqual(JSON.parse(result.content[0].text),result.structuredContent);
    assert.deepEqual(validate('mcp-free-runtime-allowance-output',schemaVersion,result.structuredContent),[]);
    assert.ok(validate('mcp-free-runtime-allowance-output',schemaVersion,{...result.structuredContent,resetAt:'tomorrow'}).length);
  }
  assert.equal(requests.length,replies.length);
  for(const {method,url,headers,body} of requests){
    assert.equal(method,'GET');
    assert.equal(url,'/v1/miniperf/runtime/allowance');
    assert.equal(body,'');
    assert.doesNotMatch(JSON.stringify(headers),/cookie|authorization|x-account-id|private-cloud-token|private-project-marker/i);
  }
});

test('free check never redirects, retries or returns provider details',async t=>{
  const {origin,connect,requests}=await fixture(t,(res,n)=>{
    if(n===1)return res.writeHead(307,{location:'/other'}).end();
    res.end(JSON.stringify({...available,detail:'private-response'.repeat(n===2?1000:1)}));
  });
  const {call}=await connect('-allow-free-check',origin);
  for(let n=1;n<=3;n++){
    const result=await call();
    // A reply with an added field is accepted, but the field is never surfaced.
    if(n===3){
      assert.notEqual(result.isError,true);
      assert.equal(result.structuredContent.detail,undefined);
    }else{
      assert.equal(result.isError,true);
      assert.equal(result.structuredContent,undefined);
    }
    assert.doesNotMatch(JSON.stringify(result),/private-response/);
    assert.equal(requests.length,n);
  }
});

test('cancelling an MCP allowance check aborts the active GET',{timeout:15000},async t=>{
  const started=Promise.withResolvers();
  const {origin,connect,requests}=await fixture(t,res=>{
    started.resolve(res);
  });
  const {call}=await connect('--allow-free-check',origin);
  const controller=new AbortController();
  const cancelled=assert.rejects(call({},controller.signal));
  const response=await started.promise;
  // A second call cannot queue another GET. Cancellation should release the
  // socket well before the shared client's ten-second timeout.
  const closed=once(response,'close',{signal:AbortSignal.timeout(5000)});
  assert.equal((await call()).isError,true);
  controller.abort();
  await Promise.all([cancelled,closed]);
  assert.equal(requests.length,1);
});

// feature: mcpTools/free_runtime_allowance
test('CLI plan, MCP tool and SDK function report the same allowance for the same reply',async t=>{
  const replies=[available,{...available,code:'exhausted'},{...available,freeRemaining:0}];
  const {root,origin,connect}=await fixture(t,(res,n)=>res.end(JSON.stringify(replies[Math.floor((n-1)/3)])));
  await writeFile(join(root,'journey.yaml'),'execution:\n  - scenario: s\nscenarios:\n  s:\n    steps:\n      - mode: runtime\n        ai: {instruction: Check it, action: assert}\n');
  const {call}=await connect('--allow-free-check',origin);
  const pick=({code,remaining,freeRemaining,resetAt})=>({code,remaining,freeRemaining,resetAt});
  for(const reply of replies){
    const cli=JSON.parse((await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'plan','journey.yaml',
      '--check-free','--runtime-endpoint',origin,'--json'],{cwd:root,env:{PATH:process.env.PATH,HOME:root}})).stdout).freeRuntime;
    const mcp=(await call()).structuredContent;
    const sdk=await freeRuntimeAllowance({origin});
    assert.deepEqual(pick(cli),pick(mcp));
    assert.deepEqual(pick(sdk),pick(mcp));
    // Every door equals the fixture server's reply (an empty daily allowance reads as exhausted).
    assert.deepEqual(pick(mcp),{...pick(reply),code:reply.freeRemaining===0?'exhausted':reply.code});
  }
});
