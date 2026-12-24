// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { parse, stringify } from 'yaml';
import { packCli } from '../scripts/cli-archive.mjs';
import { readerEnv } from './helpers-reader.mjs';

const exec = promisify(execFile);
const chrome = process.env.MINIPERF_TEST_CHROME;

// feature: cliFlags/offline
// feature: cliFlags/changed cliFlags/show-source
test('a clean npm install replays the pinned and selectively recompiled flows offline in Chrome', {
  skip: !chrome && 'Set MINIPERF_TEST_CHROME to a Chrome executable',
  timeout: 180000,
}, async t => {
  // A full installed dependency tree exceeds 64 MiB.
  const scratch = process.env.MINIPERF_QUAL_TMP ?? (tmpdir() === '/tmp' ? homedir() : tmpdir());
  const root = await mkdtemp(join(scratch, '.journey-installed-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const author = join(root, 'author'), clean = join(root, 'clean');
  for (const dir of [author, clean]) await mkdir(dir);
  const archive = process.env.MINIPERF_TEST_CLI_TARBALL
    ? resolve(process.env.MINIPERF_TEST_CLI_TARBALL)
    : (await packCli(root)).archives[0];
  const npm = (cwd, ...args) => exec('npm', [...args, '--ignore-scripts', '--no-audit', '--no-fund'],
    { cwd, signal: t.signal, timeout: 90000 });
  await writeFile(join(author, 'package.json'), '{"name":"journey-consumer","private":true}');
  await npm(author, 'install', '--prefer-offline', archive);

  const traffic = [];
  const server = createServer((req, res) => {
    traffic.push(req.url);
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<link rel="icon" href="data:,"><a id="old" href="old">Original</a><a id="new" href="new">Updated</a>');
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const { env: privateEnv, endpoint } = await readerEnv(t);
  // Playwright drives Chrome over pipes. Any direct CLI connection (such as
  // an inference request) must fail even if the command handles the error.
  // Only compile, which needs an AI provider, may connect.
  const guard = join(root, 'offline.mjs');
  await writeFile(guard, `
    import { Socket } from 'node:net';
    Socket.prototype.connect = () => {
      process.stderr.write('Unexpected connection from the offline CLI');
      process.exit(90);
    };
  `);
  const cli = async (cwd, ...args) => {
    const binary = join(cwd, 'node_modules/@maxoperf/miniperf/dist/cli.js');
    const command = args[0] === 'compile'
      ? [binary, ...args, '--provider', 'local', '--model', 'reader', '--endpoint', endpoint]
      : ['--import', pathToFileURL(guard).href, binary, ...args];
    const { stdout } = await exec(process.execPath, [...command, '--json'], {
      cwd, timeout: 35000, signal: t.signal,
      // No inherited credentials, provider settings, user config or cached browsers.
      env: { PATH: privateEnv.PATH, HOME: cwd, XDG_CONFIG_HOME: cwd, TMPDIR: root, npm_config_offline: 'true' },
    });
    return JSON.parse(stdout);
  };
  const write = (name, body) => writeFile(join(author, name), body);
  const scenario = name => ({ steps: [{ go: origin + '/' + name + '/' }, { use: 'checkout' }] });
  await write('miniperf.yaml', stringify({
    browser: { executablePath: chrome, proxy: { server: 'http://127.0.0.1:1', bypass: '127.0.0.1' } },
    scenarios: { fixed: scenario('fixed'), tracking: scenario('tracking') },
  }));
  await mkdir(join(author, 'flows'));
  await write('flows/checkout.yaml', 'steps: [{use: ./pick.yaml}]\n');
  const path = 'flows/pick.yaml';
  const before = 'steps: [{ai: "Click #old"}]\n', after = 'steps: [{ai: "Click #new"}]\n';
  await write(path, before);
  const review = (...args) => cli(author, 'project', 'pin-flows', '--scenario', 'fixed', ...args);
  const { revision } = await review();
  await review('--apply', '--revision', revision);
  await cli(author, 'compile');
  const lock = join(author, 'miniperf.lock.yaml');
  const initial = await readFile(lock);
  const pack = async name => {
    const { revision } = await cli(author, 'project', 'pack');
    await cli(author, 'project', 'pack', '--revision', revision, '--output', name);
    return revision;
  };
  await pack('before.json');

  await write(path, after);
  const diff = await cli(author, 'project', 'diff', 'before.json');
  assert.deepEqual([diff.added, diff.changed, diff.removed], [[], [path], []]);
  assert.deepEqual((await review('--show-source')).sources, [{ path, before, after }]);
  const replay = ['run', '--frozen', '--trust-tools', '--output', 'results'];
  await assert.rejects(cli(author, ...replay), error => {
    assert.match(error.stderr, /tracking: frozen compilation lock dependency drift .*changed flows\/pick\.yaml/);
    assert.match(error.stderr, /tracking\.steps\[1\] \(flows\/pick\.yaml:steps\[0\]\)/);
    assert.doesNotMatch(error.stderr, /fixed|Click #/);
    return true;
  });
  assert.deepEqual(traffic, []);
  assert.deepEqual(await readFile(lock), initial);

  const compiled = await cli(author, 'compile', '--changed', '--scenario', 'tracking');
  assert.deepEqual(compiled.scenarios.map(s => s.name), ['tracking']);
  const updated = await readFile(lock);
  const fixedBytes = bytes => {
    const start = bytes.indexOf('\n  fixed:\n'), end = bytes.indexOf('\n  tracking:\n');
    assert.ok(start >= 0 && end > start);
    return bytes.subarray(start, end);
  };
  assert.ok(fixedBytes(updated).equals(fixedBytes(initial)), 'Recompiling tracking changed the fixed scenario lock bytes');
  const actions = bytes => parse(bytes.toString()).scenarios.tracking.steps[0].actions;
  assert.deepEqual(actions(initial), [{ click: { css: '#old' } }]);
  assert.deepEqual(actions(updated), [{ click: { css: '#new' } }]);
  const finalRevision = await pack('reviewed.json');
  assert.deepEqual((await cli(author, 'project', 'diff', 'before.json')).changed, [path, 'miniperf.lock.yaml']);

  // Leave only the reviewed bundle and npm manifests. Install without registry access.
  for (const name of ['package.json', 'package-lock.json', 'reviewed.json'])
    await copyFile(join(author, name), join(clean, name));
  await rm(author, { recursive: true });
  await npm(clean, 'ci', '--offline');
  await cli(clean, 'project', 'unpack', 'reviewed.json', '--output', 'restored', '--revision', finalRevision);
  const restored = join(clean, 'restored/miniperf.lock.yaml');
  assert.deepEqual(await readFile(restored), updated);
  assert.deepEqual(traffic, []);
  const report = await cli(clean, ...replay, 'restored/miniperf.yaml');
  assert.equal(report.completed, 2);
  assert.deepEqual(traffic.sort(), ['/fixed/', '/fixed/old', '/tracking/', '/tracking/new']);
  assert.deepEqual(await readFile(restored), updated);
});
