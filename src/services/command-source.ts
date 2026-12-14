import { monitorJson } from './monitor-response.js';
import { isObject } from '../plan.js';
import { spawn } from 'node:child_process';
import { existsSync, lstatSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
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

function measurement(bytes: Buffer, field?: string): number {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim();
    if (field === undefined) {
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

function sshSource(config: Record<string, unknown>, command: string[], timeoutMs: number) {
  const { host, user, identity } = config;
  if (Object.hasOwn(config, 'known-hosts') && Object.hasOwn(config, 'knownHosts'))
    throw Error('Specify knownHosts only once');
  const knownHosts = config['known-hosts'] ?? config.knownHosts;
  const port = config.port === undefined ? 22 : config.port;
  if (
    typeof host !== 'string' ||
    host.length > 253 ||
    host.includes('%') ||
    (!isIP(host) && !host.split('.').every((part) => /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(part))) ||
    typeof user !== 'string' ||
    !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,63}$/.test(user) ||
    typeof port !== 'number' ||
    !Number.isSafeInteger(port) ||
    port < 1 ||
    port > 65535
  )
    throw Error('Invalid SSH monitoring destination');
  if (!sshPath(knownHosts) || (identity !== undefined && !sshPath(identity)))
    throw Error('SSH monitoring requires absolute local key paths');
  const flags = [
    '-F',
    '/dev/null',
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
    '-oControlMaster=auto',
    '-oControlPersist=15s',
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
  let directory: string | undefined, credentials: string | undefined;
  const disconnect = async () => {
    if (!directory) return;
    const dir = directory;
    directory = undefined;
    try {
      // The master can already have exited after its idle deadline.
      const socket = join(dir, 's');
      if (existsSync(socket))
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
    const auth = identity ?? process.env.SSH_AUTH_SOCK;
    let stamp: string;
    try {
      if (!sshPath(auth)) throw Error();
      const pins = lstatSync(knownHosts, { bigint: true }),
        key = lstatSync(auth, { bigint: true });
      if (!pins.isFile() || (identity ? !key.isFile() : !key.isSocket())) throw Error();
      stamp = [auth, pins.ino, pins.ctimeNs, key.ino, key.ctimeNs].join(':');
      if (!identity) env.SSH_AUTH_SOCK = auth;
    } catch {
      await disconnect();
      throw Error('SSH monitoring host keys or credentials unavailable');
    }
    if (credentials !== stamp) await disconnect();
    if (!directory) {
      const prefix = join(tmpdir(), 'mp-');
      if (!sshPath(prefix) || Buffer.byteLength(prefix) > 70)
        throw Error('SSH monitoring requires a short private socket path');
      directory = await mkdtemp(prefix).catch(() => {
        throw Error('SSH monitoring socket unavailable');
      });
      credentials = stamp;
    }
    try {
      return await execute(
        [sshClient, ...flags, '-S', join(directory, 's'), '--', host, remote],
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
    ...(remote ? ['host', 'port', 'user', 'knownHosts', 'known-hosts', 'identity'] : []),
  ];
  if ((!remote && kind !== 'command') || Object.keys(config).some((key) => !allowed.includes(key)))
    throw Error('Unsupported monitoring command option');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000)
    throw Error('Invalid monitoring command timeout');
  const { field } = config;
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
  let active: Promise<number> | undefined;
  const poll = async (signal: AbortSignal) => {
    if (stop.signal.aborted) throw Error('Monitoring command closed');
    if (signal.aborted) throw new DOMException('Monitoring command canceled', 'AbortError');
    if (active) throw Error('Monitoring command already running');
    const deadline = AbortSignal.timeout(timeoutMs);
    const combined = AbortSignal.any([signal, deadline, stop.signal]);
    active = (ssh ? ssh.read(combined) : execute(command, environment, combined, 'Monitoring command')).then((bytes) =>
      measurement(bytes, field),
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
