// Run from the isolated consumer. Never resolve SDK imports from this script's checkout.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync } from 'node:fs';

const json = path => JSON.parse(readFileSync(path, 'utf8'));
const cli = 'node_modules/@maxoperf/miniperf';
const sdk = 'node_modules/@maxoperf/miniperf-sdk';
const nested = cli + '/' + sdk;
const { packages } = json('package-lock.json');
const archive = readFileSync(process.argv[2]);
const integrity = 'sha512-' + createHash('sha512').update(archive).digest('base64');
assert.equal(packages[cli].integrity, integrity, 'Consumer installed a different CLI archive');
assert.ok(!packages[sdk] && !existsSync(sdk), 'Consumer installed a separate SDK');
assert.equal(packages[nested]?.inBundle, true, 'SDK is not bundled');
for (const path of [cli, nested]) assert.ok(lstatSync(path).isDirectory(), 'Expected an installed directory at ' + path);
const manifest = json(cli + '/package.json');
const embedded = json(nested + '/package.json');
assert.equal(manifest.name, '@maxoperf/miniperf');
assert.equal(manifest.version, packages[cli].version);
assert.equal(embedded.name, '@maxoperf/miniperf-sdk');
assert.equal(embedded.version, manifest.dependencies[embedded.name]);
assert.equal(embedded.version, packages[nested].version);
execFileSync(process.execPath, ['--input-type=module', '-e', `
  import assert from 'node:assert/strict';
  import '@maxoperf/miniperf';
  import '@maxoperf/miniperf/schemas';
  import { SDK_VERSION } from '@maxoperf/miniperf/sdk';
  assert.equal(SDK_VERSION, process.argv[1]);
`, embedded.version], { timeout: 30000 });
console.log(JSON.stringify({ platform: process.platform, arch: process.arch, cli: manifest.version, sdk: embedded.version, integrity }));
