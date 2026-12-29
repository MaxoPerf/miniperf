// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {readFile, readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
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

test('every request goes through our fetch, because the one of Node can lose its deadline or end the process', async () => {
  // The plugins are copies from another repository and ask only MiniPerf's own process on the same machine.
  for (const file of await readdir('src', {recursive: true})) if (file.endsWith('.ts') && file !== 'fetch.ts' && !/-(runtime|correlation)-plugin\.ts$/.test(file)) {
    const text = await readFile(join('src', file), 'utf8');
    if (/redirect: ?['"]error['"]|(await |=>|[=?:(,] ?)fetch\(/.test(text)) assert.match(text, /^import \{fetch\} from '.*\/fetch\.js';$/m, file);
  }
});

const node = (code, env = {}) => promisify(execFile)(process.execPath, ['--input-type=module', '-e', code], {timeout: 60000, env: {...process.env, NODE_OPTIONS: '', ...env}});
const shared = "globalThis[Symbol.for('undici.globalDispatcher.1')]";

test('Our requests leave Node\'s own dispatcher alone but do not use it, and use one that somebody chose', async () => {
  // Importing node:http makes Node install its own dispatcher, as it happens in the command line.
  const ours = (setup = '') => node(`import 'node:http';import {Agent,setGlobalDispatcher} from 'undici';const own=${shared};${setup};const before=${shared};
    const {connections}=await import('./dist/connections.js');console.log(own instanceof Agent,connections() instanceof Agent,connections()===connections(),${shared}===before)`)
    .then(({stdout}) => stdout.trim());
  const [major] = process.versions.undici.split('.');
  // From version 8 on, Node installs another kind of dispatcher, which has neither fault.
  if (major < 8) assert.equal(await ours(), 'false true true true');
  for (const chosen of ['new Agent({connections:4})', "new Agent({connect:{ca:'mine'}})", 'own.compose?.(dispatch=>dispatch)??new Agent({connections:1})'])
    assert.match(await ours(`setGlobalDispatcher(${chosen})`), / false true true$/, chosen);
});

test('a server that closes the connection while the answer is still read does not end the process', async () => {
  // Fails without connections.ts on Node 22.23 and 24.18.
  const {stdout} = await node(`import {createServer} from 'node:net';import 'node:http';import {once} from 'node:events';import {setTimeout as wait} from 'node:timers/promises';
    const {fetch}=await import('./dist/fetch.js'),size=3000000;
    const server=createServer(socket=>{socket.on('error',()=>{});socket.once('data',()=>{socket.write('HTTP/1.1 200 OK\\r\\nConnection: close\\r\\nContent-Length: '+size+'\\r\\n\\r\\n');socket.end(Buffer.alloc(size));});}).listen(0,'127.0.0.1');
    await once(server,'listening');let read=0;
    for await(const chunk of (await fetch('http://127.0.0.1:'+server.address().port)).body){read+=chunk.length;await wait(20);}
    const {cachedPackageFile}=await import('./dist/tools.js'),{createHash}=await import('node:crypto'),{mkdtemp,rm}=await import('node:fs/promises');
    const dir=await mkdtemp((await import('node:os')).tmpdir()+'/closed-'),sha256=createHash('sha256').update(Buffer.alloc(size)).digest('hex');
    for(let i=0;i<20;i++)await cachedPackageFile(dir+'/'+i,{sha256,urls:['http://127.0.0.1:'+server.address().port]});
    await rm(dir,{recursive:true});console.log(read);process.exit(0)`);
  assert.equal(stdout.trim(), '3000000');
});
