// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nativeToolManifests, resolveNativeTool } from '../dist/native-tools.js';

test('Vegeta release archives and root executables match the published 12.13.0 checksums', () => {
  for (const [platform, target, sha256] of [
    ['linux:x64', 'linux_amd64', 'e8759ce45c14e18374bdccd3ba6068197bc3a9f9b7e484db3837f701b9d12e61'],
    ['linux:arm64', 'linux_arm64', '950381173a5575e25e8e086f36fc03bf65d61a2433329b48e41e1cb5e4133bba'],
    ['darwin:x64', 'darwin_amd64', '4e912c83ce07db4e1e394e1cbb657f2396dff2f7ed90f03869a184cc17d0f994'],
    ['darwin:arm64', 'darwin_arm64', 'fc408e242c4f4839e6fe536dbf1130bb02f430134827f6d831bf367a0929a799'],
    ['win32:x64', 'windows_amd64', '421362edb7c8e1b97db9faf43806d2a8850067afc97c2f1bf9bc5cdcdfc9c0b6'],
  ]) {
    const windows = target.startsWith('windows_');
    const format = windows ? 'zip' : 'tar.gz';
    assert.deepEqual(nativeToolManifests['vegeta:' + platform], {
      version: '12.13.0', sha256, format, executable: windows ? 'vegeta.exe' : 'vegeta',
      url: `https://github.com/tsenart/vegeta/releases/download/v12.13.0/vegeta_12.13.0_${target}.${format}`,
    });
  }
  assert.equal(nativeToolManifests['vegeta:win32:arm64'], undefined);
});

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'vegeta tools '));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const file = join(dir, 'vegeta');
  await writeFile(file, `#!${process.execPath}
if (process.argv.slice(2).join(' ') !== '-version') process.exit(1);
console.error('Version: v' + (process.env.BANNER_VERSION || '12.13.0') + '\\nCommit: example');
`, {mode: 0o755});
  return {dir, file};
}

test('Vegeta checks configured paths before PATH and rejects unsupported versions without falling back', async t => {
  const {dir, file} = await fixture(t);
  const env = {MINIPERF_VEGETA_PATH: file, BANNER_VERSION: undefined};
  const resolve = options => resolveNativeTool('vegeta', {pathEnv: dir, downloadsDisabled: true, env, ...options});
  assert.equal((await resolve()).source, 'configured');
  assert.equal((await resolve({env: {...env, MINIPERF_VEGETA_PATH: undefined}})).source, 'path');
  await assert.rejects(resolve({configuredPath: 'relative/path'}), /absolute/);
  await assert.rejects(resolve({configuredPath: join(dir, 'missing')}), /Configured vegeta/);
  for (const version of ['12.12.0', '12.13.0-rc1', 'dev']) {
    await assert.rejects(resolve({env: {...env, BANNER_VERSION: version}}), /version verification/);
  }
});

test('Vegeta managed install verifies its archive and never downloads on an offline miss or tamper', async t => {
  const {dir} = await fixture(t);
  const release = nativeToolManifests[`vegeta:${process.platform}:${process.arch}`];
  const archive = process.env.MINIPERF_NATIVE_VEGETA_ARCHIVE;
  const bytes = archive ? await readFile(archive) : execFileSync('tar', ['-czf', '-', '-C', dir, 'vegeta']);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (archive) assert.equal(sha256, release.sha256);
  let downloads = 0;
  const server = createServer((_, res) => { downloads++; res.end(bytes); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${server.address().port}/archive`;
  const manifest = archive ? {...release, url} : {version:'12.13.0', sha256, format:'tar.gz', executable:'vegeta', url};
  const opts = {cacheDir: join(dir, 'cache'), pathEnv: join(dir, 'empty'), manifest,
    env: {MINIPERF_VEGETA_PATH: undefined, BANNER_VERSION: undefined}};
  const offline = () => resolveNativeTool('vegeta', {...opts, env: {...opts.env, MINIPERF_DISABLE_DOWNLOADS: '1'}});
  await assert.rejects(offline(), /offline/);
  assert.equal(downloads, 0);
  const tool = await resolveNativeTool('vegeta', opts);
  assert.equal(tool.version, '12.13.0');
  assert.equal(tool.source, 'managed');
  assert.equal((await offline()).path, tool.path);
  assert.equal((await resolveNativeTool('vegeta', {...opts, configuredPath: tool.path})).source, 'configured');
  await writeFile(join(dir, 'corrupt'), 'corrupt', {mode: 0o755});
  await rename(join(dir, 'corrupt'), tool.path);
  await assert.rejects(offline(), /offline/);
  assert.equal(downloads, 1);
});
