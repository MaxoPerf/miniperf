import { monitorJson, monitorSeries, type MonitorSeries } from './monitor-response.js';
import { isObject } from '../plan.js';
import { spawn } from 'node:child_process';
import { existsSync, lstatSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

const limit = 64 * 1024;
const environment = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const sshClient = '/usr/bin/ssh';

function sshPath(value: unknown): value is string {
  // SSH expands percent tokens and splits whitespace in some path options.
  return (
    typeof value === 'string' &&
    value.length <= 4096 &&
    /^\/[a-zA-Z0-9._+@/-]+$/.test(value) &&
    !value.split('/').includes('..')
  );
}

function argumentsFor(command: unknown, remote: boolean): string[] {
  if (!Array.isArray(command) || !command.length || command.length > 128)
    throw Error('Monitoring command requires an argument array');
  const args = Array.from(command);
  if (
    !args.every((arg) => typeof arg === 'string' && !arg.includes('\0')) ||
    Buffer.byteLength(args.join('\0')) > limit
  )
    throw Error('Invalid monitoring command arguments');
  const executable = args[0];
  if (
    (!sshPath(executable) && (remote || !/^[a-zA-Z0-9_][a-zA-Z0-9_+.-]*$/.test(executable))) ||
    /^(?:sh|bash|dash|ash|zsh|ksh|csh|tcsh|fish|pwsh|powershell)$/i.test(basename(executable))
  )
    throw Error('Use a monitoring executable without a shell');
  return args;
}

function measurement(bytes: Buffer, field?: string, each?: boolean): number | MonitorSeries[] {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim();
    if (each) {
      const row = monitorJson(text);
      const map = field === undefined ? row : isObject(row) && Object.hasOwn(row, field) ? row[field] : undefined;
      if (isObject(map) && Object.values(map).every((value) => typeof value === 'number' && Number.isFinite(value)))
        return monitorSeries(Object.entries(map) as [string, number][]);
    } else if (field === undefined) {
      if (numeric.test(text) && Number.isFinite(Number(text))) return Number(text);
    } else {
      const row = monitorJson(text);
      if (isObject(row) && Object.hasOwn(row, field) && typeof row[field] === 'number' && Number.isFinite(row[field]))
        return row[field];
    }
  } catch {
    /* Parser diagnostics may contain the raw response. */
  }
  throw Error('Monitoring command requires a finite numeric output');
}

// Never include native errors, stdout, stderr, argv or signal reasons in diagnostics.
function execute(
  args: string[],
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  label: string,
  keepInput = false,
): Promise<Buffer> {
  const cancelled = () => new DOMException(label + ' canceled', 'AbortError');
  const failed = () => Error(label + ' failed to start');
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(cancelled());
    let child;
    try {
      const options = { cwd: '/', env, shell: false, detached: true };
      child = keepInput
        ? spawn(args[0], args.slice(1), options)
        : spawn(args[0], args.slice(1), { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch {
      return reject(failed());
    }
    const chunks: Buffer[] = [];
    let size = 0,
      failure: Error | undefined;
    const killGroup = () => {
      if (!child.pid) return;
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') failure ??= Error(label + ' cleanup failed');
      }
    };
    const stop = (error: Error) => {
      failure ??= error;
      killGroup();
      child.stdin?.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
    };
    const cancel = () => stop(cancelled());
    signal.addEventListener('abort', cancel, { once: true });
    for (const pipe of [child.stdout, child.stderr]) {
      pipe.on('error', () => stop(Error(label + ' output unavailable')));
      pipe.on('data', (chunk: Buffer) => {
        if (failure) return;
        size += chunk.length;
        if (size > limit) stop(Error(label + ' output exceeds limit'));
        else if (pipe === child.stdout) chunks.push(chunk);
      });
    }
    child.once('error', () => stop(failed()));
    // A diagnostic must not leave children running or holding our pipes open.
    child.once('exit', killGroup);
    child.once('close', (code) => {
      signal.removeEventListener('abort', cancel);
      if (failure) reject(failure);
      else if (code !== 0) reject(Error(label + ' exited unsuccessfully'));
      else resolve(Buffer.concat(chunks));
    });
  });
}

