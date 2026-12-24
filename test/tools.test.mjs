// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { cachedPackageFile, installTool, PrerequisiteError } from '../dist/tools.js';

const exec = promisify(execFile);
const binary = await readFile(process.execPath);
const sha256 = createHash('sha256').update(binary).digest('hex');
const version = process.version;

async function fixture(t, handler) {
  const cacheDir = await mkdtemp(join(tmpdir(), 'tool-cache-'));
  const server = createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await rm(cacheDir, { recursive: true, force: true }); });
  return { cacheDir, url: `http://127.0.0.1:${server.address().port}/binary` };
}
function options(f) {
  return { name: 'node-fixture', version, sha256, urls: [f.url], cacheDir: f.cacheDir, versionArgs: ['--version'], expectedVersion: version };
}

test('cold, concurrent and disconnected warm install execute the native workload; corrupt cache is repaired', async t => {
  let requests = 0;
  const f = await fixture(t, (_req, res) => { requests++; res.end(binary); });
  const opts = options(f);
  const results = await Promise.all(Array.from({ length: 5 }, () => installTool(opts)));
  assert.equal(new Set(results.map(r => r.path)).size, 1);
  assert.equal(requests, 1);
  assert.equal(results[0].version, version);
  assert.equal((await exec(results[0].path, ['-e', 'process.stdout.write(String(6 * 7))'])).stdout, '42');
  const warm = await installTool({ ...opts, offline: true });
  assert.equal(warm.path, results[0].path);
  await writeFile(warm.path, 'corrupted');
  await assert.rejects(installTool({ ...opts, offline: true }), e => e instanceof PrerequisiteError && /offline|corrupt/i.test(e.message));
  const repaired = await installTool(opts);
  assert.equal((await exec(repaired.path, ['--version'])).stdout.trim(), version);
  assert.equal(requests, 2);
});

test('mirror fallback and retries reject bad bytes and version mismatch as prerequisite failures', async t => {
  let attempts = 0;
  const f = await fixture(t, (req, res) => { attempts++; if (req.url === '/bad') res.end('bad'); else res.end(binary); });
  const opts = { ...options(f), urls: [f.url.replace('/binary', '/bad'), f.url] };
  const result = await installTool(opts);
  assert.equal(result.version, version);
  assert.equal(attempts, 2);
  await assert.rejects(installTool({ ...opts, expectedVersion: 'wrong', offline: true }), e => e instanceof PrerequisiteError && /version/i.test(e.message));
});

test('interruption cleans staging and lock; subsequent install succeeds', async t => {
  let slow = true;
  const f = await fixture(t, (_req, res) => { if (slow) { res.writeHead(200); res.write(binary.subarray(0, 100)); } else res.end(binary); });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 100);
  await assert.rejects(installTool({ ...options(f), signal: controller.signal }), e => e instanceof PrerequisiteError && /abort/i.test(e.message));
  clearTimeout(timer);
  slow = false;
  const result = await installTool(options(f));
  assert.equal((await exec(result.path, ['--version'])).stdout.trim(), version);
  const entries = await readdir(join(f.cacheDir, 'node-fixture', `${process.platform}-${process.arch}`, version, sha256));
  assert.deepEqual(entries, ['binary']);
});

test('an HTTP proxy carries downloads and transient failures are retried', async t => {
  const { connect } = await import('node:net');
  let requests = 0;
  const f = await fixture(t, (_req, res) => { if (++requests === 1) { res.writeHead(503); res.end(); } else res.end(binary); });
  let tunnels = 0;
  const proxy = createServer();
  proxy.on('connect', (req, client, head) => {
    tunnels++;
    const [host, port] = req.url.split(':');
    const upstream = connect(Number(port), host, () => { client.write('HTTP/1.1 200 Connection Established\r\n\r\n'); if (head.length) upstream.write(head); upstream.pipe(client); client.pipe(upstream); });
    client.on('error', () => upstream.destroy());
    upstream.on('error', () => client.destroy());
  });
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => proxy.close(resolve)));
  const result = await installTool({ ...options(f), proxy: `http://127.0.0.1:${proxy.address().port}`, retries: 1 });
  assert.equal((await exec(result.path, ['--version'])).stdout.trim(), version);
  assert.equal(requests, 2);
  assert.ok(tunnels >= 1);
});

