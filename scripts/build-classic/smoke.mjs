// Run a small load test with the built archive through MiniPerf: node smoke.mjs ab|siege|tsung OUTPUT_DIR (build MiniPerf first)
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as tar from 'tar';
import { classicInstalled, classicVersions } from '../../dist/installers/classic.js';

const [tool, out] = process.argv.slice(2);
const archive = readdirSync(out).find(f => f.endsWith(`-${process.platform}-${process.arch}.tar.gz`) && f.startsWith(`${tool}-`));
if (!archive) { console.error(`no ${tool} archive for this system in ${out}`); process.exit(1); }
const dir = mkdtempSync(join(tmpdir(), 'classic smoke ')), tools = join(dir, 'tools');
const home = join(tools, tool, classicVersions[tool]);
mkdirSync(home, { recursive: true });
await tar.x({ file: join(out, archive), cwd: home });
if (!classicInstalled(tool, { MINIPERF_TOOLS_DIR: tools })) { console.error(`${tool} is not where MiniPerf looks for it`); process.exit(1); }
let hits = 0;
const server = createServer((_, res) => { hits++; res.end('ok'); }).listen(0, '127.0.0.1');
await once(server, 'listening');
const load = tool === 'tsung' ? 'concurrency: 2, holdFor: 3s' : 'concurrency: 2, iterations: 5';
writeFileSync(join(dir, 'test.yml'), `execution: [{executor: ${tool}, scenario: s, ${load}}]\nscenarios: {s: {requests: [{url: 'http://127.0.0.1:${server.address().port}/'}]}}\n`);
const cli = fileURLToPath(new URL('../../dist/cli.js', import.meta.url));
const env = { ...process.env, MINIPERF_TOOLS_DIR: tools, MINIPERF_DISABLE_DOWNLOADS: '1' };
for (const key of Object.keys(env)) if (/^MINIPERF_(AB|SIEGE|TSUNG)_/.test(key)) delete env[key];
const child = spawn(process.execPath, [cli, 'test.yml'], { cwd: dir, env, stdio: 'inherit' });
const timer = setTimeout(() => child.kill('SIGKILL'), 120_000);
const [code] = await once(child, 'close');
clearTimeout(timer); server.closeAllConnections(); server.close();
// ab and Siege send an exact count. Tsung starts its users at random moments.
if (code !== 0 || (tool === 'tsung' ? hits < 1 : hits < 10)) {
  for (const f of readdirSync(dir, { recursive: true })) if (/(stdout|stderr|tsung|siege[^/]*)\.log$/.test(f)) console.error(`== ${f}\n${readFileSync(join(dir, f), 'utf8').slice(-3000)}`);
  console.error(`${tool}: exit ${code}, ${hits} requests served`); process.exit(1);
}
console.log(`${tool}: ${hits} requests served`);
