// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

test(
  'one shared monitor binds the queue and threshold per run without persisting its credential',
  { timeout: 60000 },
  async (t) => {
    const cwd = await mkdtemp(join(tmpdir(), 'monitor-reuse-'));
    t.after(() => rm(cwd, { force: true, recursive: true }));
    const token = randomUUID();
    const calls = [];
    const server = createServer((req, res) => {
      const url = new URL(req.url, 'http://fixture');
      const query = url.searchParams.get('query');
      const authorized = req.headers.authorization === 'Bearer ' + token;
      calls.push({ authorized, query, path: url.pathname, leaked: req.url.includes(token) });
      res.setHeader('content-type', 'application/json');
      if (!authorized || query === 'lag_ms{queue="restricted"}') {
        res.writeHead(403);
        res.end(JSON.stringify({ error: 'Rejected ' + req.headers.authorization }));
        return;
      }
      const lag = query === 'lag_ms{queue="orders"}' ? '1000' : '1001';
      // Even a server reflecting credentials in its labels must not publish them.
      const series = { metric: { debug: req.headers.authorization }, value: [Math.floor(Date.now() / 1000), lag] };
      res.end(JSON.stringify({ status: 'success', data: { resultType: 'vector', result: [series] } }));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise((resolve) => server.close(resolve)));

    await writeFile(
      join(cwd, 'queue.yaml'),
      `services:
  - module: monitoring
    prometheus:
      - endpoint: http://127.0.0.1:${server.address().port}
        query: 'lag_ms{queue="\${QUEUE_NAME}"}'
        tokenEnv: MONITOR_TOKEN
        label: queue
        metric: lag
        unit: milliseconds
        logging: true
    criteria:
      - source: queue
        metric: lag
        above: '\${LAG_LIMIT}'
`,
    );
    await writeFile(
      join(cwd, 'run.yaml'),
      `includedConfigs: [queue.yaml]
settings:
  env:
    QUEUE_NAME: '$QUEUE'
    LAG_LIMIT: '$LIMIT'
execution:
  - executor: external-results-loader
    dataFile: input.jtl
`,
    );
    await writeFile(
      join(cwd, 'input.jtl'),
      'timeStamp,elapsed,label,responseCode,success\n1000,25,checkout,200,true\n',
    );

    async function run(queue, limit, grant, code) {
      calls.length = 0;
      const out = queue + '-' + limit + '-' + code;
      const args = ['-n', '-o', 'settings.artifactsDir=' + out, ...(grant ? [grant, 'prometheus'] : []), 'run.yaml'];
      const env = { HOME: cwd, USERPROFILE: cwd, QUEUE: queue, LIMIT: limit, MONITOR_TOKEN: token };
      const result = await promisify(execFile)(process.execPath, [cli, ...args], {
        cwd,
        env,
        timeout: 10000,
        signal: t.signal,
      }).catch((error) => error);
      const output = result.stdout + result.stderr;
      assert.ok(!output.includes(token), 'Monitor token appeared in CLI output');
      const directory = join(cwd, out);
      for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const bytes = await readFile(join(entry.parentPath, entry.name));
        assert.ok(!bytes.includes(token), 'Monitor token appeared in an artifact');
      }
      assert.equal(result.code ?? 0, code, output);
      if (!grant) {
        assert.deepEqual(calls, []);
        assert.match(output, /--allow-monitor prometheus/);
        return;
      }
      assert.ok(calls.length > 0);
      for (const call of calls) {
        assert.ok(!call.leaked);
        assert.deepEqual(call, {
          authorized: true,
          query: `lag_ms{queue="${queue}"}`,
          path: '/api/v1/query',
          leaked: false,
        });
      }
      const read = (file) => readFile(join(directory, file), 'utf8');
      const { verdict } = JSON.parse(await read('miniperf-verdict.json'));
      assert.equal(verdict.exit_code, code);
      if (code === 3) assert.equal(verdict.reason, 'criterion_failed');
      const rows = (await read('maxoperf-kpis.ldjson')).trim().split('\n').map(JSON.parse);
      const checkout = rows.filter((row) => row.label === 'checkout' && row.outcome === 'all');
      assert.deepEqual(
        checkout.map((row) => [row.count, row.fail]),
        [[1, 0]],
      );
      const csv = await read('monitor-queue-lag.csv');
      if (queue === 'restricted') {
        assert.equal(csv, 'ts,value,unit\n');
        assert.match(output, /queue\.lag.*unavailable/);
      } else {
        assert.ok(csv.includes(queue === 'orders' ? ',1000,milliseconds\n' : ',1001,milliseconds\n'));
        if (code === 3) assert.match(output, /queue\.lag > 1s.*1001 milliseconds/);
      }
    }

    await run('orders', '1s', null, 1);
    await run('orders', '1s', '--allow-monitor', 0);
    await run('returns', '1s', '--allow-monitor', 3);
    await run('returns', '1001ms', '-allow-monitor', 0);
    await run('restricted', '1s', '--allow-monitor', 3);
  },
);
