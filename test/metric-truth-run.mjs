// Runs one case with the command against a local target and reads what the run saved.
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { BODY, DELAY_MS, PATHS, SECRET, fill } from './metric-truth-check.mjs';

const listen = (server) => new Promise((done) => server.listen(0, '127.0.0.1', () => done(`http://127.0.0.1:${server.address().port}`)));
const lines = (dir, stem) => { try { return readdirSync(dir).filter((file) => new RegExp(`^${stem}(\\.\\d+)?\\.ldjson$`).test(file)).sort()
  .flatMap((file) => readFileSync(join(dir, file), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))); } catch { return []; } };
const files = (dir) => { try { return readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
  .map((entry) => { const path = join(entry.parentPath ?? entry.path, entry.name); return [path.slice(dir.length + 1), readFileSync(path)]; }); } catch { return []; } };

const root = new URL('..', import.meta.url).pathname;
let packed;
/** Packs this checkout once per process and returns the cli.js inside the package, with the dependencies of the checkout linked beside it.
 *  MINIPERF_CLI replaces it with another cli.js, for example one that is already built. */
export function packedCli() {
  if (process.env.MINIPERF_CLI) return process.env.MINIPERF_CLI;
  if (packed) return packed;
  const work = mkdtempSync(join(tmpdir(), 'truth-package-'));
  process.on('exit', () => rmSync(work, { recursive: true, force: true }));
  const pack = spawnSync('npm', ['pack', '--ignore-scripts', '--pack-destination', work, '--json'], { cwd: root, encoding: 'utf8' });
  assert.equal(pack.status, 0, pack.stderr);
  const [{ filename }] = JSON.parse(pack.stdout);
  const modules = join(work, 'app/node_modules');
  mkdirSync(join(modules, '@maxoperf'), { recursive: true });
  for (const name of readdirSync(join(root, 'node_modules')))
    if (name !== '@maxoperf' && name !== '.bin') symlinkSync(join(root, 'node_modules', name), join(modules, name));
  symlinkSync(join(root, 'node_modules/@maxoperf/miniperf-sdk'), join(modules, '@maxoperf/miniperf-sdk'));
  const untar = spawnSync('tar', ['-xzf', join(work, filename), '-C', work], { encoding: 'utf8' });
  assert.equal(untar.status, 0, untar.stderr);
  const moved = spawnSync('mv', [join(work, 'package'), join(modules, '@maxoperf/miniperf')], { encoding: 'utf8' });
  assert.equal(moved.status, 0, moved.stderr);
  return (packed = join(modules, '@maxoperf/miniperf', 'dist/cli.js'));
}

/** `profile: false` runs without MINIPERF_RESULT_PROFILE, to prove that local output keeps today's form. */
export async function run({ files: bundleFiles, refuses, closes, criteria = '', env: caseEnv }, { profile = true } = {}) {
  const hits = {};
  const target = createServer((req, res) => {
    const path = new URL(req.url, 'http://target').pathname;
    const [status, body] = BODY[path] ?? (path.startsWith('/secret/') ? [404, '{"error":"secret"}'] : [204, '']);
    hits[path] = (hits[path] ?? 0) + 1;
    req.resume();
    if (refuses) setTimeout(() => target.close(), 1000);
    setTimeout(() => {
      if (path === PATHS.DROP) return req.socket.destroy();
      res.writeHead(status, { 'content-type': path === '/page' ? 'text/html' : 'text/plain', 'content-length': Buffer.byteLength(body) });
      res.end(body, () => closes && req.socket.end());
    }, closes ? 1000 : DELAY_MS);
  });
  const url = await listen(target);
  const work = mkdtempSync(join(tmpdir(), 'truth-'));
  const bundle = join(work, 'bundle'), out = join(bundle, 'out');
  mkdirSync(bundle);
  const settings = 'settings:\n  check-updates: false\n  artifacts-dir: out\n';
  for (const [file, text] of Object.entries(bundleFiles))
    writeFileSync(join(bundle, file), fill(file === 'execution.yaml' ? settings + text + criteria : text, url));
  const env = { ...process.env, HOME: work, SHOP_TOKEN: SECRET, SHOP_PAGE: '1', SHOP_SITE: url, ...caseEnv,
    ...(profile ? { MINIPERF_RESULT_PROFILE: 'platform', MINIPERF_REDACT_ENV: 'SHOP_TOKEN' } : {}) };
  if (!profile) { delete env.MINIPERF_RESULT_PROFILE; delete env.MINIPERF_REDACT_ENV; }
  // The test tools of the machine, under the names the engines read.
  for (const [name, from] of Object.entries({ MINIPERF_PYTEST_PATH: 'MINIPERF_TEST_PYTEST', MINIPERF_MOCHA_PATH: 'MINIPERF_TEST_MOCHA', MINIPERF_NEWMAN_PATH: 'MINIPERF_TEST_NEWMAN', MINIPERF_ROBOT_PATH: 'MINIPERF_TEST_ROBOT' }))
    if (!env[name] && env[from]) env[name] = env[from];
  // The run gets a new home, so Playwright needs the browsers of the old one.
  env.PLAYWRIGHT_BROWSERS_PATH ??= join(homedir(), '.cache/ms-playwright');
  const jar = env.MINIPERF_TEST_JUNIT_JAR ? ['-o', `modules.junit.consoleJar=${env.MINIPERF_TEST_JUNIT_JAR}`] : [];
  const done = await new Promise((finish) => execFile(process.execPath, [packedCli(), '-n', 'execution.yaml', ...jar],
    { cwd: bundle, env, timeout: 150_000, maxBuffer: 1 << 26 }, (error, stdout, stderr) => finish({ exitCode: error ? (error.code ?? 1) : 0, output: stdout + stderr })));
  let verdicts;
  try { verdicts = readFileSync(join(bundle, 'criteria.xml'), 'utf8').split('<testcase').slice(1).map((text) => text.includes('criteria triggered')); } catch { /* No criteria. */ }
  const saved = { ...done, hits, url, verdicts, kpis: lines(out, 'maxoperf-kpis'), errors: lines(out, 'maxoperf-errors'), files: files(out) };
  const ruleFile = saved.files.find(([name]) => /^miniperf-criteria(\.\d+)?\.json$/.test(name));
  saved.rules = ruleFile && JSON.parse(ruleFile[1].toString()).criteria;
  rmSync(work, { recursive: true, force: true });
  target.closeAllConnections();
  target.close();
  return saved;
}
