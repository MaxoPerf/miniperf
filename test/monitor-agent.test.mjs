import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { inspectServer } from '../scripts/agent-tools.mjs';
import { signalKinds } from '../dist/services/monitor-signals.js';

test('default MCP discovers monitor sources and checks an included workload without collecting samples', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'monitor-agent-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let calls = 0;
  const server = createServer((_, response) => {
    calls++;
    response.writeHead(500).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));

  await inspectServer(root, [], async (client) => {
    const { contents } = await client.readResource({ uri: 'miniperf://skill' });
    const skill = contents[0].text;
    assert.match(parse(skill.split('---')[1]).description, /monitor/i);
    const section = skill.split('## Check workload signals')[1].split('\n## ')[0];
    for (const kind of signalKinds) assert.ok(section.includes('`' + kind + '`'), kind);
    for (const term of ['project_validate', 'project_preview', 'monitor_replay', 'plan.services', '--allow-monitor', 'miniperf-verdict.json'])
      assert.ok(section.includes(term), term);
    const tools = (await client.listTools()).tools.map((tool) => tool.name);
    assert.ok(tools.includes('project_validate'));
    assert.ok(tools.includes('monitor_replay'));
    assert.ok(!tools.includes('run_start'));

    const criterion = parse(section.match(/`(\{source: queue, metric: lag, above: 1s\})`/)[1]);
    const endpoint = 'http://127.0.0.1:' + server.address().port;
    const service = {
      module: 'monitoring',
      prometheus: ['queue', 'otherQueue'].map((label) => ({
        label, metric: 'lag', unit: 'seconds', endpoint, query: 'queue_lag', logging: true,
      })),
      privateCollector: [{ label: 'internal', metric: 'lag' }],
      command: [{
        label: 'localQueue', metric: 'lag', unit: 'seconds',
        command: [process.execPath, '-e', "require('node:fs').writeFileSync(process.argv[1],'started')", join(root, 'started')],
      }],
      criteria: [criterion],
    };
    await writeFile(join(root, 'lag.yaml'), stringify({ services: [service] }));
    const workload = { includedConfigs: ['lag.yaml'], execution: [{ executor: 'external-results-loader', dataFile: 'input.jtl' }] };
    await writeFile(join(root, 'run.yaml'), stringify(workload));
    const inspect = async (proposal) => {
      const path = 'run.yaml';
      const reply = await client.callTool(proposal
        ? { name: 'project_preview', arguments: { path, content: stringify(proposal) } }
        : { name: 'project_validate', arguments: { path } });
      assert.ok(!reply.isError);
      const text = reply.content[0].text;
      assert.doesNotMatch(text, /queue_lag|localQueue|privateCollector|writeFileSync|127\.0\.0\.1/);
      return JSON.parse(text);
    };
    const inline = { execution: workload.execution, services: [service] };
    const alias = {
      ...inline, modules: {health: {class: 'bzt.modules.monitoring.Monitoring'}},
      services: [{...service, module: 'health'}],
    };
    for (const result of [await inspect(), await inspect(inline), await inspect(alias)]) {
      assert.equal(result.valid, true);
      assert.deepEqual(result.plan.services, [{
        module: 'monitoring',
        sources: [{ kind: 'prometheus', count: 2 }, { kind: 'command', count: 1 }],
        criteriaCount: 1,
      }]);
    }
  });
  assert.equal(calls, 0);
  assert.deepEqual((await readdir(root)).sort(), ['lag.yaml', 'run.yaml']);
});
