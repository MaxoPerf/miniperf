// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createMonitoringService } from '../dist/services/monitoring.js';
import { commandSource } from '../dist/services/command-source.js';

const posix = { skip: process.platform === 'win32', timeout: 15000 };
const signal = () => AbortSignal.timeout(5000);
const run = (command, field) => commandSource('command', { command, ...(field !== undefined && { field }) })(signal());
const print = (text) => ['/usr/bin/printf', '%s', text];
const node = (code) => [process.execPath, '-e', code];

test('command and SSH monitor configurations are validated before execution', posix, () => {
  const local = { command: print('7') };
  const ssh = { ...local, host: 'localhost', user: 'reader', knownHosts: '/dev/null' };
  for (const command of [
    [],
    'echo 1',
    [1],
    [''],
    ['../probe'],
    ['-v'],
    ['/bin/sh', '-c', 'echo 1'],
    ['echo', 1],
    ['echo', '\0'],
    ['echo', 'x'.repeat(65537)],
  ])
    assert.throws(() => commandSource('command', { command }));
  for (const options of [
    { env: {} },
    { shell: true },
    { cwd: '/' },
    { host: 'example.test' },
    { field: '' },
    { field: '__proto__' },
  ])
    assert.throws(() => commandSource('command', { ...local, ...options }));
  assert.throws(() => commandSource('other', local));
  for (const timeout of [0, NaN, 120001]) assert.throws(() => commandSource('command', local, timeout));
  for (const options of [
    { host: '-oProxyCommand=cat' },
    { host: 'host:22' },
    { host: 'fe80::1%eth0' },
    { port: 0 },
    { port: 65536 },
    { port: 1.5 },
    { user: 'a@b' },
    { user: '-q' },
    { knownHosts: 'relative' },
    { knownHosts: '/a %h' },
    { 'known-hosts': '/x' },
    { identity: '~/.ssh/id' },
    { identity: '/key%h' },
    { command: ['echo', '1'] },
    { strictHostKeyChecking: false },
  ])
    assert.throws(() => commandSource('ssh', { ...ssh, ...options }));
});

test('each poll executes a fresh argument vector with a fixed cwd and minimal environment', posix, async () => {
  const command = node(
    'console.log(JSON.stringify({"queue.lag":process.cwd()==="/"&&!process.env.HOME&&!process.env.SSH_AUTH_SOCK&&!process.env.CMD_SECRET?0:1}))',
  );
  const source = commandSource('command', { command, field: 'queue.lag' });
  // A mutation after approval must not replace the executable or arguments.
  command[2] = 'process.exit(9)';
  process.env.CMD_SECRET = 'private-test-value';
  try {
    assert.equal(await source(signal()), 0);
    assert.equal(await source(signal()), 0);
  } finally {
    delete process.env.CMD_SECRET;
  }
  assert.equal(await run(node('console.error(123);console.log(0)')), 0);
  assert.equal(await run(['printf', '%s', '  -1.25e+2\n']), -125);
  assert.equal(await run(print('{"lag":1.001,"other":"secret"}'), 'lag'), 1.001);
  const hostile = '$(printf wrong) ; $HOME * \' "';
  assert.equal(
    await run([...node('console.log(process.argv[1] === ' + JSON.stringify(hostile) + ' ? 17 : 0)'), hostile]),
    17,
  );
});

test('command failures reject stale or ambiguous values and never leak stdout, stderr or argv', posix, async () => {
  for (const text of ['', ' ', '0x10', '1e1000', 'NaN', '1\n2', '1 seconds', '"7"'])
    await assert.rejects(run(print(text)), /numeric|number|output/i);
  for (const text of ['{}', '[]', '{"lag":null}', '{"lag":"1"}', '{"lag":true}', '{"lag":1e400}', '{"lag":1001,"lag":0}', 'private-test-value'])
    await assert.rejects(run(print(text), 'lag'), (error) => !String(error.stack).includes('private-test-value'));
  for (const [command, expected] of [
    [['/private-test-value'], /start/i],
    [node('console.error("private-test-value");console.log(1);process.exit(2)'), /exit/i],
    [node('process.stdout.write("private-test-value".repeat(9000));setInterval(()=>{},1000)'), /limit/i],
    [node('process.stderr.write("private-test-value".repeat(9000));setInterval(()=>{},1000)'), /limit/i],
    [node('process.stdout.write(Buffer.from([255,49]))'), /numeric|number|output/i],
  ])
    await assert.rejects(
      run(command),
      (error) => expected.test(error.message) && !String(error.stack).includes('private-test-value') && !error.cause,
    );
});

