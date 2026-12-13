import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const warehouse = new McpServer({ name: 'warehouse', version: '1.0.0' });
warehouse.registerTool(
  'lookup',
  { inputSchema: { sku: z.string() }, outputSchema: { quantity: z.number() } },
  ({ sku }) => {
    const quantity = sku === 'book' ? 3 : 0;
    return { structuredContent: { quantity }, content: [{ type: 'text', text: String(quantity) }] };
  },
);
warehouse.registerResource('stock-policy', 'warehouse://books/policy', {}, async uri => ({
  contents: [{uri: uri.href, mimeType: 'text/plain', text: 'Reserve only books in stock.'}],
}));
await warehouse.connect(new StdioServerTransport());
