// tier: integration
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runJourney } from '@maxoperf/miniperf';
import { stringify } from 'yaml';
import { checkedRequest } from '../dist/journey/http.js';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'journey-query-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'shop.yaml');
  const hits = [];
  const server = createServer((req, res) => {
    hits.push(req.url);
    res.end(JSON.stringify({ title: 'A+B & café', count: 0 }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = 'http://127.0.0.1:' + server.address().port + '/books';
  async function run(...requests) {
    const steps = requests.map(request => ({ request: { url, ...request } }));
    await writeFile(file, stringify({
      execution: [{ executor: 'http', scenario: 'shop' }],
      scenarios: { shop: { variables: { field: 'tag', active: false, pairs: [['tag', 'a']] }, steps } },
    }));
    return runJourney(file, { signal: t.signal, directory: join(root, 'out') });
  }
  return { hits, url, run };
}

test('builtin HTTP journeys keep both maps, then append ordered repeats without re-encoding values twice', async t => {
  const { run, url, hits } = await fixture(t);
  await run(
    { params: { page: 1 }, query: { active: '${active}' }, extract: { title: '$.title', total: '$.count' } },
    {
      url: url + '?tag=original',
      params: [['tag', '${title}'], ['10', '${total}'], ['tag', ''], ['2', '${active}']],
      query: [['q name', 'first'], ['q name', 'then ${title}'], ['q name', 'first']],
    },
    { params: [['$${field}', '${field}']], query: [['space key', '$${title}']] },
    { params: { filter: 'one' }, query: [['tag', 'new'], ['tag', 'used']] },
    { params: [['sort', 'price'], ['sort', 'date']], query: { limit: '${total}' } },
  );
  assert.deepEqual(hits, [
    '/books?page=1&active=false',
    '/books?tag=original&tag=A%2BB+%26+caf%C3%A9&10=0&tag=&2=false&q+name=first&q+name=then+A%2BB+%26+caf%C3%A9&q+name=first',
    '/books?%24%7Bfield%7D=tag&space+key=%24%7Btitle%7D',
    '/books?filter=one&tag=new&tag=used',
    '/books?sort=price&sort=date&limit=0',
  ]);
});

test('dynamic names cannot turn resolved values into query keys', async t => {
  const { run, hits } = await fixture(t);
  for (const field of ['params', 'query']) {
    for (const input of [
      [['page', 1], ['${field}', 'value']],
      [['prefix-${field}', 'value']],
      ['${pairs.0}'],
      '${pairs}',
    ]) {
      await assert.rejects(run({ method: 'POST', [field]: input }), /literal parameter names/i);
    }
  }
  assert.deepEqual(hits, []);
});

test('rejects malformed entries and overlapping names before sending a mutation', async t => {
  const { run, hits } = await fixture(t);
  const post = spec => run({ method: 'POST', ...spec });
  for (const field of ['params', 'query']) {
    for (const invalid of [
      [], [['tag']], [['tag', 'a', 'b']], [[1, 'a']], [['', 'a']], [['tag', null]],
      [['tag', 'a'], ['tag', { nested: true }]], { tag: ['a', 'b'] },
    ]) {
      await assert.rejects(post({ [field]: invalid }), /params|query/i);
    }
  }
  for (const spec of [
    { params: { tag: 'x' }, query: { tag: 'x' } },
    { params: [['tag', 'x']], query: { tag: 'y' } },
    { params: { tag: 'x' }, query: [['unrelated', true], ['tag', 'z']] },
    { params: [['tag', 'x'], ['tag', 'y']], query: [['tag', 'z']] },
  ]) await assert.rejects(post(spec), /duplicate|overlap/i);
  assert.deepEqual(hits, []);
});

test('all repeated private query values are available for masking before AI evaluation', async t => {
  const { url } = await fixture(t);
  const captures = [];
  await checkedRequest({
    url, params: [['token', 'a+b'], ['token', 'c&d']], query: [['password', 'e=f'], ['password', 'g/h']],
  }, { headers: {}, signal: t.signal, cookies: new Map() }, undefined, undefined, data => captures.push(data));
  assert.equal(captures.length, 1);
  for (const value of ['a+b', 'c&d', 'e=f', 'g/h', 'a%2Bb', 'c%26d', 'e%3Df', 'g%2Fh']) {
    assert.ok(captures[0].secrets.includes(value));
  }
});
