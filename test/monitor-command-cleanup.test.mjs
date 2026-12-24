// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { commandSource } from '../dist/services/command-source.js';

async function until(condition) {
  for (let i = 0; i < 250; i++) {
    if (await condition()) return;
    await delay(20);
  }
  assert.fail('Timed out waiting for command monitor fixture');
}

async function loopback(t, dir) {
  const host = '127.0.0.1';
  const user = userInfo().username;
  const reservation = createServer().listen(0, host);
  await once(reservation, 'listening');
  const { port } = reservation.address();
  await new Promise((resolve) => reservation.close(resolve));
  function key(name) {
    const file = join(dir, name);
    execFileSync('/usr/bin/ssh-keygen', ['-q', '-N', '', '-t', 'ed25519', '-f', file], { timeout: 5000 });
    return file;
  }
  const serverKey = key('host');
  const identity = key('identity');
  const knownHosts = join(dir, 'known_hosts');
  await writeFile(knownHosts, '[' + host + ']:' + port + ' ' + await readFile(serverKey + '.pub', 'utf8'));
  const config = join(dir, 'sshd_config');
  await writeFile(config, [
    'ListenAddress ' + host, 'Port ' + port, 'PidFile ' + join(dir, 'pid'),
    'HostKey ' + serverKey, 'AllowUsers ' + user, 'AuthenticationMethods publickey',
    'AuthorizedKeysFile ' + identity + '.pub', 'PasswordAuthentication no',
    'KbdInteractiveAuthentication no', 'PermitRootLogin prohibit-password',
    'DisableForwarding yes', 'PermitTTY no', 'UsePAM no', 'UseDNS no', '',
  ].join('\n'));
  const daemon = spawn('/usr/sbin/sshd', ['-D', '-e', '-f', config], { stdio: ['ignore', 'ignore', 'pipe'] });
  t.after(async () => {
    if (daemon.exitCode !== null || daemon.signalCode !== null) return;
    const done = once(daemon, 'close');
    daemon.kill();
    await done;
  });
  let log = '';
  daemon.stderr.on('data', (chunk) => { log += chunk; });
  await until(() => log.includes('Server listening') || daemon.exitCode !== null);
  assert.match(log, /Server listening/);
  return { host, user, port, identity, knownHosts };
}

test('disconnected SSH diagnostics stop their remote descendants before the original timeout', {
  skip: process.platform !== 'linux' || !existsSync('/usr/sbin/sshd'),
  timeout: 20000,
}, async (t) => {
  const dir = await mkdtemp(join(userInfo().homedir, '.mp-ssh-cleanup-'));
  try {
    const settings = await loopback(t, dir);
    const mode = join(dir, 'mode');
    const child = `const fs = require('node:fs');
      const marker = process.argv[1];
      fs.writeFileSync(marker + '.tmp', String(process.pid));
      fs.renameSync(marker + '.tmp', marker);
      setTimeout(() => fs.writeFileSync(marker + '.late', 'still running'), 1500);
      if (marker.endsWith('overflow')) process.stdout.write('private-test-value'.repeat(5000));`;
    const command = [process.execPath, '-e', `
      const fs = require('node:fs');
      if (fs.readFileSync(0).length !== 0 || process.argv[2] !== "a'b $HOME ; *") process.exit(1);
      const marker = fs.readFileSync(process.argv[1], 'utf8');
      if (!marker) console.log(7);
      else require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(child)}, marker], {stdio:'inherit'});
    `, mode, "a'b $HOME ; *"];
    const poll = commandSource('ssh', { ...settings, command }, 8000);
    try {
      for (const reason of ['abort', 'overflow', 'close']) {
        // Begin on a reused connection, then reconnect after each aborted sample.
        await writeFile(mode, '');
        assert.equal(await poll(t.signal), 7);
        const marker = join(dir, reason);
        await writeFile(mode, marker);
        if (reason === 'overflow') {
          await assert.rejects(poll(t.signal), { message: 'SSH monitoring command output exceeds limit' });
        } else {
          const controller = new AbortController();
          const pending = assert.rejects(poll(controller.signal), { name: 'AbortError' });
          try {
            await until(() => existsSync(marker));
          } finally {
            if (reason === 'close') await poll.close();
            else controller.abort('private-test-value');
            await pending;
          }
        }
        // A stopped process can await reaping by the test container's PID 1.
        const pid = await readFile(marker, 'utf8');
        assert.match(pid, /^\d+$/);
        await until(async () => {
          try {
            return /\) Z /.test(await readFile('/proc/' + pid + '/stat', 'utf8'));
          } catch (error) {
            if (error.code === 'ENOENT') return true;
            throw error;
          }
        });
        assert.equal(existsSync(marker + '.late'), false, 'remote child outlived ' + reason);
      }
    } finally {
      await poll.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
