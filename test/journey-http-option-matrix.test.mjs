// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {request} from '../dist/journey/http.js';

const context = () => ({headers:{}, signal:new AbortController().signal, cookies:new Map()});

async function fixture(t) {
  const seen = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    seen.push({method:req.method, url:req.url, headers:req.headers, body});
    if (req.url.startsWith('/slow')) return setTimeout(() => res.end('late'), 500).unref();
    res.writeHead(200, {'x-correlation-id':'corr-' + seen.length, 'content-type':'application/json'});
    res.end(req.method === 'HEAD' ? undefined : JSON.stringify({token:'tok-' + seen.length}));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return {base:'http://127.0.0.1:' + server.address().port, seen};
}

// One row per documented API request option: the matrix is the contract, so each row asserts the wire effect.
test('every API request option has an observable wire effect', async t => {
  const {base, seen} = await fixture(t);
  const ctx = context();
  for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'])
    await request({url:base + '/m', method}, ctx);
  assert.deepEqual(seen.map(row => row.method), ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);

  seen.length = 0;
  await request({url:base + '/q?fixed=1', params:{a:'x y', b:2}}, ctx);
  await request({url:base + '/j', method:'POST', json:{n:1}}, ctx);
  await request({url:base + '/r', method:'POST', body:'raw-text', headers:{'content-type':'text/plain'}}, ctx);
  await request({url:base + '/f', method:'POST', form:{k:'v w'}}, ctx);
  await request({url:base + '/u', method:'POST', multipart:{note:'n', file:{filename:'a.txt', content:'Zm9v', encoding:'base64'}}}, ctx);
  await request({url:base + '/b', auth:{bearer:'T0K'}}, ctx);
  await request({url:base + '/a', auth:{username:'u', password:'p'}}, ctx);
  const [query, json, raw, form, upload, bearer, basic] = seen;
  assert.equal(query.url, '/q?fixed=1&a=x+y&b=2');
  assert.deepEqual(JSON.parse(json.body), {n:1});
  assert.match(json.headers['content-type'], /json/);
  assert.equal(raw.body, 'raw-text');
  assert.equal(form.body, 'k=v+w');
  assert.match(form.headers['content-type'], /x-www-form-urlencoded/);
  assert.match(upload.headers['content-type'], /^multipart\/form-data; boundary=/);
  assert.match(upload.body, /filename="a\.txt"[\s\S]*foo/);
  assert.equal(bearer.headers.authorization, 'Bearer T0K');
  assert.equal(basic.headers.authorization, 'Basic ' + Buffer.from('u:p').toString('base64'));
});

test('timeout bounds a slow response and correlation extracts a header and body value for reuse', async t => {
  const {base, seen} = await fixture(t);
  const ctx = context();
  await assert.rejects(request({url:base + '/slow', timeout:'50ms'}, ctx), {name:'TimeoutError'});
  seen.length = 0;
  const first = await request({url:base + '/c1', extract:{corr:{header:'x-correlation-id'}, tok:{jsonpath:'$.token'}}}, ctx);
  assert.deepEqual(first.extracted, {corr:'corr-1', tok:'tok-1'});
  await request({url:base + '/c2', headers:{'x-correlation-id':'corr-1'}, auth:{bearer:'tok-1'}}, ctx);
  assert.equal(seen[1].headers['x-correlation-id'], 'corr-1');
  assert.equal(seen[1].headers.authorization, 'Bearer tok-1');
});
