// tier: integration
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import * as tar from 'tar';
import { cachedPackageFile, extractArchive, installTool, PrerequisiteError } from '../dist/tools.js';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const absent = async path => assert.rejects(readdir(path), {code: 'ENOENT'});

async function fixture(t, raw = false) {
  const root = await mkdtemp(join(tmpdir(), 'tool-integrity-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const content = Buffer.from('console.log("1.0")\n');
  await writeFile(join(root, 'tool'), content, {mode:0o700});
  const archive = join(root, 'release.tgz');
  await tar.c({file:archive, gzip:true, cwd:root}, ['tool']);
  const bytes = raw ? content : await readFile(archive);
  let downloads = 0;
  const server = createServer((_req,res) => { downloads++; res.end(bytes); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const opts = {
    name:'fixture', probeRuntime:{path:process.execPath, args:[]}, version:'1.0', expectedVersion:'1.0', versionArgs:[],
    urls:['http://127.0.0.1:' + server.address().port], cacheDir:join(root,'cache'),
    sha256:sha(bytes), ...(raw ? {} : {archive:{format:'tar.gz', executable:'tool', executableSha256:sha(content)}}),
  };
  return {root, opts, downloads:() => downloads};
}

test('offline misses never create a managed cache or touch the network', async t => {
  const {opts, downloads} = await fixture(t);
  await assert.rejects(installTool({...opts, offline:true}), /offline cache/);
  assert.equal(downloads(), 0);
  await absent(opts.cacheDir);
});

test('offline archive checks leave a concurrent writer and its staging directory alone', async t => {
  const {opts, downloads} = await fixture(t);
  const tool = await installTool(opts);
  const parent = dirname(dirname(dirname(tool.path)));
  const staging = join(parent, '.install-' + opts.sha256 + '-writer');
  await mkdir(staging);
  await writeFile(join(staging, 'progress'), 'writer');
  const offline = {...opts, offline:true, sha256:opts.sha256.toUpperCase()};
  assert.deepEqual(await installTool(offline), tool);
  assert.equal(await readFile(join(staging,'progress'),'utf8'), 'writer');
  await mkdir(join(parent, opts.sha256 + '.lock'));
  assert.deepEqual(await installTool({...offline, signal:AbortSignal.timeout(3000)}), tool);
  assert.equal(downloads(),1);
});

for (const part of ['files','archive','binary','destination','name']) {
  test('offline verification refuses a linked cache ' + part, {skip:process.platform==='win32'}, async t => {
    const {opts, root, downloads} = await fixture(t, part === 'binary');
    const tool = await installTool(opts);
    const destination = dirname(dirname(tool.path));
    const path = part === 'binary' ? tool.path : part === 'destination' ? destination :
      part === 'name' ? join(opts.cacheDir,opts.name) : join(destination,part);
    const moved = join(root,'moved');
    await rename(path,moved);
    await symlink(moved,path);
    await assert.rejects(installTool({...opts,offline:true}),PrerequisiteError);
    assert.equal(downloads(),1);
  });
}

test('an interpreter banner cannot substitute for an absent archive entrypoint', async t => {
  const {root,opts} = await fixture(t);
  const marker = join(root, 'probed');
  const probeRuntime = {path:process.execPath, args:['-e',
    'require("node:fs").writeFileSync('+JSON.stringify(marker)+',"ran");console.log("1.0")']};
  const missing = {...opts, archive:{format:'tar.gz', executable:'not-here.jar'},probeRuntime};
  await assert.rejects(installTool(missing), PrerequisiteError);
  const result = await installTool(opts);
  await assert.rejects(installTool({...missing,offline:true}), PrerequisiteError);
  await assert.rejects(readFile(marker), {code:'ENOENT'});
  assert.equal(result.version,'1.0');
});

test('package pins are validated before I/O, case independent, and require regular cache files', async t => {
  const {opts, downloads, root} = await fixture(t);
  const file = join(root,'plugins','pinned.jar');
  await assert.rejects(cachedPackageFile(file,{...opts,sha256:'bad'}), PrerequisiteError);
  assert.equal(downloads(),0);
  await absent(dirname(file));
  const upper = {...opts,sha256:opts.sha256.toUpperCase()};
  assert.equal(await cachedPackageFile(file,upper),file);
  assert.equal(await cachedPackageFile(file,{...upper,offline:true}),file);
  assert.equal(await cachedPackageFile(file,upper),file);
  assert.equal(downloads(),1);
  if (process.platform !== 'win32') {
    await rename(file,file+'.real');
    await symlink(file+'.real',file);
    await assert.rejects(cachedPackageFile(file,{...upper,offline:true}), PrerequisiteError);
  }
});

test('pre-cancelled extraction never writes an output directory', async t => {
  const {root} = await fixture(t);
  const out = join(root,'unpacked');
  await assert.rejects(extractArchive(join(root,'release.tgz'),out,'tar.gz',AbortSignal.abort()), /aborted/);
  await absent(out);
});

test('the executable pin is checked separately before any cold or offline version probe', async t => {
  const {root,opts,downloads} = await fixture(t);
  const marker = join(root, 'probed');
  const probeRuntime = {path:process.execPath, args:['-e',
    'require("node:fs").writeFileSync('+JSON.stringify(marker)+',"ran");console.log("1.0")']};
  const withPin = executableSha256 => ({...opts, probeRuntime, archive:{...opts.archive, executableSha256}});
  await assert.rejects(installTool(withPin([opts.archive.executableSha256])), /Invalid archive/);
  await assert.rejects(installTool({...opts, sha256:[opts.sha256]}), /Invalid tool/);
  assert.equal(downloads(),0);
  const wrong = withPin('0'.repeat(64));
  await assert.rejects(installTool(wrong), /Executable SHA-256 mismatch/);
  await installTool(opts);
  await assert.rejects(installTool({...wrong, offline:true}), /offline cache/);
  assert.equal(downloads(),2);
  await assert.rejects(readFile(marker), {code:'ENOENT'});
});
