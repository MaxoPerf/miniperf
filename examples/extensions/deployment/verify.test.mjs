// tier: integration
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { deploy } from './deploy.mjs';

// The example is unsigned. Sign a real release, see the SDK guide.
process.env.MINIPERF_ALLOW_UNSIGNED_PLUGINS = '1';

test('a packed release deploys and upgrades, and an incompatible one is rolled back', async t => {
  const work = await mkdtemp(join(tmpdir(), 'deploy-example-'));
  t.after(() => rm(work, { recursive: true, force: true }));
  const target = join(work, 'runner');
  const release = async (version, sdkRange) => {
    const source = join(work, version);
    await cp(fileURLToPath(new URL('plugin', import.meta.url)), source, { recursive: true });
    const manifest = JSON.parse(await readFile(join(source, 'package.json'), 'utf8'));
    await writeFile(join(source, 'package.json'), JSON.stringify({ ...manifest, version }));
    if (sdkRange) {
      const code = await readFile(join(source, 'index.mjs'), 'utf8');
      await writeFile(join(source, 'index.mjs'), code.replace("sdkVersion: '^0.1.0'", `sdkVersion: '${sdkRange}'`));
    }
    return source;
  };
  const installed = async () => JSON.parse(await readFile(join(target, 'node_modules/acme-deploy-example/package.json'), 'utf8')).version;

  const first = await release('0.9.0', '^9.0.0');
  assert.throws(() => deploy(first, target), /0\.9\.0 was rolled back: .*requires SDK \^9\.0\.0; host SDK is /);
  await assert.rejects(installed(), { code: 'ENOENT' }, 'a refused first release leaves nothing installed');
  deploy(await release('1.0.0'), target);
  deploy(await release('1.1.0'), target);
  assert.equal(await installed(), '1.1.0');
  const refused = await release('2.0.0', '^9.0.0');
  assert.throws(() => deploy(refused, target), /2\.0\.0 was rolled back: .*requires SDK \^9\.0\.0/);
  assert.equal(await installed(), '1.1.0', 'the previous release is restored');
});
