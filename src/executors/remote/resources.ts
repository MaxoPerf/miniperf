import { lstat, open, opendir, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { basename, dirname, isAbsolute, join, normalize, posix, relative, resolve, sep } from 'node:path';
import { MAX_FILE } from './bridge.js';

export const reserved = new Set([
  'run.sh',
  '.miniperf-lease',
  '.miniperf-launch',
  'run.pid',
  'kpi.jtl',
  'report.xml',
  'report.json',
  'TEST-junit-jupiter.xml',
  'exit.status',
  'miniperf_cases.py',
  'miniperf_cases.cjs',
  'cases.ndjson',
]);
export function relativeResource(file: string) {
  return (
    file !== '.' &&
    !!file &&
    !isAbsolute(file) &&
    !file.split('/').includes('..') &&
    normalize(file) === file &&
    !/[\x00-\x1f\x7f\\]/.test(file)
  );
}

export async function uploadResources(
  project: string,
  script: string,
  files: string[],
  id: string,
  signal: AbortSignal,
  mkdir: (path: string) => Promise<void>,
  upload: (path: string, data: Buffer) => Promise<void>,
  outputs: ReadonlySet<string> = reserved,
) {
  let scriptName = basename(script);
  if (!relativeResource(scriptName) || outputs.has(scriptName)) throw new Error('Invalid or reserved script name');
  // The declared helper paths are project-relative. Keep the spec and its
  // adjacent configs alongside those helpers without uploading the whole suite.
  if (id === 'remote-playwright' && (await lstat(script)).isFile()) {
    const path = relative(project, script).split(sep).join('/');
    if (relativeResource(path)) scriptName = path;
  }
  const root = await realpath(project);
  const paths = new Map<string, string>();
  let total = 0;
  async function visit(file: string, name: string, resource: boolean, depth = 0): Promise<boolean> {
    signal.throwIfAborted();
    if (depth > 32 || paths.size >= 4096) throw new Error('Remote resource tree exceeds limit');
    if (!relativeResource(name) || outputs.has(name.split('/')[0]))
      throw new Error('Invalid or reserved remote resource path');
    const stat = await lstat(file);
    if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory()))
      throw new Error('Remote resource must be a regular file or directory');
    // The script is confined like every other resource: `../..` or an absolute path must not reach the worker.
    const inside = relative(root, await realpath(file));
    if (inside.split(sep)[0] === '..' || isAbsolute(inside)) throw new Error(resource ? 'Remote resource outside project' : 'Remote script outside project');
    if (paths.has(name)) {
      if (paths.get(name) !== file) throw new Error('Conflicting remote resource path');
      return stat.isDirectory();
    }
    paths.set(name, file);
    if (stat.isDirectory()) {
      if (name === scriptName && id === 'remote-jmeter') throw new Error('Remote JMeter requires a JMX file');
      await mkdir(name);
      const dir = await opendir(file);
      for await (const entry of dir) await visit(join(file, entry.name), name + '/' + entry.name, resource, depth + 1);
    } else {
      if (stat.size > MAX_FILE || (total += stat.size) > 64 * 1024 * 1024)
        throw new Error('Remote resource exceeds upload limit');
      if (dirname(name) !== '.') await mkdir(dirname(name));
      const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const bytes = await handle.readFile();
        if (bytes.length !== stat.size) throw new Error('Remote resource changed during upload');
        await upload(name, bytes);
      } finally {
        await handle.close();
      }
    }
    return stat.isDirectory();
  }
  const directory = await visit(script, scriptName, false);
  for (const file of files) await visit(resolve(project, file), file, true);
  if (id === 'remote-playwright' && !directory) {
    for (const name of ['playwright.config.ts', 'playwright.config.js']) {
      const config = join(dirname(script), name);
      const found = await lstat(config).catch((e) => {
        if (e.code !== 'ENOENT') throw e;
      });
      if (found) await visit(config, posix.join(posix.dirname(scriptName), name), false);
    }
  }
  return { directory, scriptName };
}
