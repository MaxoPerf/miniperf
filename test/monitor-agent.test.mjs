// tier: e2e
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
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
      ...inline, modules: {health: {class: 'vendor.modules.monitoring.Monitoring'}},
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

test('live checks and offline CLI and MCP replay distinguish zero from incomplete evidence', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'monitor-evidence-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
  const run = async (code, ...args) => {
    const result = await promisify(execFile)(process.execPath, [cli, ...args], {
      cwd, env: { HOME: cwd, TMPDIR: cwd }, timeout: 15000, signal: t.signal,
    }).catch(error => error);
    assert.equal(result.code ?? 0, code, result.stdout + result.stderr);
    assert.doesNotMatch(result.stdout + result.stderr, /private-response/);
    return result.stdout + result.stderr;
  };
  let calls = 0;
  const server = createServer((req, res) => {
    calls++;
    const query = new URL(req.url, 'http://fixture').searchParams.get('query');
    const ts = Date.now() / 1000 - (query === 'stale' ? 120 : 0);
    const series = { metric: { queue: 'private-response' }, value: [ts, '0'], is_truncated: query === 'partial' };
    res.end(JSON.stringify({ status: 'success', data: { resultType: 'vector', result: query === 'empty' ? [] : [series] } }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const endpoint = 'http://127.0.0.1:' + server.address().port;
  await writeFile(join(cwd, 'input.jtl'), 'timeStamp,elapsed,label,responseCode,success\n1000,25,checkout,200,true\n');
  await inspectServer(cwd, [], async client => {
    for (const query of ['zero', 'partial', 'stale', 'empty']) {
      const gap = Number(query !== 'zero');
      const code = gap ? 3 : 0;
      const config = {
        settings: { artifactsDir: query },
        execution: [{ executor: 'external-results-loader', dataFile: 'input.jtl' }],
        services: [{
          module: 'monitoring', replay: true,
          prometheus: [{ label: 'queue', metric: 'lag', unit: 'seconds', endpoint, query, interval: '1h' }],
          criteria: [{ source: 'queue', metric: 'lag', above: '1s' }],
        }],
      };
      await writeFile(join(cwd, 'run.yaml'), stringify(config));
      const live = await run(code, '-n', 'run.yaml');
      const path = query + '/monitor-replay.json';
      const saved = await readFile(join(cwd, path), 'utf8');
      assert.doesNotMatch(saved, /private-response|127\.0\.0\.1/);
      if (!gap) assert.equal(JSON.parse(saved).events[0].sample.value, 0);
      const replay = JSON.parse(await run(code, 'monitor', 'replay', path));
      assert.equal(replay.checks[0].unavailable, !!gap);
      if (gap) assert.ok(live.includes(replay.checks[0].message));
      const reply = await client.callTool({ name: 'monitor_replay', arguments: { path } });
      assert.deepEqual(JSON.parse(reply.content[0].text), {
        exitCode: code, observations: 2 * (1 - gap), gaps: 2 * gap, checks: 1, failed: gap, warnings: 0, unavailable: gap,
      });
    }
  });
  assert.equal(calls, 8); // each run polls before and after the workload
});
