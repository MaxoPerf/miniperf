// tier: e2e
import {after} from 'node:test';
import assert from 'node:assert/strict';
import {catalog} from '../scripts/agent-tools.mjs';
import {exercised} from './mcp-client.mjs';
import './assistant-mcp.test.mjs';
import './assistant-comparison.test.mjs';
import './assistant-result-filter.test.mjs';
import './cli-inspect-policy.test.mjs';
import './from-words-mcp.test.mjs';
import './journey-freeze-mcp.test.mjs';
import './journey-cloud.test.mjs';
import './journey-session-mcp.test.mjs';
import './journey-session-remote.test.mjs';
import './mcp-free-allowance.test.mjs';
import './mcp-local-operator.test.mjs';
import './mcp-http-ai-debug.test.mjs';
import './mcp-import-preview.test.mjs';
import './mcp-project-compile.test.mjs';

after(async()=>{
  const {names}=await catalog();
  assert.deepEqual(names.filter(name=>!exercised.has(name)),[],
    'Each discovered tool needs a successful call through a real MCP client');
});