test('the native offline switch blocks fresh tools and package files before any network request',async t=>{
  let requests=0;
  const f=await fixture(t,(_req,res)=>{requests++;res.end(binary);});
  const original=process.env.MINIPERF_DISABLE_DOWNLOADS;
  t.after(()=>{if(original===undefined)delete process.env.MINIPERF_DISABLE_DOWNLOADS;else process.env.MINIPERF_DISABLE_DOWNLOADS=original;});
  for(const value of ['1','0']){
    process.env.MINIPERF_DISABLE_DOWNLOADS=value;
    await assert.rejects(installTool({...options(f),offline:false}),/offline/i);
    await assert.rejects(cachedPackageFile(join(f.cacheDir,'library.jar'),options(f)),/offline/i);
  }
  assert.equal(requests,0);
});

for (const format of ['tar.gz', 'zip']) {
  test(`${format} native distribution preserves sibling resources, validates warm cache and repairs corruption`, async t => {
    const { mkdir, copyFile, chmod } = await import('node:fs/promises');
    const dir = await mkdtemp(join(tmpdir(), 'tool-dist-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    await mkdir(join(dir, 'payload', 'bin'), { recursive: true });
    await mkdir(join(dir, 'payload', 'share'), { recursive: true });
    await copyFile('/bin/sh', join(dir, 'payload', 'bin', 'tool'));
    await chmod(join(dir, 'payload', 'bin', 'tool'), 0o755);
    await writeFile(join(dir, 'payload', 'share', 'data.txt'), 'native resource');
    const archive = join(dir, `dist.${format}`);
    if (format === 'tar.gz') await exec('tar', ['-czf', archive, '-C', join(dir, 'payload'), 'bin', 'share']);
    else await exec('zip', ['-qr', archive, 'bin', 'share'], { cwd: join(dir, 'payload') });
    const bytes = await readFile(archive);
    const archiveHash = createHash('sha256').update(bytes).digest('hex');
    const toolHash = createHash('sha256').update(await readFile('/bin/sh')).digest('hex');
    let requests = 0;
    const f = await fixture(t, (_req, res) => { requests++; res.end(bytes); });
    const opts = { ...options(f), sha256: archiveHash, version: 'fixture-1', versionArgs: ['-c', 'printf fixture-1'], expectedVersion: 'fixture-1', archive: { format, executable: 'bin/tool', executableSha256: toolHash } };
    const installs = await Promise.all([installTool(opts), installTool(opts), installTool(opts)]);
    assert.equal(new Set(installs.map(i => i.path)).size, 1);
    assert.equal(requests, 1);
    const result = await exec(installs[0].path, ['-c', 'cat "$(dirname "$0")/../share/data.txt"', installs[0].path]);
    assert.equal(result.stdout, 'native resource');
    await installTool({ ...opts, offline: true });
    await writeFile(join(installs[0].path, '../../share/data.txt'), 'broken');
    await assert.rejects(installTool({ ...opts, offline: true }), e => e instanceof PrerequisiteError && /corrupt/i.test(e.message));
    const repaired = await installTool(opts);
    assert.equal((await exec(repaired.path, ['-c', 'cat "$(dirname "$0")/../share/data.txt"', repaired.path])).stdout, 'native resource');
    assert.equal(requests, 2);
  });
}

test('archive symlinks are rejected rather than escaping the cache', async t => {
  const { mkdir, symlink } = await import('node:fs/promises');
  const dir = await mkdtemp(join(tmpdir(), 'tool-unsafe-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'payload'));
  await symlink('/etc/passwd', join(dir, 'payload', 'tool'));
  const archive = join(dir, 'unsafe.tar.gz');
  await exec('tar', ['-czf', archive, '-C', join(dir, 'payload'), 'tool']);
  const bytes = await readFile(archive);
  const f = await fixture(t, (_req, res) => res.end(bytes));
  await assert.rejects(installTool({ ...options(f), sha256: createHash('sha256').update(bytes).digest('hex'), archive: { format: 'tar.gz', executable: 'tool' } }), e => e instanceof PrerequisiteError && /link|unsafe/i.test(e.message));
});

test('aborting archive extraction removes incomplete data and a later install recovers', async t => {
  const { mkdir, copyFile, stat } = await import('node:fs/promises');
  const dir = await mkdtemp(join(tmpdir(), 'tool-extract-abort-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const payload = join(dir, 'payload');
  await mkdir(payload);
  await copyFile('/bin/sh', join(payload, 'tool'));
  await Promise.all(Array.from({ length: 1500 }, (_, i) => writeFile(join(payload, `file-${i}`), 'resource')));
  const archive = join(dir, 'archive.tar.gz');
  await exec('tar', ['-czf', archive, '-C', payload, '.']);
  const bytes = await readFile(archive);
  const sha = createHash('sha256').update(bytes).digest('hex');
  const f = await fixture(t, (_req, res) => res.end(bytes));
  const opts = { ...options(f), sha256: sha, version: 'fixture-1', versionArgs: ['-c', 'printf fixture-1'], expectedVersion: 'fixture-1', archive: { format: 'tar.gz', executable: 'tool' } };
  const controller = new AbortController();
  const parent = join(f.cacheDir, 'node-fixture', `${process.platform}-${process.arch}`, 'fixture-1');
  const installation = installTool({ ...opts, signal: controller.signal });
  let extracting = false;
  let settled = false;
  installation.then(() => { settled = true; }, () => { settled = true; });
  const deadline = Date.now() + 15_000;
  while (!extracting && !settled && Date.now() < deadline) {
    const entries = await readdir(parent).catch(() => []);
    for (const entry of entries.filter(e => e.startsWith('.install-'))) {
      extracting = await stat(join(parent, entry, 'files')).then(() => true, () => false);
    }
    if (!extracting) await new Promise(resolve => setTimeout(resolve, 1));
  }
  if (!extracting) { controller.abort(); await installation.catch(() => {}); assert.fail('Extraction did not start'); }
  controller.abort();
  await assert.rejects(installation, e => e instanceof PrerequisiteError && /abort/i.test(e.message));
  assert.ok(!(await readdir(parent)).some(e => e.startsWith('.install-')));
  const installed = await installTool(opts);
  assert.equal((await exec(installed.path, ['-c', 'printf workload'])).stdout, 'workload');
});

test('zip path traversal and symbolic links are rejected', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tool-zip-unsafe-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const kind of ['traversal', 'symlink']) {
    const archive = join(dir, `${kind}.zip`);
    const script = `import zipfile,sys\nz=zipfile.ZipFile(sys.argv[1],'w')\ni=zipfile.ZipInfo('../escape' if sys.argv[2]=='traversal' else 'tool')\nif sys.argv[2]=='symlink':\n i.create_system=3\n i.external_attr=0o120777 << 16\nz.writestr(i,'/etc/passwd')\nz.close()`;
    await exec('python3', ['-c', script, archive, kind]);
    const bytes = await readFile(archive);
    const f = await fixture(t, (_req, res) => res.end(bytes));
    await assert.rejects(installTool({ ...options(f), sha256: createHash('sha256').update(bytes).digest('hex'), archive: { format: 'zip', executable: 'tool' } }), e => e instanceof PrerequisiteError);
  }
});

test('version probe extracts a pinned version from a variable banner', async t => {
  const f=await fixture(t,(_req,res)=>res.end(binary));
  const opts={...options(f),versionArgs:['-e',`console.log('tool version ${version} (build)')`],versionPattern:'tool version (v[0-9.]+)',expectedVersion:version};
  assert.equal((await installTool(opts)).version,version);
  await assert.rejects(installTool({...opts,expectedVersion:'v0.0.0',offline:true}), /version/i);
});

test('offline plugin reads verify the digest without mutating a shared cache',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'offline-cache-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'tool.jar');
  const bytes=Buffer.from('cached plugin');
  const opts={sha256:createHash('sha256').update(bytes).digest('hex'),urls:[],offline:true};
  await writeFile(file,bytes);
  await writeFile(file+'.pending','writer');
  assert.equal(await cachedPackageFile(file,opts),file);
  await assert.rejects(cachedPackageFile(file,{...opts,signal:AbortSignal.abort()}),/aborted/);
  await writeFile(file,'bad');
  await assert.rejects(cachedPackageFile(file,opts),/missing or corrupt/);
  await assert.rejects(cachedPackageFile(join(dir,'absent','tool.jar'),opts),/missing or corrupt/);
  assert.deepEqual((await readdir(dir)).sort(),['tool.jar','tool.jar.pending']);
  assert.equal(await readFile(file+'.pending','utf8'),'writer');
});

test('a waiter outlasts a long install but gives up on a lock that stopped making progress',async t=>{
  const { mkdir, utimes } = await import('node:fs/promises');
  const f=await fixture(t,(_req,res)=>res.end(binary));
  const target=join(f.cacheDir,'library.jar');
  const lock=target+'.lock';
  await mkdir(lock);
  await writeFile(join(lock,'owner'),String(process.pid));
  const age=seconds=>{const at=new Date(Date.now()-seconds*1000);return utimes(lock,at,at);};
  // 100 s old but alive: still waiting, so only the abort ends it.
  await age(100);
  const controller=new AbortController();
  setTimeout(()=>controller.abort(),300);
  await assert.rejects(cachedPackageFile(target,{...options(f),signal:controller.signal}),e=>!/Timed out/.test(e.message));
  await age(130);
  await assert.rejects(cachedPackageFile(target,options(f)),/Timed out waiting/);
});

async function tunnelProxy(t) {
  const { connect } = await import('node:net');
  const seen = { tunnels: 0 };
  const proxy = createServer();
  proxy.on('connect', (req, client, head) => {
    seen.tunnels++;
    const [host, port] = req.url.split(':');
    const upstream = connect(Number(port), host, () => { client.write('HTTP/1.1 200 Connection Established\r\n\r\n'); if (head.length) upstream.write(head); upstream.pipe(client); client.pipe(upstream); });
    client.on('error', () => upstream.destroy());
    upstream.on('error', () => client.destroy());
  });
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { proxy.closeAllConnections(); proxy.close(resolve); }));
  return { ...seen, url: `http://127.0.0.1:${proxy.address().port}`, count: () => seen.tunnels };
}
function setEnv(t, values) {
  const keys = ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'no_proxy'];
  const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  for (const key of keys) delete process.env[key];
  Object.assign(process.env, values);
  t.after(() => { for (const key of keys) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; } });
}