function hostKeys(config: Record<string, unknown>) {
  if (Object.hasOwn(config, 'known-hosts') && Object.hasOwn(config, 'knownHosts'))
    throw Error('Specify knownHosts only once');
  return config['known-hosts'] ?? config.knownHosts;
}

// Every value reaching ssh argv, its config file or its ProxyJump command is
// restricted to characters without shell, config or percent-token meaning.
function login(host: unknown, port: unknown, user: unknown, knownHosts: unknown, identity: unknown) {
  if (
    typeof host !== 'string' ||
    host.length > 253 ||
    host.includes('%') ||
    (!isIP(host) && !host.split('.').every((part) => /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(part)))
  )
    throw Error('Invalid SSH host');
  if (typeof user !== 'string' || !/^[a-zA-Z_][a-zA-Z0-9_.-]{0,63}$/.test(user)) throw Error('Invalid SSH user');
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid SSH port');
  if (!sshPath(knownHosts) || (identity !== undefined && !sshPath(identity)))
    throw Error('SSH monitoring requires absolute local key paths');
  return { host, port, user, knownHosts, identity: identity as string | undefined };
}

function bastionOf(input: unknown, target: ReturnType<typeof login>) {
  if (input === undefined) return;
  const keys = ['host', 'port', 'user', 'knownHosts', 'known-hosts', 'identity'];
  if (!isObject(input) || Object.keys(input).some((key) => !keys.includes(key)))
    throw Error('Unsupported SSH bastion option');
  return login(
    input.host,
    input.port ?? 22,
    input.user ?? target.user,
    hostKeys(input) ?? target.knownHosts,
    input.identity ?? target.identity,
  );
}

// ssh only forwards -F, never -o, to the ProxyJump process. The bastion's
// strict host checking must therefore live in a private config file.
function bastionConfig(bastion: ReturnType<typeof login>): string {
  return [
    'Host mp-bastion',
    'HostName ' + bastion.host,
    'Port ' + bastion.port,
    'User ' + bastion.user,
    'UserKnownHostsFile ' + bastion.knownHosts,
    ...(bastion.identity
      ? ['IdentityFile ' + bastion.identity, 'IdentitiesOnly yes', 'IdentityAgent none']
      : ['IdentityFile none']),
    'Host *',
    'BatchMode yes',
    'PreferredAuthentications publickey',
    'StrictHostKeyChecking yes',
    'GlobalKnownHostsFile /dev/null',
    'UpdateHostKeys no',
    'VerifyHostKeyDNS no',
    'ForwardAgent no',
    'ServerAliveInterval 5',
    'ServerAliveCountMax 1',
    '',
  ].join('\n');
}

// OpenSSH leaves the ProxyJump process in the group of whichever client opened
// it, so a persisted master would lose its route with the first poll. Hold one
// master in its own group instead. Losing our stdin ends it and its bastion hop.
function jumpMaster(args: string[], env: NodeJS.ProcessEnv, signal: AbortSignal) {
  const child = spawn(sshClient, args, { cwd: '/', env, detached: true, stdio: ['pipe', 'pipe', 'ignore'] });
  let ended = false;
  const stop = () => {
    if (ended) return;
    ended = true;
    try {
      if (child.pid) process.kill(-child.pid, 'SIGKILL');
    } catch {
      /* The group is already gone. */
    }
  };
  child.once('exit', stop);
  child.stdin.on('error', stop);
  const ready = new Promise<void>((resolve, reject) => {
    const failed = () => {
      stop();
      reject(Error('SSH monitoring command exited unsuccessfully'));
    };
    signal.addEventListener('abort', failed, { once: true });
    child.once('error', failed);
    child.once('exit', failed);
    if (signal.aborted) failed();
    child.stdout.once('data', () => {
      signal.removeEventListener('abort', failed);
      resolve();
    });
  });
  child.stdin.write('\n');
  return { ready, stop, alive: () => !ended };
}

