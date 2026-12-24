// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { jmeterRequestTree } from '../dist/executors/jmeter-dsl.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const yaml = fileURLToPath(new URL('fixtures/jmeter-markup-extractors.yml', import.meta.url));
const peer = JSON.parse(await readFile(new URL('fixtures/jmeter-markup-peer.json', import.meta.url), 'utf8'));

test('markup post-processors preserve empty selectors, dynamic match numbers and variable scope', () => {
  const tree = jmeterRequestTree({requests: [{url: 'http://localhost/',
    'extract-css-jquery': {text: '', attr: {expression: '[lang="en"]', 'match-no': '${which}', scope: 'variable'}},
    'extract-xpath': {empty: {default: ''}, all: {xpath: '/a/b', scope: 'all', 'from-variable': 'unused'}}}]});
  assert.match(tree, /name="HtmlExtractor.expr"><\/stringProp>/);
  assert.match(tree, /name="HtmlExtractor.match_number">\$\{which\}</);
  assert.match(tree, /name="Scope.variable">None</);
  assert.match(tree, /name="XPathExtractor.xpathQuery">None</);
  assert.match(tree, /name="XPathExtractor.default"><\/stringProp>/);
  assert.match(tree, /name="XPathExtractor.matchNumber">-1</);
  assert.match(tree, /name="XPathExtractor.whitespace">true</);
  assert.match(tree, /name="Sample.scope">all</);
  assert.doesNotMatch(tree, /unused/);
});

test('native JMeter posts values from HTML, XML, variables and malformed selectors', {
  skip: !process.env.MINIPERF_JMETER_PATH, timeout: 60000,
}, async t => {
  const work = await mkdtemp(join(tmpdir(), 'jmeter-markup-'));
  t.after(() => rm(work, {recursive: true, force: true}));
  const requests = [];
  let body = '';
  const server = createServer(async (req, res) => {
    requests.push([req.method, req.url]);
    if (req.method === 'POST' && req.url === '/observe') {
      for await (const chunk of req) body += chunk;
      res.end('ok');
    } else if (Object.hasOwn(peer.documents, req.url)) {
      const [type, response] = peer.documents[req.url];
      res.writeHead(200, {'Content-Type': type}).end(response);
    } else res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {server.closeAllConnections(); server.close(resolve);}));
  await promisify(execFile)(process.execPath, [cli, '-n', yaml, '-o',
    'scenarios.markup.default-address=http://127.0.0.1:' + server.address().port,
    '-o', 'settings.artifacts-dir=' + join(work, 'out')], {cwd: work, env: {...process.env, HOME: work}});
  assert.deepEqual(requests, [['GET','/html'], ['GET','/xml'], ['GET','/valid'], ['GET','/xml'], ['GET','/html'], ['POST','/observe']]);
  assert.deepEqual(Object.fromEntries(body.split('\n').map(line => line.split('='))), peer.expected);
});
