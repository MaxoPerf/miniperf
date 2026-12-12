import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createTools } from '../dist/journey/tools.js';
import { toolCatalog } from '../dist/journey/tool-catalog.js';

test('require an exact MCP version before a direct call, AI consultation or discovery', async () => {
  for (const expected of ['1.0.0', '2.0.0']) {
    const server = new McpServer({ name: 'inventory', version: '2.0.0' });
    let calls = 0;
    let closed = false;
    server.registerTool('lookup', {}, () => {
      calls++;
      return { content: [{ type: 'text', text: 'book' }] };
    });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => crypto.randomUUID(),
    });
    await server.connect(transport);
    const listener = createServer((req, res) => {
      if (req.method === 'DELETE') closed = true;
      void transport.handleRequest(req, res);
    });
    listener.listen(0, '127.0.0.1');
    await once(listener, 'listening');
    const project = {
      scenarios: { stock: { steps: [{ call: 'stock.lookup' }] } },
      tools: { stock: { mcp: 'local', functions: { lookup: { ai: true } } } },
      mcp: {
        servers: {
          local: {
            url: 'http://127.0.0.1:' + listener.address().port + '/mcp',
            expectedVersion: expected,
          },
        },
      },
    };
    const tools = createTools(project, process.cwd(), new AbortController().signal);
    try {
      assert.equal(toolCatalog(JSON.stringify(project)).tools[0].expectedVersion, expected);
      const ai = tools.aiAccess(['stock.lookup'], {});
      if (expected === '2.0.0') {
        assert.equal((await tools.discover('local', 5000)).version, expected);
        assert.equal(await tools.call('stock.lookup', {}, {}), 'book');
        assert.equal(await ai.call('stock.lookup', {}), 'book');
        assert.equal(calls, 2);
      } else {
        await assert.rejects(tools.call('stock.lookup', {}, {}), /version mismatch/);
        await assert.rejects(ai.call('stock.lookup', {}), /version mismatch/);
        await assert.rejects(tools.discover('local', 5000), /version mismatch/);
        assert.equal(calls, 0);
      }
    } finally {
      await tools.close();
      listener.close();
      listener.closeAllConnections();
      await server.close();
    }
    assert.equal(closed, true);
  }
});