function sshSource(config: Record<string, unknown>, command: string[], timeoutMs: number) {
  const target = login(
    config.host,
    config.port === undefined ? 22 : config.port,
    config.user,
    hostKeys(config),
    config.identity,
  );
  const { host, port, user, knownHosts, identity } = target;
  const bastion = bastionOf(config.bastion, target);
  const flags = [
    '-T',
    '-oBatchMode=yes',
    '-oPreferredAuthentications=publickey',
    '-oStrictHostKeyChecking=yes',
    '-oGlobalKnownHostsFile=/dev/null',
    '-oUserKnownHostsFile=' + knownHosts,
    '-oUpdateHostKeys=no',
    '-oVerifyHostKeyDNS=no',
    '-oClearAllForwardings=yes',
    '-oForwardAgent=no',
    '-oControlMaster=' + (bastion ? 'no' : 'auto'),
    '-oControlPersist=' + (bastion ? 'no' : '15s'),
    '-oServerAliveInterval=5',
    '-oServerAliveCountMax=1',
    ...(identity ? ['-oIdentitiesOnly=yes', '-oIdentityAgent=none', '-i', identity] : ['-oIdentityFile=none']),
    '-l',
    user,
    '-p',
    String(port),
  ];
  // timeout gives this invocation its own process group and a hard deadline.
  // Keep the SSH input channel open only for the watcher. EOF means the
  // collector went away, even if the remote diagnostic has no output.
  const watch = `exec 3<&0
    (read -r unused <&3; kill -KILL 0) &
    watcher=$!
    "$@" </dev/null 3<&-
    status=$?
    kill "$watcher" 2>/dev/null
    wait "$watcher" 2>/dev/null
    exit "$status"`;
  // The login shell receives one string. Only the fixed script is code. The
  // diagnostic is supplied as individually quoted positional arguments.
  const quoted = [watch, 'monitor', ...command].map((arg) => "'" + arg.replaceAll("'", "'\\''") + "'").join(' ');
  const remote = `exec /usr/bin/timeout --signal=KILL -- ${timeoutMs / 1000}s /bin/sh -c ${quoted}`;
  let directory: string | undefined,
    credentials: string | undefined,
    master: ReturnType<typeof jumpMaster> | undefined;
  const disconnect = async () => {
    if (!directory) return;
    const dir = directory;
    directory = undefined;
    master?.stop();
    const jumped = !!master;
    master = undefined;
    try {
      // The master can already have exited after its idle deadline.
      const socket = join(dir, 's');
      if (!jumped && existsSync(socket))
        await execute(
          [sshClient, '-F', '/dev/null', '-S', socket, '-O', 'exit', '--', host],
          environment,
          AbortSignal.timeout(1000),
          'SSH monitoring disconnect',
        ).catch(() => {
          if (existsSync(socket)) throw Error('SSH monitoring disconnect failed');
        });
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {
        throw Error('SSH monitoring cleanup failed');
      });
    }
  };
  const read = async (signal: AbortSignal) => {
    const env: NodeJS.ProcessEnv = { ...environment };
    let stamp: string;
    try {
      stamp = (bastion ? [target, bastion] : [target])
        .map(({ knownHosts, identity }) => {
          const auth = identity ?? process.env.SSH_AUTH_SOCK;
          if (!sshPath(auth)) throw Error();
          const pins = lstatSync(knownHosts, { bigint: true }),
            key = lstatSync(auth, { bigint: true });
          if (!pins.isFile() || (identity ? !key.isFile() : !key.isSocket())) throw Error();
          if (!identity) env.SSH_AUTH_SOCK = auth;
          return [auth, pins.ino, pins.ctimeNs, key.ino, key.ctimeNs].join(':');
        })
        .join();
    } catch {
      await disconnect();
      throw Error('SSH monitoring host keys or credentials unavailable');
    }
    if (credentials !== stamp || (master && !master.alive())) await disconnect();
    if (!directory) {
      const prefix = join(tmpdir(), 'mp-');
      if (!sshPath(prefix) || Buffer.byteLength(prefix) > 70)
        throw Error('SSH monitoring requires a short private socket path');
      directory = await mkdtemp(prefix).catch(() => {
        throw Error('SSH monitoring socket unavailable');
      });
      credentials = stamp;
      if (bastion)
        await writeFile(join(directory, 'c'), bastionConfig(bastion), { flag: 'wx', mode: 0o600 }).catch(() => {
          throw Error('SSH monitoring configuration unavailable');
        });
    }
    const route = bastion ? ['-F', join(directory, 'c'), '-oProxyJump=mp-bastion'] : ['-F', '/dev/null'];
    try {
      if (bastion && !master) {
        const control = ['-oControlMaster=yes', '-S', join(directory, 's')];
        // The first value of an ssh option wins, so this precedes the client flags.
        master = jumpMaster([...route, ...control, ...flags, '--', host, 'exec /bin/cat'], env, signal);
        await master.ready;
      }
      return await execute(
        [sshClient, ...route, ...flags, '-S', join(directory, 's'), '--', host, remote],
        env,
        signal,
        'SSH monitoring command',
        true,
      );
    } catch (error) {
      await disconnect();
      throw error;
    }
  };
  return { read, disconnect };
}

