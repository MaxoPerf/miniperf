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
await warehouse.connect(new StdioServerTransport());
