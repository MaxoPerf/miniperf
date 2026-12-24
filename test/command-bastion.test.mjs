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

const host = '127.0.0.1';
const user = userInfo().username;

test(
  'SSH through a bastion checks both host keys and both identities',
  { timeout: 30000, skip: process.platform !== 'linux' || !existsSync('/usr/sbin/sshd') },
  async (t) => {
    // StrictModes refuses keys below a world-writable ancestor such as /tmp.
    const dir = await mkdtemp(join(userInfo().homedir, '.mp-jump-'));
    const daemons = [];
    const sources = [];
    t.after(async () => {
      await Promise.allSettled(sources.map((source) => source.close()));
      for (const { child } of daemons) {
        if (child.exitCode !== null) continue;
        const done = once(child, 'close');
        child.kill();
        await done;
      }
      await rm(dir, { recursive: true, force: true });
    });
    const key = (name) => {
      const path = join(dir, name);
      execFileSync('/usr/bin/ssh-keygen', ['-q', '-N', '', '-t', 'ed25519', '-f', path], { timeout: 5000 });
      return path;
    };
    async function sshd(name, identity, extra) {
      const reserved = createServer();
      reserved.listen(0, host);
      await once(reserved, 'listening');
      const port = reserved.address().port;
      await new Promise((done) => reserved.close(done));
      const hostKey = key(name + '-host');
      const config = join(dir, name + '.conf');
      await writeFile(
        config,
        [
          'ListenAddress ' + host,
          'Port ' + port,
          'PidFile ' + join(dir, name + '.pid'),
          'HostKey ' + hostKey,
          'AllowUsers ' + user,
          'AuthenticationMethods publickey',
          'AuthorizedKeysFile ' + identity + '.pub',
          'PasswordAuthentication no',
          'PermitRootLogin prohibit-password',
          'PermitTTY no',
          'UsePAM no',
          'UseDNS no',
          'LogLevel VERBOSE',
          ...extra,
          '',
        ].join('\n'),
      );
      const daemon = { port, log: '', child: spawn('/usr/sbin/sshd', ['-D', '-e', '-f', config]) };
      daemons.push(daemon);
      daemon.child.stderr.on('data', (chunk) => (daemon.log += chunk));
      for (let i = 0; i < 200 && !daemon.log.includes('Server listening'); i++) await delay(20);
      assert.match(daemon.log, /Server listening/);
      daemon.known = '[' + host + ']:' + port + ' ' + (await readFile(hostKey + '.pub', 'utf8'));
      return daemon;
    }
    const identity = key('reader'),
      jump = key('jump'),
      wrong = key('wrong');
    const target = await sshd('target', identity, ['DisableForwarding yes']);
    const bastion = await sshd('bastion', jump, ['AllowTcpForwarding local']);
    const known = join(dir, 'target_hosts'),
      jumpKnown = join(dir, 'bastion_hosts');
    await writeFile(known, target.known);
    await writeFile(jumpKnown, '');
    const connect = (changes = {}, targetChanges = {}) => {
      const source = commandSource(
        'ssh',
        {
          host,
          port: target.port,
          user,
          identity,
          knownHosts: known,
          command: ['/usr/bin/printf', '%s', '42'],
          bastion: { host, port: bastion.port, identity: jump, 'known-hosts': jumpKnown, ...changes },
          ...targetChanges,
        },
        8000,
      );
      sources.push(source);
      return source;
    };
    const poll = (source) => source(AbortSignal.timeout(8000));
    const refused = (error) => /^SSH monitoring/.test(error.message) && !String(error.stack).includes(dir);
    // An unknown bastion is refused even though the target is pinned.
    await assert.rejects(poll(connect()), refused);
    assert.doesNotMatch(target.log, /Accepted publickey/);
    await writeFile(jumpKnown, bastion.known.replace(/ssh-ed25519 .*/s, (await readFile(wrong + '.pub', 'utf8'))));
    await assert.rejects(poll(connect()), refused);
    await writeFile(jumpKnown, bastion.known);
    await assert.rejects(poll(connect({ identity: wrong })), refused);
    await writeFile(join(dir, 'empty'), '');
    await assert.rejects(poll(connect({}, { knownHosts: join(dir, 'empty') })), refused);
    assert.doesNotMatch(target.log, /Accepted publickey/);
    const read = connect();
    assert.equal(await poll(read), 42);
    assert.equal(await poll(read), 42);
    assert.equal(target.log.match(/Accepted publickey/g).length, 1);
    assert.match(bastion.log, /Accepted publickey/);
    await read.close();

    for (const invalid of [
      { host: 'a;touch x' },
      { host: '-oProxyCommand=x' },
      { user: 'a b' },
      { identity: '/k $(id)' },
      { knownHosts: '/k\nProxyCommand x' },
      { proxyCommand: 'x' },
    ])
      assert.throws(() => connect({ 'known-hosts': undefined, ...invalid }), /SSH|knownHosts/);
  },
);
