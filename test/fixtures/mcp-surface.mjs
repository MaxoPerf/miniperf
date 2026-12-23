// The complete MCP surface for every combination of server options, read from one build.
import {createHash} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';

const loopback = port => 'http://127.0.0.1:' + port;
const model = {origin: loopback(9901), model: 'fixture-model'};
const cloud = {origin: 'https://cloud.example.test', account: 'account-1', project: 'project-1', name: 'name-1', 'token-env': 'FIXTURE_TOKEN'};
const axes = [
  [{}, {allowWrites: true}],
  [{}, {allowEvidenceDetails: true}],
  [{}, {allowLocalRun: loopback(9900)}, {allowLocalRun: loopback(9900), httpAi: model}],
  [{}, {allowBrowserDebug: loopback(9902)}, {allowBrowserDebug: loopback(9902), debugAI: model},
    {allowBrowserDebug: loopback(9902), browserScripts: ['/app.js']}, {allowBrowserDebug: loopback(9902), debugAI: model, browserScripts: []}],
  [{}, {allowFreeCheck: loopback(9903)}],
  [{}, {cloud}, {cloud, allowCloudCancel: true}, {cloud, allowCloudRun: 'a'.repeat(64)}, {cloud, allowCloudCancel: true, allowCloudRun: 'a'.repeat(64)}],
];
export const combinations = () => axes.reduce((all, axis) => all.flatMap(base => axis.map(extra => ({...base, ...extra}))), [{}]);

/** Definitions are stored once; each combination keeps a digest of their names and order. */
export async function mcpSurface(createMcpServer) {
  const workspace = await mkdtemp(join(tmpdir(), 'mcp-surface-'));
  process.env.FIXTURE_TOKEN = 'fixture-token-0123456789';
  const definitions = {}, servers = {};
  const keep = (kind, item) => {
    const text = JSON.stringify(item);
    const list = definitions[kind + ' ' + item.name] ??= [];
    if (!list.some(known => JSON.stringify(known) === text)) list.push(item);
    return item.name + '#' + list.findIndex(known => JSON.stringify(known) === text);
  };
  try {
    for (const options of combinations()) {
      const server = await createMcpServer({workspace, plugins: [], allowWrites: false, allowEvidenceDetails: false, ...options});
      const client = new Client({name: 'surface', version: '1.0.0'});
      const [near, far] = InMemoryTransport.createLinkedPair();
      await server.connect(far);
      await client.connect(near);
      const capabilities = await client.readResource({uri: 'miniperf://capabilities'});
      const {replayFormats, ...flags} = JSON.parse(capabilities.contents[0].text);
      const surface = {
        tools: (await client.listTools()).tools.map(item => keep('tool', item)),
        resources: (await client.listResources()).resources.map(item => keep('resource', item)),
        prompts: (await client.listPrompts()).prompts.map(item => keep('prompt', item)),
        capabilities: JSON.stringify(flags),
        replayFormats: keep('formats', {name: 'replayFormats', replayFormats}),
      };
      // One digest per combination keeps the file small; the definitions above stay readable.
      servers[JSON.stringify(options)] = createHash('sha256').update(JSON.stringify(surface)).digest('hex');
      await client.close();
      await server.close();
    }
  } finally { await rm(workspace, {recursive: true, force: true}); }
  return {definitions, servers};
}
