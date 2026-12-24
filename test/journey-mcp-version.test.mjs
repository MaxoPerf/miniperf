// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createTools } from '../dist/journey/tools.js';
import { toolCatalog } from '../dist/journey/tool-catalog.js';

// feature: projectKeys/version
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
      const grants = ['compile', 'runtime'].map(phase => tools.aiAccess(['stock.lookup'], { phase }));
      if (expected === '2.0.0') {
        assert.equal((await tools.discover('local', 5000)).version, expected);
        assert.equal(await tools.call('stock.lookup', {}, {}), 'book');
        for (const ai of grants) assert.equal(await ai.call('stock.lookup', {}), 'book');
        assert.equal(calls, 3);
      } else {
        await assert.rejects(tools.call('stock.lookup', {}, {}), /version mismatch/);
        for (const ai of grants) await assert.rejects(ai.call('stock.lookup', {}), /version mismatch/);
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

// Bug: a rejected handshake closed the SDK transport before DELETE could be sent.
// Fix: terminate a session already assigned by the peer even if initialization failed.
for (const status of [204, 503]) {
  test('failed MCP handshake attempts one session DELETE and handles HTTP ' + status, async t => {
    const requests = [];
    const listener = createServer(async (req, res) => {
      requests.push([req.method, req.headers['mcp-session-id'], req.headers.authorization]);
      if (req.method === 'DELETE') return res.writeHead(status).end();
      let body = '';
      for await (const chunk of req) body += chunk;
      res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'assigned' });
      res.end(JSON.stringify({
        jsonrpc: '2.0',
        id: JSON.parse(body).id,
        result: {
          protocolVersion: 'unsupported',
          serverInfo: { name: 'broken', version: '1' },
          capabilities: {},
        },
      }));
    });
    listener.listen(0, '127.0.0.1');
    await once(listener, 'listening');
    t.after(() => { listener.close(); listener.closeAllConnections(); });
    const api = {
      url: 'http://127.0.0.1:' + listener.address().port,
      headers: { Authorization: 'Bearer fixture' },
    };
    const tools = createTools({ mcp: { servers: { api } } }, process.cwd(), t.signal);
    try {
      await assert.rejects(tools.discover('api', 3000), /discovery failed/);
    } finally {
      const cleanup = Promise.all([tools.close(), tools.close()]);
      if (status === 503) await assert.rejects(cleanup, /^Error: MCP session cleanup was incomplete$/);
      else await cleanup;
    }
    assert.deepEqual(requests, [
      ['POST', undefined, 'Bearer fixture'],
      ['DELETE', 'assigned', 'Bearer fixture'],
    ]);
  });
}
