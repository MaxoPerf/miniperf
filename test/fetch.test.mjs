// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {readFile, readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {fetch} from '../dist/fetch.js';

test('a redirect is refused before the second request, and other answers pass', async t => {
  const seen = [];
  const server = createServer((req, res) => { seen.push(req.url); res.writeHead(Number(req.url.slice(1)), {location: '/200'}).end('text'); }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const get = path => fetch(`http://127.0.0.1:${server.address().port}/${path}`, {redirect: 'error'});
  for (const status of [301, 302, 303, 307, 308]) await assert.rejects(get(status), {name: 'TypeError', message: 'fetch failed'});
  assert.deepEqual(seen, ['/301', '/302', '/303', '/307', '/308']);
  assert.equal(await (await get(200)).text(), 'text');
  assert.equal((await get(404)).status, 404);
});

test('the fetch of Node never gets the setting that loses the deadline', async t => {
  const asked = [];
  t.mock.method(globalThis, 'fetch', async (_, init) => { asked.push(init?.redirect); return new Response('text'); });
  for (const redirect of ['error', 'follow', undefined]) await fetch('http://127.0.0.1/', {redirect});
  assert.deepEqual(asked, ['manual', 'follow', undefined]);
});

test('every call that refuses redirects uses our fetch, because the one of Node 22 can lose its deadline', async () => {
  // The plugins are copies from another repository and ask only MiniPerf's own process on the same machine.
  for (const file of await readdir('src', {recursive: true})) if (file.endsWith('.ts') && file !== 'fetch.ts' && !/-(runtime|correlation)-plugin\.ts$/.test(file)) {
    const text = await readFile(join('src', file), 'utf8');
    if (/redirect: ?['"]error['"]/.test(text)) assert.match(text, /^import \{fetch\} from '.*\/fetch\.js';$/m, file);
  }
});
