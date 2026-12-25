// Run the built program once against a loopback server: node smoke.mjs ab|siege|tsung OUTPUT_DIR
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const run = promisify(execFile);
const [tool, out] = process.argv.slice(2);
const archive = readdirSync(out).find(f => f.startsWith(`${tool}-`) && !f.includes('-source'));
if (!archive) { console.error(`no ${tool} archive in ${out}`); process.exit(1); }
const dir = mkdtempSync(join(tmpdir(), 'classic-smoke-'));
execFileSync('tar', ['-xzf', join(out, archive), '-C', dir]);
let hits = 0;
const server = createServer((_, res) => { hits++; res.end('ok'); });
await new Promise(r => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/`;
const bin = join(dir, 'bin', tool);
// The server lives in this process, so the program must run without blocking it.
if (tool === 'ab') console.log((await run(bin, ['-n', '20', '-c', '2', url])).stdout.split('\n').filter(l => /Complete|Failed/.test(l)).join('\n'));
else if (tool === 'siege') { // Siege reads a settings file; the executor writes one too.
  writeFileSync(join(dir, 'siegerc'), 'verbose = false\n');
  await run(bin, ['-R', join(dir, 'siegerc'), '--reps=3', '--concurrent=2', '--quiet', url]);
}
else console.log((await run(bin, ['-v'])).stdout.trim()); // Tsung: the full load run is covered by the executor test
server.close();
if (tool !== 'tsung' && hits < 1) { console.error(`${tool} sent no request`); process.exit(1); }
console.log(`${tool}: ${hits} requests served`);
