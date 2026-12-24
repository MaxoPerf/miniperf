import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {request} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {parseMcpOptions,serveMcpHttp} from '../dist/mcp.js';

const token='loopback-test-token-0123456789';

// feature: cliFlags/http-port cliFlags/http-token-env
test('the MCP server answers over loopback HTTP only with the token, a local Host and no Origin',async t=>{
  const workspace=await mkdtemp(join(tmpdir(),'mcp-http-'));
  t.after(()=>rm(workspace,{recursive:true,force:true}));
  const options=parseMcpOptions(['--workspace',workspace,'--http-port','0','--http-token-env','MCP_HTTP_TOKEN']);
  await assert.rejects(serveMcpHttp(options,{}),/at least 16 characters/);
  await assert.rejects(serveMcpHttp(options,{MCP_HTTP_TOKEN:'short'}),/at least 16 characters/);
  const served=await serveMcpHttp(options,{MCP_HTTP_TOKEN:token});
  t.after(()=>served.close());
  assert.match(served.url,/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);

  const client=new Client({name:'remote',version:'1'});
  await client.connect(new StreamableHTTPClientTransport(new URL(served.url),{requestInit:{headers:{authorization:'Bearer '+token}}}));
  t.after(()=>client.close());
  assert.ok((await client.listTools()).tools.some(tool=>tool.name==='project_validate'));
  assert.match((await client.readResource({uri:'miniperf://errors'})).contents[0].text,/^# Error codes[\s\S]*Before you retry/);

  const status=headers=>new Promise((resolve,reject)=>request(served.url,{method:'POST',headers},response=>{response.resume();resolve(response.statusCode);}).on('error',reject).end('{}'));
  const authorization='Bearer '+token;
  assert.equal(await status({}),401);
  assert.equal(await status({authorization:'Bearer wrong'}),401);
  assert.equal(await status({authorization,origin:'https://example.com'}),403);
  assert.equal(await status({authorization,host:'rebound.example'}),403);
  assert.equal(await status({authorization,'mcp-session-id':'unknown'}),404);
});

test('the HTTP flags are required together',()=>{
  assert.throws(()=>parseMcpOptions(['--http-port','0']),/Usage/);
  assert.throws(()=>parseMcpOptions(['--http-token-env','X']),/Usage/);
  assert.throws(()=>parseMcpOptions(['--http-port','70000','--http-token-env','X']),/Usage/);
});