test('the standard proxy environment variables carry downloads unless NO_PROXY exempts the host', async t => {
  const f = await fixture(t, (_req, res) => res.end(binary));
  const proxy = await tunnelProxy(t);
  setEnv(t, { HTTP_PROXY: proxy.url, NO_PROXY: 'example.org, 127.0.0.1' });
  await installTool(options(f));
  assert.equal(proxy.count(), 0);
  await rm(f.cacheDir, { recursive: true, force: true });
  process.env.NO_PROXY = 'example.org';
  const result = await installTool(options(f));
  assert.equal((await exec(result.path, ['--version'])).stdout.trim(), version);
  assert.equal(proxy.count(), 1);
});

test('an explicit proxy wins over the environment', async t => {
  const f = await fixture(t, (_req, res) => res.end(binary));
  const unused = await tunnelProxy(t), chosen = await tunnelProxy(t);
  setEnv(t, { HTTP_PROXY: unused.url });
  await installTool({ ...options(f), proxy: chosen.url });
  assert.equal(unused.count(), 0);
  assert.equal(chosen.count(), 1);
});

test('an unreachable network is reported with its cause, not a bare "fetch failed"', async t => {
  const { createServer: net } = await import('node:net');
  const closed = net();
  await new Promise(resolve => closed.listen(0, '127.0.0.1', resolve));
  const port = closed.address().port;
  await new Promise(resolve => closed.close(resolve));
  const cacheDir = await mkdtemp(join(tmpdir(), 'tool-cache-'));
  t.after(() => rm(cacheDir, { recursive: true, force: true }));
  await assert.rejects(installTool({ ...options({ cacheDir, url: `http://127.0.0.1:${port}/binary` }), retries: 0 }),
    e => e instanceof PrerequisiteError && /ECONNREFUSED/.test(e.message) && /MINIPERF_DISABLE_DOWNLOADS|mirror|proxy/i.test(e.message) && !/127\.0\.0\.1/.test(e.message));
});

test('a package download tamper is refused and names the digest failure', async t => {
  const f = await fixture(t, (_req, res) => res.end('tampered'));
  await assert.rejects(cachedPackageFile(join(f.cacheDir, 'lib.jar'), { sha256, urls: [f.url], retries: 0 }),
    e => e instanceof PrerequisiteError && /SHA-256 mismatch/.test(e.message));
  assert.deepEqual((await readdir(f.cacheDir)).filter(name => !name.endsWith('.lock')), []);
});