/** The host must authorize the complete source before creating this collector. */
export function commandSource(kind: string, config: Record<string, unknown>, timeoutMs = 60000) {
  if (process.platform === 'win32') throw Error('Command monitoring requires POSIX process groups');
  const remote = kind === 'ssh';
  const allowed = [
    'command',
    'field',
    'reducer',
    ...(remote ? ['host', 'port', 'user', 'knownHosts', 'known-hosts', 'identity', 'bastion'] : []),
  ];
  if ((!remote && kind !== 'command') || Object.keys(config).some((key) => !allowed.includes(key)))
    throw Error('Unsupported monitoring command option');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000)
    throw Error('Invalid monitoring command timeout');
  const { field, reducer } = config;
  if (reducer !== undefined && reducer !== 'each') throw Error('Monitoring commands support only reducer each');
  if (
    field !== undefined &&
    (typeof field !== 'string' ||
      !/^[a-zA-Z0-9_.-]{1,128}$/.test(field) ||
      ['__proto__', 'constructor', 'prototype'].includes(field))
  )
    throw Error('Invalid monitoring command field');
  const command = argumentsFor(config.command, remote);
  const ssh = remote ? sshSource(config, command, timeoutMs) : undefined;
  const stop = new AbortController();
  let active: Promise<number | MonitorSeries[]> | undefined;
  const poll = async (signal: AbortSignal) => {
    if (stop.signal.aborted) throw Error('Monitoring command closed');
    if (signal.aborted) throw new DOMException('Monitoring command canceled', 'AbortError');
    if (active) throw Error('Monitoring command already running');
    const deadline = AbortSignal.timeout(timeoutMs);
    const combined = AbortSignal.any([signal, deadline, stop.signal]);
    active = (ssh ? ssh.read(combined) : execute(command, environment, combined, 'Monitoring command')).then((bytes) =>
      measurement(bytes, field, reducer === 'each'),
    );
    try {
      return await active;
    } catch (error) {
      if (deadline.aborted) throw Error('Monitoring command timed out');
      throw error;
    } finally {
      active = undefined;
    }
  };
  let closing: Promise<void> | undefined;
  const close = async () => {
    stop.abort();
    await active?.catch(() => {});
    await ssh?.disconnect();
  };
  poll.close = () => (closing ??= close());
  return poll;
}
