// tier: e2e
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectServer } from '../scripts/agent-tools.mjs';
import { monitorSourceRegistry, replayMonitoring } from '../dist/index.js';

const cli = new URL('../dist/cli.js', import.meta.url).pathname;
const miniperf = (cwd, ...args) =>
  new Promise((resolve) =>
    execFile(process.execPath, [cli, ...args], { cwd }, (error, stdout) => resolve({ code: error?.code ?? 0, stdout })),
  );

test('CLI, SDK and MCP agree on one monitor recording', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'monitor-surfaces-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sample = (metric, value) => ({ service: 0, sample: { source: 'queue', metric, ts: 2, value, unit: 'milliseconds' } });
  await writeFile(
    join(root, 'monitor-replay.json'),
    JSON.stringify({
      version: 1,
      endMs: 2000,
      services: [{ module: 'monitoring', criteria: [{ source: 'queue', metric: 'lag', above: '1s' }, { source: 'queue', metric: 'soft', above: 1, policy: 'warn' }, { source: 'queue', metric: 'gone', above: 1 }] }],
      events: [sample('lag', 1001), sample('soft', 2)],
    }),
  );
  const sdk = await replayMonitoring(join(root, 'monitor-replay.json'));
  const command = await miniperf(root, 'monitor', 'replay', 'monitor-replay.json');
  assert.equal(command.code, sdk.exitCode);
  assert.deepEqual(JSON.parse(command.stdout), sdk);
  await inspectServer(root, [], async (client) => {
    const reply = await client.callTool({ name: 'monitor_replay', arguments: { path: 'monitor-replay.json' } });
    assert.deepEqual(JSON.parse(reply.content[0].text), {
      exitCode: sdk.exitCode,
      observations: sdk.observations,
      gaps: sdk.gaps,
      checks: sdk.checks.length,
      failed: sdk.checks.filter((c) => c.triggered && c.fail).length,
      warnings: sdk.checks.filter((c) => c.triggered && !c.fail).length,
      unavailable: sdk.checks.filter((c) => c.unavailable).length,
    });
  });
  const listed = await miniperf(root, 'monitor', 'sources');
  assert.deepEqual(JSON.parse(listed.stdout), await monitorSourceRegistry(root));
});

// The interactive terminal needs a real PTY, which Node cannot open by itself.
const pty = `import os,pty,re,select,sys,time
pid,fd=pty.fork()
if pid==0: os.execv(sys.argv[1],sys.argv[1:])
data=b'';sent=False;deadline=time.monotonic()+40
while time.monotonic()<deadline:
 if select.select([fd],[],[],0.1)[0]:
  try:chunk=os.read(fd,65536)
  except OSError:break
  if not chunk:break
  data+=chunk
  plain=re.sub(rb'\\x1b\\[[0-9;?]*[a-zA-Z]',b'',data)
  if not sent and b'q exit' in plain and b'observed 1001' in plain:os.write(fd,b'q');sent=True
else:os.kill(pid,9)
code=os.waitstatus_to_exitcode(os.waitpid(pid,0)[1])
sys.stdout.buffer.write(data);sys.exit(code if code>=0 else 99)`;

test('the interactive terminal shows the breach and ends with exit 3', { skip: process.platform !== 'linux' }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'monitor-terminal-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'input.jtl'), 'timeStamp,elapsed,label,responseCode,success\n' + Date.now() + ',25,home,200,true\n');
  await writeFile(
    join(root, 'run.yaml'),
    JSON.stringify({
      services: [{ module: 'monitoring', command: [{ label: 'queue', metric: 'lag', unit: 'milliseconds', interval: '50ms', command: ['/bin/echo', '1001'] }], criteria: [{ source: 'queue', metric: 'lag', above: '1s' }] }],
      execution: [{ executor: 'external-results-loader', dataFile: 'input.jtl' }],
    }),
  );
  const { code, output } = await new Promise((resolve) =>
    execFile(
      'python3',
      ['-I', '-c', pty, process.execPath, cli, '-n', '--allow-monitor', 'command', '-o', 'settings.artifactsDir=out', 'run.yaml'],
      { cwd: root, timeout: 60000, env: { PATH: process.env.PATH, HOME: root, TMPDIR: root, TERM: 'xterm' } },
      (error, stdout) => resolve({ code: error?.code ?? 0, output: stdout.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '') }),
    ),
  );
  assert.equal(code, 3, output.slice(-2000));
  assert.match(output, /q exit/);
  assert.match(output, /Monitor queue\.lag > 1s: observed 1001 milliseconds/);
  assert.match(output, /FAILED {2}exit code 3/);
});
