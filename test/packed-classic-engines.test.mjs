// tier: e2e
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { summarizeKpiRows } from '../dist/kpi-rows.js';
import { installPackedCli, startLoggingServer } from './support/packed-cli.mjs';

const env = process.env;
const engines = {
  ab: { path: env.MINIPERF_AB_PATH, tool: 'MINIPERF_AB_PATH', load: { concurrency: 1, iterations: 3 }, exact: 3 },
  tsung: { path: env.MINIPERF_TSUNG_PATH, tool: 'MINIPERF_TSUNG_PATH', load: { concurrency: 2, 'hold-for': '3s' } },
  siege: { path: env.MINIPERF_SIEGE_PATH, tool: 'MINIPERF_SIEGE_PATH', load: { concurrency: 1, iterations: 3 }, exact: 3 },
  // Gatling also needs its project, its Maven repository and its Java. The command is started with a clean environment, so they are passed on.
  gatling: { path: env.MINIPERF_GATLING_PATH, tool: 'MINIPERF_GATLING_PATH', load: {}, needs: 'MINIPERF_GATLING_PROJECT',
    env: Object.fromEntries(Object.entries(env).filter(([key]) => key.startsWith('MINIPERF_GATLING_'))) },
};
const skipped = (engine) => !engine.path ? `${engine.tool} is not set` : engine.needs && !env[engine.needs] && `${engine.needs} is not set`;
let cli;
after(() => cli?.remove());

// Runs the installed command against a local server and reads the saved result rows.
async function run(name, load, criteria, status) {
  cli ??= await installPackedCli();
  const server = await startLoggingServer(() => ({ status, body: 'okay' }));
  try {
    const dir = await mkdtemp(join(cli.root, 'classic-'));
    const out = join(dir, 'results');
    const config = join(dir, 'test.yml');
    await writeFile(config, JSON.stringify({
      settings: { 'artifacts-dir': out },
      execution: [{ executor: name, scenario: 's', ...load }],
      scenarios: { s: { requests: [server.url + '/item'] } },
      reporting: criteria ? [{ module: 'passfail', criteria }] : [],
    }));
    let exit = 0;
    try {
      await cli.run(['-n', config], {
        cwd: dir,
        env: { MINIPERF_RESULT_PROFILE: 'platform', ...engines[name].env, [engines[name].tool]: engines[name].path },
      });
    } catch (error) { exit = error.code; }
    const files = (await readdir(out, { recursive: true })).filter((f) => /maxoperf-kpis\..*ldjson$/.test(f));
    const rows = (await Promise.all(files.map(async (f) => (await readFile(join(out, f), 'utf8')).trim().split('\n').map(JSON.parse)))).flat();
    return { exit, rows, seen: server.log().length };
  } finally { server.close(); }
}

for (const [name, engine] of Object.entries(engines)) {
  // feature: executors/ab executors/tsung executors/siege executors/gatling
  test(`${name}: saved results equal what the server saw`, { skip: skipped(engine), timeout: 120000 }, async () => {
    const { exit, rows, seen } = await run(name, engine.load, undefined, 200);
    assert.equal(exit, 0);
    assert.ok(seen > 0);
    const total = summarizeKpiRows(rows, {});
    assert.equal(total.count, seen);
    if (engine.exact) assert.equal(seen, engine.exact);
  });

  // feature: executors/ab executors/tsung executors/siege executors/gatling
  test(`${name}: failing responses and a failing rule decide the exit code`, { skip: skipped(engine), timeout: 120000 }, async () => {
    const { exit, rows, seen } = await run(name, engine.load, ['fail>0, continue as failed'], 503);
    assert.notEqual(exit, 0);
    assert.equal(summarizeKpiRows(rows, { outcome: 'failed_error_code' }).count, seen);
  });
}