test('cancellation and timeouts stop the process group before the next poll', posix, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cmd-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const marker = join(dir, 'started');
  const command = node(
    `require('node:fs').writeFileSync(${JSON.stringify(marker)},'started');setInterval(()=>{},1000)`,
  );
  const source = commandSource('command', { command });
  const controller = new AbortController();
  await assert.rejects(source(AbortSignal.abort('private-test-value')), /cancel|abort/i);
  assert.equal(existsSync(marker), false);
  const pending = assert.rejects(source(controller.signal), /cancel|abort/i);
  try {
    await until(() => existsSync(marker));
    await assert.rejects(source(signal()), /progress|active|running/i);
  } finally {
    controller.abort('private-test-value');
    await pending;
  }
  const child = node(
    `setTimeout(()=>require('node:fs').writeFileSync(${JSON.stringify(join(dir, 'late'))}, 'late'),900)`,
  );
  const fork = node(
    `require('node:child_process').spawn(...${JSON.stringify([child[0], child.slice(1)])},{stdio:'inherit'})`,
  );
  await assert.rejects(commandSource('command', { command: fork }, 400)(signal()), /timed out|timeout/i);
  await delay(1100);
  assert.equal(existsSync(join(dir, 'late')), false);
  const poll = assert.rejects(source(signal()), /cancel|abort/i);
  await Promise.all([source.close(), source.close(), poll]);
  await assert.rejects(source(signal()), /closed/);
});

async function until(ready) {
  for (let i = 0; i < 200; i++) {
    if (await ready()) return;
    await delay(20);
  }
  assert.fail('Timed out waiting for fixture');
}

test(
  'SSH verifies host keys, authenticates the selected identity, reuses sessions and disconnects',
  {
    timeout: 30000,
    skip: process.platform !== 'linux' || !existsSync('/usr/sbin/sshd'),
  },
  async (t) => {
    // sshd refuses an authorized_keys file below a world-writable ancestor
    // such as /tmp. Keep the fixture under the account home with StrictModes on.
    const dir = await mkdtemp(join(userInfo().homedir, '.mp-cmd-ssh-'));
    const commands = [];
    const sessions = [];
    const savedAgent = process.env.SSH_AUTH_SOCK;
    t.after(async () => {
      if (savedAgent === undefined) delete process.env.SSH_AUTH_SOCK;
      else process.env.SSH_AUTH_SOCK = savedAgent;
      const closed = await Promise.allSettled(sessions.map((source) => source.close()));
      for (const child of commands) {
        if (child.exitCode !== null || child.signalCode !== null) continue;
        const done = once(child, 'close');
        child.kill();
        await done;
      }
      await rm(dir, { recursive: true, force: true });
      for (const result of closed) if (result.status === 'rejected') throw result.reason;
    });
    const host = '127.0.0.1',
      user = userInfo().username;
    const reserved = createServer();
    reserved.listen(0, host);
    await once(reserved, 'listening');
    const port = reserved.address().port;
    await new Promise((resolve) => reserved.close(resolve));
    const key = (name) => {
      const path = join(dir, name);
      execFileSync('/usr/bin/ssh-keygen', ['-q', '-N', '', '-t', 'ed25519', '-f', path], { timeout: 5000 });
      return path;
    };
    const hostKey = key('host'),
      identity = key('reader'),
      wrong = key('invalid');
    const knownHosts = join(dir, 'known_hosts'),
      config = join(dir, 'sshd_config');
    const fingerprint = async (path) => '[' + host + ']:' + port + ' ' + (await readFile(path + '.pub', 'utf8'));
    await writeFile(
      config,
      [
        'ListenAddress ' + host,
        'Port ' + port,
        'PidFile ' + join(dir, 'ssh.pid'),
        'HostKey ' + hostKey,
        'AllowUsers ' + user,
        'AuthenticationMethods publickey',
        'AuthorizedKeysFile ' + identity + '.pub',
        'PasswordAuthentication no',
        'KbdInteractiveAuthentication no',
        'PermitRootLogin prohibit-password',
        'DisableForwarding yes',
        'PermitTTY no',
        'UsePAM no',
        'UseDNS no',
        'LogLevel VERBOSE',
        '',
      ].join('\n'),
    );
    const sshd = spawn('/usr/sbin/sshd', ['-D', '-e', '-f', config], { stdio: ['ignore', 'ignore', 'pipe'] });
    commands.push(sshd);
    let log = '';
    sshd.stderr.on('data', (chunk) => {
      log += chunk;
    });
    await until(() => log.includes('Server listening') || sshd.exitCode !== null);
    assert.match(log, /Server listening/);
    const connect = (changes = {}) => {
      const source = commandSource(
        'ssh',
        {
          host,
          user,
          port,
          identity,
          'known-hosts': knownHosts,
          command: print(JSON.stringify({ lag: 1.001, literal: 'quotes \' " ; $AA' })),
          field: 'lag',
          ...changes,
        },
        4000,
      );
      sessions.push(source);
      return source;
    };
    const read = connect();
    const refused = (error) => /SSH/.test(error.message) && !String(error.stack).includes(dir);
    await assert.rejects(read(signal()), refused);
    await writeFile(knownHosts, '');
    await assert.rejects(read(signal()), refused);
    await writeFile(knownHosts, await fingerprint(wrong));
    await assert.rejects(read(signal()), refused);
    await writeFile(knownHosts, await fingerprint(hostKey));
    await assert.rejects(connect({ identity: wrong })(signal()), refused);
    assert.equal(await read(signal()), 1.001);
    assert.equal(await read(signal()), 1.001);
    assert.equal(log.match(/Accepted publickey/g)?.length, 1);
    await writeFile(knownHosts, await fingerprint(wrong));
    await assert.rejects(read(signal()), refused);
    await writeFile(knownHosts, await fingerprint(hostKey));
    assert.equal(await read(signal()), 1.001);
    assert.equal(log.match(/Accepted publickey/g)?.length, 2);
    await read.close();
    const slow = connect({ command: ['/usr/bin/sleep', '5'] });
    await assert.rejects(slow(AbortSignal.timeout(500)), /cancel|timeout/i);
    await slow.close();
    await assert.rejects(read(signal()), /closed|cancel/i);

    const socket = join(dir, 'agent');
    const agent = spawn('/usr/bin/ssh-agent', ['-D', '-a', socket], { stdio: 'ignore' });
    commands.push(agent);
    await until(() => existsSync(socket));
    process.env.SSH_AUTH_SOCK = socket;
    execFileSync('/usr/bin/ssh-add', [identity], { env: { SSH_AUTH_SOCK: socket }, stdio: 'ignore', timeout: 3000 });
    assert.equal(await connect({ identity: undefined })(signal()), 1.001);
  },
);

