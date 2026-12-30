// Exercise an installed agent against a deterministic local transport.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, writeFile, rm, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve, join } from 'node:path';
import { promisify } from 'node:util';
import { PNG } from 'pngjs';

const exec = promisify(execFile);
const cli = resolve(process.argv[2] ?? 'dist/cli.js');
const provider = process.argv[3] ?? 'codex';
assert(['codex', 'claude'].includes(provider));
const claude = provider === 'claude';
const model = claude ? 'claude-sonnet-4-6' : 'gpt-5.4';
const root = await mkdtemp(resolve('.agent-provider-'));
const tools = new Set();
let turns = 0;
let drop = false;
const server = createServer(async (req, res) => {
  try {
    if (claude && req.url.split('?')[0] !== '/v1/messages') return res.writeHead(404).end();
    if (claude) assert(req.headers['x-api-key'] === 'fixture-key', 'Expected synthetic key');
    else assert.equal(req.url, '/v1/responses');
    const parts = [];
    for await (const chunk of req) parts.push(chunk);
    if (drop) return req.socket.destroy();
    const body = JSON.parse(Buffer.concat(parts));
    assert.equal(body.model, model);
    for (const entry of body.tools ?? []) {
      // Codex 0.177 groups the existing plan-mode question under message_user.
      // Inspect every child so an extra operation cannot hide in this namespace.
      if (!claude && entry.type === 'namespace' && entry.name === 'message_user') {
        assert.deepEqual(entry.tools.map(({ type, name }) => [type, name]), [
          ['function', 'request_user_input'],
        ]);
        tools.add('request_user_input');
      } else tools.add(entry.name ?? entry.type);
    }
    const content = (body.input ?? body.messages).filter((x) => x.role === 'user').at(-1).content;
    const prompt = content.find(
      (c) => ['text', 'input_text'].includes(c.type) && c.text.includes('"instruction"'),
    ).text;
    const data = JSON.parse(prompt.trim().split('\n').at(-1));
    let answer;
    if (data.evidence && data.tools && !data.toolResults.length) {
      assert.deepEqual(data.tools, ['probe.expected']);
      answer = { tool: { name: 'probe.expected', args: {} } };
    } else if (data.evidence) {
      const image = content.find((c) => ['image', 'input_image'].includes(c.type));
      const pixel = PNG.sync.read(
        Buffer.from(claude ? image.source.data : image.image_url.split(',')[1], 'base64'),
      ).data;
      answer = {
        schemaVersion: 2,
        kind: 'assertion',
        observationId: data.evidence.observationId,
        outcome: (pixel[0] > pixel[2] ? 'red' : 'blue') === (data.toolResults?.[0].result.color ?? 'red') ? 'pass' : 'fail',
      };
      if (data.tools) answer = { decision: answer };
    } else if (data.tools && !data.toolResults.length) {
      answer = { tool: { name: 'probe.button', args: {} } };
    } else {
      const css = data.tools
        ? data.toolResults[0].result.css
        : data.instruction.match(/#probe-[a-f0-9]+/)[0];
      answer = { steps: [{ click: { css } }] };
    }
    const message = {
      type: 'message',
      role: 'assistant',
      id: 'msg_' + ++turns,
      status: 'completed',
      content: [{ type: 'output_text', text: JSON.stringify(answer), annotations: [] }],
    };
    const response = {
      id: 'resp_' + turns,
      object: 'response',
      model: body.model,
      created_at: Math.floor(Date.now() / 1000),
    };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = (type, fields) =>
      res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...fields }) + '\n\n');
    if (claude) {
      send('message_start', {
        message: {
          type: 'message',
          role: 'assistant',
          id: message.id,
          model,
          content: [],
          stop_reason: null,
          usage: { input_tokens: 1, output_tokens: 0 },
        },
      });
      send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
      send('content_block_delta', {
        index: 0,
        delta: { type: 'text_delta', text: JSON.stringify(answer) },
      });
      send('content_block_stop', { index: 0 });
      send('message_delta', {
        delta: { stop_reason: 'end_turn', stop_sequence: null },
        usage: { output_tokens: 1 },
      });
      send('message_stop', {});
      return res.end();
    }
    send('response.created', { response: { ...response, status: 'in_progress', output: [] } });
    send('response.output_item.done', { output_index: 0, item: message });
    send('response.completed', {
      response: { ...response, status: 'completed', output: [message] },
    });
    res.end();
  } catch (e) {
    console.error(e.message);
    res.writeHead(400).end();
  }
});
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const binary = (await exec('which', [provider])).stdout.trim();
  assert.match(binary, /^\/[a-zA-Z0-9._/-]+$/);
  const url = 'http://127.0.0.1:' + server.address().port + '/v1';
  const env = {
    FIXTURE_KEY: 'fixture-key',
    PATH: root + ':' + process.env.PATH,
    HOME: root,
    TMPDIR: root,
    MINIPERF_TELEMETRY: '0',
  };
  await writeFile(
    join(root, provider),
    claude
      ? `#!/bin/sh
export ANTHROPIC_BASE_URL="http://127.0.0.1:${server.address().port}" CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
exec "${binary}" "$@"
`
      : `#!/bin/sh
exec "${binary}" -c 'model_provider="fixture"' -c 'model_providers.fixture={name="fixture",base_url="${url}",wire_api="responses",request_max_retries=0,stream_max_retries=0}' "$@"
`,
    { mode: 0o700 },
  );
  const probe = (check) =>
    exec(
      process.execPath,
      [
        cli,
        'ai',
        'probe',
        '--provider',
        provider,
        ...(claude ? ['--api-key-env', 'FIXTURE_KEY'] : []),
        '--model',
        model,
        '--check',
        check,
        '--send',
        '--json',
      ],
      { env, cwd: root, timeout: 30000 },
    );
  for (const check of ['compile', 'tools', 'vision', 'runtime-tools', 'parallel']) {
    const { stdout } = await probe(check);
    assert.equal(JSON.parse(stdout).status, 'passed');
    console.log(check, 'passed');
  }
  assert.equal(turns, 11);
  if (claude) {
    // Unbounded client retries outlast the call deadline and report a lost connection as `timeout`.
    drop = true;
    const failed = await probe('compile').catch((e) => e);
    assert.equal(JSON.parse(failed.stdout || '{}').status, 'unavailable');
    console.log('disconnect reported as unavailable');
  } else {
    // Refuse the connection before dispatch. Codex previously kept reconnecting even
    // with both fixture retry limits at zero, hiding the cause until the deadline.
    await new Promise((resolve) => server.close(resolve));
    for (const check of ['compile', 'vision']) {
      const failed = await probe(check).catch((e) => e);
      assert.equal(failed.code, 1, check + ' must exit before the watchdog');
      assert.equal(JSON.parse(failed.stdout).status, 'unavailable');
      console.log(check, 'offline reported as unavailable');
    }
  }
  assert.deepEqual(await readdir(join(root, '.cache/miniperf/agents')), []);
  assert.deepEqual(
    [...tools].filter((name) => name !== 'request_user_input'),
    [],
  );
} finally {
  if (server.listening) server.close();
  server.closeAllConnections();
  await rm(root, { recursive: true, force: true });
}
