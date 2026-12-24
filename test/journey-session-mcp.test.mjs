// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Client} from './mcp-client.mjs';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {chromium} from 'playwright-core';

const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const chrome=!process.env.MINIPERF_TEST_CHROME&&'Set MINIPERF_TEST_CHROME';

// feature: mcpTools/browser_session
test('MCP browser_session opens, pauses, resumes and closes a session that stops with the server',{skip:chrome,timeout:90000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'miniperf-session-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const connect=async args=>{
    const client=new Client({name:'test',version:'1'});
    await client.connect(new StdioClientTransport({command:process.execPath,args:[cli,'mcp','--workspace',dir,...args],stderr:'ignore'}));
    t.after(()=>client.close());
    return client;
  };
  const plain=await connect([]);
  assert.ok(!(await plain.listTools()).tools.some(tool=>tool.name==='browser_session'),'needs --allow-browser-debug');
  const client=await connect(['--allow-browser-debug','http://127.0.0.1:41417']);
  const call=async args=>{
    const result=await client.callTool({name:'browser_session',arguments:args});
    return {...JSON.parse(result.content[0].text),isError:result.isError};
  };
  const session=await call({action:'open',browser:'chrome'});
  assert.equal(session.state,'running');
  const devtools=await call({action:'open',browser:'chrome',cdp:true});
  await (await chromium.connectOverCDP(devtools.cdpEndpoint)).close();
  assert.equal((await call({action:'close',session:devtools.id})).state,'closed');
  assert.equal((await call({action:'pause',session:session.id})).state,'paused');
  assert.equal((await call({action:'resume',session:session.id})).state,'running');
  assert.match((await call({action:'takeover',session:session.id})).error,/no window/);
  const browser=await chromium.connect(session.endpoint);
  assert.ok(browser.version());
  assert.equal((await call({action:'close',session:session.id})).state,'closed');
  await assert.rejects(chromium.connect(session.endpoint,{timeout:5000}));
  const left=await call({action:'open',browser:'chrome'});
  await client.close();
  await assert.rejects(chromium.connect(left.endpoint,{timeout:5000}));
});