test(
  'the monitoring service checks grants before execution and reports a gap between valid readings',
  posix,
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'cmd-periodic-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const marker = join(dir, 'polls');
    const probe = node(`const fs=require('node:fs'),path=${JSON.stringify(marker)};
    fs.appendFileSync(path,'x');
    console.log(JSON.stringify({lag:[999,'private-test-value',1001][fs.statSync(path).size-1]??1001}));`);
    const config = {
      command: [
        {
          label: 'queue',
          metric: 'lag',
          unit: 'milliseconds',
          command: probe,
          field: 'lag',
          interval: '20ms',
          logging: true,
        },
      ],
    };
    const observed = [],
      warnings = [];
    const options = {
      artifactsDir: dir,
      onMonitoring: (row) => observed.push(row.value),
      onMonitoringGap: (label, metric) => observed.push([label, metric]),
      warning: (text) => warnings.push(text),
    };
    assert.throws(() => createMonitoringService(config, options), /allow-monitor command/);
    assert.throws(
      () => createMonitoringService({ ssh: config.command }, { ...options, monitorPermissions: ['command'] }),
      /allow-monitor ssh/,
    );
    const service = createMonitoringService(config, { ...options, monitorPermissions: ['command'] });
    const context = { signal: signal(), reportFailure: assert.fail };
    await service.prepare(context);
    try {
      assert.equal(existsSync(marker), false);
      await service.startup(context);
      await until(() => observed.length >= 3);
    } finally {
      await service.shutdown(context);
    }
    assert.deepEqual(observed.slice(0, 3), [999, ['queue', 'lag'], 1001]);
    const count = observed.length;
    await delay(120);
    assert.equal(observed.length, count);
    assert.equal(warnings.length, 1);
    const saved = await readFile(join(dir, 'monitor-queue-lag.csv'), 'utf8');
    assert.match(saved, /,999,milliseconds/);
    assert.match(saved, /,1001,milliseconds/);
    assert.doesNotMatch(saved + warnings.join(' '), /private-test-value/);
  },
);
