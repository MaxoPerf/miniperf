// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

test('portable Gatling sends only authored Referer values across origins', {
  timeout: 120000, skip: !process.env.MINIPERF_GATLING_PROJECT && 'Requires the offline Gatling Maven bundle',
}, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'gatling-http-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const hits = [];
  async function listen() {
    const server = createServer((req, res) => {
      hits.push([req.method, req.url, req.headers.referer]);
      res.writeHead(200, { 'Content-Type': 'text/html' }).end('<html></html>');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.closeAllConnections(); server.close(); });
    return 'http://127.0.0.1:' + server.address().port;
  }
  const shop = await listen();
  const catalog = await listen();
  const config = {
    execution: [{ executor: 'gatling', scenario: 'shop', loadSource: 'yaml', concurrency: 1, iterations: 1 }],
    scenarios: { shop: {
      headers: { Accept: 'text/html' },
      dataSources: ['items.csv'],
      requests: [
        shop + '/page?item=${csv.title}',
        catalog + '/catalog',
        { url: catalog + '/details', headers: { Referer: shop + '/public' } },
      ],
    } },
  };
  await writeFile(join(cwd, 'items.csv'), 'title\nblue & green\n');
  await writeFile(join(cwd, 'load.yaml'), JSON.stringify(config));
  await promisify(execFile)(process.execPath, [cli, '-n', 'load.yaml'], { cwd, timeout: 100000, signal: t.signal });
  assert.deepEqual(hits, [
    ['GET', '/page?item=blue%20%26%20green', undefined],
    ['GET', '/catalog', undefined],
    ['GET', '/details', shop + '/public'],
  ]);
});
