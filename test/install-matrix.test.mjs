// tier: e2e
// Every executor installs itself on every system. The rows come from the executor list in the code.
// The checks of the list run everywhere. The rows themselves run on the machine of the CI leg that names them
// in MINIPERF_INSTALL_ROWS (`all` or row names) or pick them from MINIPERF_INSTALL_CHANGED (`all`, or the changed paths,
// comma separated). They need the packed package in MINIPERF_INSTALL_PACKAGES.
import assert from 'node:assert/strict';
import {execFile, spawn} from 'node:child_process';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {chmod, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {rootCertificates} from 'node:tls';
import {delimiter, dirname, join, resolve} from 'node:path';
import {after, describe, test} from 'node:test';
import {promisify} from 'node:util';
import {browserVersions} from '../dist/installers/browsers.js';
import {runtimeProgram, runtimeVersions} from '../dist/installers/pins-runtimes.js';
import {allRows, everyExecutor, here, problems, select, shared, systems, unsupported} from './install-matrix/rows.mjs';
import {find, install, leaks, machine, tree} from './install-matrix/sandbox.mjs';

const exec = promisify(execFile);
const rows = allRows();

test('every executor has rows on every system, or a reason that it installs nothing', () => {
  assert.deepEqual(problems(everyExecutor()), []);
  for (const row of rows) assert.equal(typeof row.sample, 'function', `${row.name} has no sample`);
});

test('an executor without a row fails the build', () => {
  assert.deepEqual(problems([...everyExecutor(), 'brand-new']), ['brand-new is an executor without a row of the install matrix: add it to test/install-matrix/rows.mjs and samples.mjs']);
});

test('a pair without a build is a named row with a reason and the message to check', () => {
  for (const [name, entry] of Object.entries(unsupported)) {
    assert.ok(rows.some(row => row.name === name), `${name} is not a row`);
    assert.ok(entry.reason.length > 20 && entry.message instanceof RegExp, name);
  }
  assert.equal(rows.length, new Set(rows.map(row => row.name)).size);
});

test('a browser row exists for Chrome and Firefox on each system and for Edge where Microsoft has a build', () => {
  for (const id of ['selenium', 'playwright', 'wdio']) for (const system of systems) {
    for (const browser of ['chrome', 'firefox']) assert.ok(rows.some(row => row.name === `${id}/${browser}:${system}` && !row.unsupported), `${id}/${browser}:${system}`);
    assert.ok(rows.some(row => row.name === `${id}/edge:${system}`), `${id}/edge:${system}`);
  }
});

test('a changed installer, pin or executor picks its rows, and a change elsewhere only the cheap row', () => {
  const names = (system, changed) => select(rows, system, changed).map(row => row.executor + (row.variant ? '/' + row.variant : ''));
  assert.deepEqual(names('linux-x64', ['docs/executors.md']), ['vegeta']);
  assert.ok(names('linux-x64', ['src/installers/browsers.ts']).includes('selenium/firefox'));
  assert.ok(!names('linux-x64', ['src/installers/browsers.ts']).includes('k6'));
  assert.ok(names('win32-x64', ['src/executors/classic/gatling.ts']).includes('gatling'));
  assert.ok(!names('win32-x64', ['src/executors/classic/gatling.ts']).includes('locust'));
  assert.ok(names('darwin-arm64', ['src/installers/python-lock.json']).includes('locust'));
  assert.equal(select(rows, 'linux-arm64').length, rows.filter(row => row.system === 'linux-arm64').length);
  for (const path of shared) assert.equal(select(rows, 'linux-x64', [path]).length, rows.filter(row => row.system === 'linux-x64').length, path);
});

test('the plan gives each system its install legs that run the matrix: every row on a full run, shared by the parts of a slow machine, the changed ones on a pull request', async () => {
  const {plan} = await import('../scripts/ci/plan-tests.mjs');
  const config = JSON.parse(await readFile(new URL('../scripts/ci/test-plan.json', import.meta.url), 'utf8'));
  const groups = config.groups.filter(group => group.installSystem), all = [...new Set(groups.flatMap(group => group.files))];
  const legs = selection => plan({selection, config: {...config, groups, environments: [], serial: [], commandOnly: []}, durations: {}}).legs;
  const full = legs({full: true, reason: 'x', all, tests: all});
  assert.deepEqual([...new Set(full.map(leg => leg.installSystem))].sort(), [...systems].sort());
  for (const group of groups) assert.deepEqual(full.filter(leg => leg.installSystem === group.installSystem).map(leg => leg.env.MINIPERF_INSTALL_PART),
    group.parts ? Array.from({length: group.parts}, (_, i) => `${i + 1}/${group.parts}`) : [undefined]);
  assert.equal(new Set(full.map(leg => leg.name)).size, full.length);
  assert.ok(full.every(leg => leg.env.MINIPERF_INSTALL_CHANGED === 'all' && leg.env.MINIPERF_NO_SKIPS === '1'));
  const pin = legs({full: false, all, tests: [], counts: new Map([['src/installers/browsers.ts', 3]])});
  assert.equal(pin.length, systems.length);
  assert.ok(pin.every(leg => leg.env.MINIPERF_INSTALL_CHANGED === '-,src/installers/browsers.ts'));
  for (const leg of pin) assert.ok(select(rows, leg.installSystem, leg.env.MINIPERF_INSTALL_CHANGED.split(',').filter(path => path !== '-')).some(row => row.variant === 'firefox'));
  assert.ok(config.groups.filter(group => group.installSystem).every(group => group.command === `bash scripts/ci/legs/install-matrix.sh ${group.installSystem} ${group.name}`));
});

const wanted = process.env.MINIPERF_INSTALL_ROWS, changed = process.env.MINIPERF_INSTALL_CHANGED;
if (wanted || changed) {
  const picked = wanted ? (wanted === 'all' ? rows.filter(row => row.system === here) : wanted.split(',').map(name => {
    const row = rows.find(row => row.name === name);
    assert.ok(row, `MINIPERF_INSTALL_ROWS names ${name}, which is not a row`);
    return row;
  }).filter(row => row.system === here)) : select(rows, here, changed === 'all' ? undefined : changed.split(',').filter(path => path !== '-'));
  // Part 1 of a split run has the install test files, so the rows are shared by the parts from 2 on.
  const [part, parts] = (process.env.MINIPERF_INSTALL_PART ?? '2/2').split('/').map(Number);
  const chosen = picked.filter((_, i) => i % (parts - 1) === part - 2);
  assert.ok(chosen.length, `no row of ${here} was chosen`);
  console.log(`Install matrix rows of ${here}: ${chosen.map(row => row.name).join(', ')}`);
  const packages = process.env.MINIPERF_INSTALL_PACKAGES;
  assert.ok(packages, 'MINIPERF_INSTALL_PACKAGES must name the folder with the packed tarballs');
  const tarballs = (await readdir(packages)).filter(file => file.endsWith('.tgz')).map(file => join(packages, file));
  assert.equal(tarballs.length, 2, 'the folder holds the tarballs of the package and of its SDK');
  // Short paths: Chrome puts a unix socket below TMPDIR, and a path of more than 107 characters crashes it ("Chrome instance exited").
  const root = await mkdtemp(join(process.env.MINIPERF_INSTALL_TMP ?? tmpdir(), 'im-'));
  await chmod(root, 0o755);
  const base = await machine(join(root, 'npm'));
  const project = join(root, 'project');
  await install(root, tarballs, base.env);
  const cli = join(project, 'node_modules', '@maxoperf', 'miniperf', 'dist', 'cli.js');

  /** The server of one row: /ok and /page, and what it saw. */
  async function serve(t) {
    const hits = [];
    const server = createServer((req, res) => {
      hits.push({url: req.url, agent: req.headers['user-agent'] ?? ''});
      res.writeHead(200, {'content-type': req.url.startsWith('/page') ? 'text/html' : 'text/plain', 'cache-control': 'no-store'});
      res.end(req.url.startsWith('/page') ? '<!doctype html><title>Matrix</title><h1>Matrix</h1><p id="status">Loaded</p>' : 'ok');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.closeAllConnections(); server.close(); });
    return {hits, origin: `http://127.0.0.1:${server.address().port}`};
  }
  const run = (env, cwd, args) => exec(process.execPath, [cli, ...args], {cwd, env, timeout: 1_100_000, maxBuffer: 1 << 26}).then(
    ({stdout, stderr}) => ({code: 0, out: stdout + stderr}), error => ({code: error.code ?? 1, out: `${error.stdout ?? ''}${error.stderr ?? ''}${error.message}`}));
  const browserAgent = {chrome: /Chrome\/\d+/, firefox: /Firefox\/\d+/, edge: /Edg\/\d+/};
  const major = text => Number(/(\d+)/.exec(text)?.[1]);
  const version = async (dir, name) => (await readdir(join(dir, 'runtimes', name)).catch(() => []))[0];

  // Two rows at a time: each has its own folders, cache and server, and the slowest hosted machine needs more than 25 minutes for all rows one by one.
  describe('rows', {concurrency: 2}, () => { for (const row of chosen) test(row.name, {timeout: 1_300_000}, async t => {
    const dir = join(root, String(chosen.indexOf(row)));
    const m = await machine(dir, {});
    const tools = join(m.cache, 'miniperf', 'tools');
    const work = join(dir, 'work');
    await mkdir(work, {recursive: true});
    // Nothing the installers must bring is on this machine.
    assert.deepEqual(await leaks(m.env.PATH), []);
    for (const key of Object.keys(m.env)) assert.doesNotMatch(key, /^(JAVA_HOME|JDK|JRE|DOTNET|PYTHON|pythonLocation|CHROME|GECKO|EDGE|SE_|M2|MAVEN|PLAYWRIGHT|ANDROID)/i);
    const {hits, origin} = await serve(t);
    // `root` asks Chrome and Edge for no sandbox: they need that as root. MINIPERF_INSTALL_NO_SANDBOX=1 asks for it where Ubuntu blocks the sandbox and no AppArmor profile can be loaded (a container).
    const sample = row.sample({origin, browser: row.variant, root: process.getuid?.() === 0 || process.env.MINIPERF_INSTALL_NO_SANDBOX === '1'});
    for (const [file, text] of Object.entries({...sample.files, ...(row.executor === 'robot' && {'marker.txt': 'verified'})})) {
      await mkdir(dirname(join(work, file)), {recursive: true});
      await writeFile(join(work, file), text);
    }
    if (sample.npm) {
      // The project's own packages, as the user installs them. The executor brings the browser and the driver.
      await writeFile(join(work, 'package.json'), '{"private":true}');
      await exec(await find('npm', m.env.PATH), ['install', '--no-fund', '--no-audit', ...sample.npm], {cwd: work, env: m.env, timeout: 600_000, shell: process.platform === 'win32'});
    }
    // The programs of the project's own packages are on PATH, as when the user starts the test with npm.
    // Selenium's own program downloads the driver for an Edge that is newer than ours, and it knows only this setting.
    const mirror = row.variant === 'edge' && process.env.CI_CACHE_LOCAL && {SE_DRIVER_MIRROR_URL: `${process.env.CI_CACHE_LOCAL}/msedgedriver.microsoft.com`};
    const runEnv = {...m.env, ...mirror, ...sample.env, PATH: [...(sample.path ?? []).map(path => join(work, path)), m.env.PATH].join(delimiter)};
    if (sample.dotnet) {
      const dotnet = join(tools, 'runtimes');
      const got = await run(m.env, work, ['--install-tools', 'dotnet', '--tools-dir', dotnet]);
      assert.equal(got.code, 0, got.out);
      const sdk = runtimeProgram('dotnet', join(dotnet, 'dotnet', runtimeVersions.dotnet));
      for (const file of ['Fixture.csproj', 'packages.lock.json']) await cp(resolve('test/fixtures/dotnet-load', sample.dotnet, file), join(work, file));
      // The NuGet restore of this build step stands for the user's own build. A bare Linux image has no system certificates, and Node brings its own: .NET gets those.
      const certs = join(dir, 'node-ca.pem');
      if (process.platform === 'linux' && !existsSync('/etc/ssl/certs')) await writeFile(certs, rootCertificates.join('\n'));
      await exec(sdk, ['build', 'Fixture.csproj', '--disable-build-servers', '-p:NuGetAudit=false', '-p:RestoreLockedMode=true'],
        {cwd: work, env: {...m.env, DOTNET_NOLOGO: '1', DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_ROOT: dirname(sdk), DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: '1', ...(existsSync(certs) && {SSL_CERT_FILE: certs})}, timeout: 600_000})
        .catch(error => { throw new Error(`dotnet build failed:\n${String(error.stdout).slice(-2500)}${String(error.stderr).slice(-1000)}`); });
    }

    if (row.unsupported) {
      const got = await run(runEnv, work, ['-n', sample.run]);
      assert.notEqual(got.code, 0, got.out);
      assert.match(got.out, row.unsupported.message, `${row.name}: ${row.unsupported.reason}`);
      return;
    }

    // What the tool itself said, which the run only points to ("k6 exited 108; see <folder>").
    const said = async () => {
      const found = [];
      for (const folder of await readdir(join(work, 'artifacts')).catch(() => []))
        for (const file of ['stderr.log', 'stdout.log']) {
          const text = await readFile(join(work, 'artifacts', folder, file), 'utf8').catch(() => '');
          if (text) found.push(`${folder}/${file}:\n${text.slice(-1500)}`);
        }
      return found.join('\n');
    };
    const check = async (label, got) => {
      assert.equal(got.code, 0, `${row.name} ${label} exited ${got.code}:\n${got.out.slice(0, 1500)}\n...\n${got.out.slice(-2500)}${got.code ? `\n${await said()}\nThe server saw: ${JSON.stringify(hits.slice(0, 10))}` : ''}`);
      const samples = /Samples count: (\d+), (\d+\.\d+)% failures/.exec(got.out) ?? /(\d+) (?:samples|requests|cases)/i.exec(got.out);
      assert.ok(samples && Number(samples[1]) >= 1, `${row.name} ${label} measured nothing:\n${got.out.slice(-3000)}`);
    };
    // First run: empty cache, network on.
    await check('cold', await run(runEnv, work, ['-n', sample.run]));
    // Playwright keeps its browsers in its own folder of the user's cache, which each system has elsewhere.
    const cached = [...await tree(m.cache), ...(await Promise.all([['Library', 'Caches'], ['AppData', 'Local']].map(at => tree(join(m.home, ...at)).catch(() => [])))).flat()];
    for (const name of row.cache) assert.ok(cached.some(file => file.split('/').includes(name)),
      `${row.name}: nothing in the MiniPerf cache for ${name}; it holds ${[...new Set(cached.filter(file => !file.includes('_cacache')).map(file => file.split('/').slice(0, 6).join('/')))].slice(0, 40).join(' ')}`);
    let drifted = false;
    if (row.variant) {
      const agents = hits.filter(hit => hit.url.startsWith('/page')).map(hit => hit.agent);
      assert.ok(agents.some(agent => browserAgent[row.variant].test(agent)), `${row.name}: no page request from ${row.variant}: ${JSON.stringify(hits)}`);
      const agent = agents.find(agent => browserAgent[row.variant].test(agent));
      // The browser and its driver have the same major version, from the cache.
      // Edge comes from the cache when the machine has none (a hosted runner has one, and then the installed Edge is the one that ran).
      const systemEdge = ['/opt/microsoft/msedge/msedge', '/Applications/Microsoft Edge.app'].some(file => existsSync(file)) || process.platform === 'win32';
      // k6 takes the Chrome of the machine first, and a hosted runner has one.
      const systemChrome = ['/opt/google/chrome/chrome', '/Applications/Google Chrome.app', join(process.env.ProgramFiles ?? '/none', 'Google', 'Chrome', 'Application', 'chrome.exe')].some(file => existsSync(file));
      // An installed Edge of another major version than the pinned driver gets its driver from Selenium or WebdriverIO, not from the cache; the session that ran shows that it fits.
      const edge = /Edg\/(\d+)/.exec(agent)?.[1];
      drifted = row.variant === 'edge' && row.executor !== 'playwright' && systemEdge && Number(edge) !== major(browserVersions.msedgedriver);
      const names = row.executor === 'k6' ? (systemChrome ? [] : ['chrome']) : row.variant === 'firefox' ? ['firefox'] : row.variant === 'edge' ? [...(drifted ? [] : ['msedgedriver']), ...(systemEdge ? [] : ['edge'])] : ['chrome', 'chromedriver'];
      if (row.executor !== 'playwright') for (const name of names) {
        const v = await version(tools, name);
        assert.ok(v, `${row.name}: ${name} is not in the MiniPerf cache`);
        assert.equal(major(v), major(/(?:Chrome|Firefox|Edg)\/(\d+)/.exec(agent)?.[1]), `${row.name}: ${name} ${v} does not match ${agent}`);
      }
    }
    // Second run: same cache, downloads off and every proxy dead.
    const before = await tree(m.cache);
    // Windows keeps a folder locked while a program that the executor started (Erlang for Tsung) still runs.
    await rm(join(work, 'artifacts'), {recursive: true, force: true, maxRetries: 20, retryDelay: 500});
    const dead = 'http://127.0.0.1:9';
    const offline = {...runEnv, MINIPERF_DISABLE_DOWNLOADS: '1', HTTP_PROXY: dead, HTTPS_PROXY: dead, http_proxy: dead, https_proxy: dead, NO_PROXY: '127.0.0.1,localhost,::1', no_proxy: '127.0.0.1,localhost,::1'};
    const again = await run(offline, work, ['-n', sample.run]);
    // Hosted machines get a new Edge at their own pace. Without downloads there is no driver for it, and the run must say so.
    if (drifted) {
      assert.notEqual(again.code, 0, again.out);
      assert.match(again.out.replace(/\s+/g, ' '), /No msedgedriver is known for edge \d[\d.]*: MiniPerf has msedgedriver \d+ only\. Use edge \d+, or set the driver path of the test/, row.name);
    } else await check('offline', again);
    assert.deepEqual((await tree(m.cache)).filter(file => !before.includes(file) && !/(^|\/)(Cache|GPUCache|Crashpad|ShaderCache|mesa_shader_cache)\b/.test(file)).slice(0, 20), [], `${row.name}: the offline run wrote into the cache`);
    // The installers write to the cache only. A browser and .NET keep their own settings in the user's folder, npm does so for the project of the row.
    const own = ['Library', 'AppData', ...(row.variant ? ['.config', '.local', '.pki', '.mozilla', '.cache', 'Downloads'] : []),
      ...(['nunit', 'xunit'].includes(row.executor) ? ['.dotnet', '.nuget', '.local', '.miniperf-rc'] : []), ...(sample.npm ? ['.npm'] : []), ...(process.env.CI_CACHE_LOCAL ? ['.m2', '.nuget'] : [])]; // the settings that machine() copies
    assert.deepEqual((await readdir(m.home)).filter(name => !own.includes(name)), [], `${row.name}: something was written outside the cache`);
  }); });

  test('the installed command runs a steps file with several users past a failing step, and SIGTERM ends one', {timeout: 600_000}, async t => {
    const dir = join(root, 'steps');
    const m = await machine(dir, {});
    const hits = {};
    const server = createServer((req, res) => {
      hits[req.url] = (hits[req.url] ?? 0) + 1;
      if (req.url !== '/hang') res.writeHead(req.url === '/boom' ? 500 : 200).end('ok'); // /hang never answers, so the run is still active.
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.closeAllConnections(); server.close(); });
    const origin = `http://127.0.0.1:${server.address().port}`;
    const windows = process.platform === 'win32';
    const command = join(project, 'node_modules', '.bin', windows ? 'miniperf.cmd' : 'miniperf');
    const miniperf = args => exec(command, args, {cwd: dir, env: m.env, shell: windows, timeout: 120_000});
    const steps = paths => paths.map(path => `      - {transaction: ${path}, steps: [{label: ${path}, request: {url: /${path}, timeout: 60s}}]}`).join('\n');
    const file = (paths, iterations) => `version: 1\nbaseURL: ${origin}\nscenarios:\n  s:\n    steps:\n${steps(paths)}\nexecution:\n  - {scenario: s, executor: http, concurrency: 4, iterations: ${iterations}, onFailure: next-transaction}\n`;
    await writeFile(join(dir, 'load.yaml'), file(['login', 'boom', 'cart'], 3));
    await writeFile(join(dir, 'hang.yaml'), file(['hang'], 1));

    const report = JSON.parse((await miniperf(['run', 'load.yaml', '--json', '--output', 'load', '--step-events', 'events.jsonl'])).stdout);
    assert.deepEqual([report.completed, hits['/login'], hits['/boom'], hits['/cart']], [12, 12, 12, 12]);
    const samples = (await readFile(join(dir, 'load', 'maxoperf-kpis.ldjson'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    const count = (label, outcome) => samples.filter(row => row.label === label && row.outcome === outcome && row.sample_kind === 'transaction').reduce((sum, row) => sum + row.count, 0);
    assert.deepEqual([count('login', 'passed'), count('boom', 'failed_error_code'), count('cart', 'passed')], [12, 12, 12]);
    // The signals of a run: users, bytes, connect time, the cause of a failure, and one event for each step.
    const requests = samples.filter(row => row.sample_kind === 'request' && row.outcome !== 'all');
    assert.ok(requests.every(row => row.concurrency >= 1 && row.concurrency <= 4), JSON.stringify(requests[0]));
    assert.ok(requests.some(row => row.avg_ct > 0), 'the time to connect');
    assert.ok(samples.some(row => row.label === 'login' && row.sample_kind === 'request' && row.bytes > 0 && row.avg_rt > 0));
    const events = (await readFile(join(dir, 'events.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    const ended = state => events.filter(event => event.state === state);
    assert.deepEqual([ended('started').length, ended('passed').length, ended('failed').length], [36, 24, 12]);
    assert.ok(ended('failed').every(event => event.message === 'Status 500'), JSON.stringify(ended('failed')[0]));

    // Windows has no SIGTERM that a program can handle.
    if (windows) return;
    const child = spawn(command, ['run', 'hang.yaml', '--plain', '--output', 'stopped'], {cwd: dir, env: m.env, stdio: 'ignore'});
    const closed = once(child, 'close');
    t.after(() => child.kill('SIGKILL'));
    for (let i = 0; i < 600 && hits['/hang'] !== 4; i++) await new Promise(done => setTimeout(done, 50));
    assert.equal(hits['/hang'], 4);
    child.kill('SIGTERM');
    assert.deepEqual(await closed, [1, null]);
    const verdict = JSON.parse((await miniperf(['inspect', 'stopped'])).stdout).run_verdict;
    assert.deepEqual([verdict.status, verdict.exit_code, verdict.reason], ['interrupted', 1, 'interrupt']);
  });

  // MINIPERF_INSTALL_KEEP=1 leaves the machines of the rows in place for a look at what a failed row did.
  after(() => process.env.MINIPERF_INSTALL_KEEP ? console.log(`Kept ${root}`) : rm(root, {recursive: true, force: true, maxRetries: 10}));
}
