import { execFile } from 'node:child_process';
import { readdir, rename, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';

const invoke = promisify(execFile);

export function jdkTool(java: string, cwd: string, tool: 'javac' | 'jar') {
  if (java === basename(java)) return tool;
  return resolve(cwd, dirname(java), process.platform === 'win32' ? tool + '.exe' : tool);
}

// A helper on the parent class loader would silently replace a test with
// the same binary name. Check the actual class outputs, not source names.
export async function checkJavaHelper(root: string, name: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const entry = name.replaceAll('.', '/') + '.class';
  const collision = () =>
    Error('Rename ' + name + ' in your suite. It conflicts with the MiniPerf Java runner.');
  if ((await stat(root)).isDirectory()) {
    const file = await stat(join(root, entry)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (file?.isFile()) throw collision();
    return;
  }
  if (!root.endsWith('.jar')) return;
  const { open } = await import('yauzl');
  await new Promise<void>((resolve, reject) => {
    open(root, { lazyEntries: true }, (error, zip) => {
      if (error || !zip) return reject(error ?? Error('Cannot open Java archive'));
      zip.once('error', reject);
      zip.once('end', resolve);
      zip.on('entry', (item) => {
        if (signal.aborted || item.fileName.replace(/^META-INF\/versions\/\d+\//, '') === entry) {
          zip.close();
          reject(signal.aborted ? signal.reason : collision());
        } else zip.readEntry();
      });
      zip.readEntry();
    });
  });
}

// Callers create classes exclusively under the per-run temporary directory.
// Never reuse a previous suite based on the presence of its archive alone.
export function javaArchive(dir: string, settings: Record<string, unknown>) {
  function component(key: string, fallback: string) {
    const value = settings[key] === undefined ? fallback : settings[key];
    if (
      typeof value !== 'string' ||
      !/^[a-z0-9_][a-z0-9_. -]{0,127}$/i.test(value) ||
      /[. ]$/.test(value) ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?: *\.|$)/i.test(value)
    )
      throw Error('Invalid Java ' + key);
    return value;
  }
  const folder = component('working-dir', 'classes');
  const name = component('jar-name', 'compiled.jar');
  if (!name.endsWith('.jar')) throw Error('Invalid Java jar-name');
  if (/^(?:runner|junit|MiniPerfJUnit\.java|SuiteRunner\.java|testng-results\.tsv)$/i.test(folder))
    throw Error('Invalid Java working-dir');
  const classes = join(dir, folder);
  const archive = join(classes, name);
  return {
    classes,
    async pack(java: string, cwd: string, signal: AbortSignal) {
      signal.throwIfAborted();
      const tool = jdkTool(java, cwd, 'jar');
      const entries = await readdir(classes, { withFileTypes: true });
      const top = entries
        .filter((e) => e.isFile() && e.name.endsWith('.class'))
        .map((e) => e.name)
        .sort();
      const stage = join(dir, '.suite.jar');
      try {
        await invoke(tool, ['cf', stage, ...(top.length ? top : ['.'])], {
          cwd: classes,
          signal,
          timeout: 120000,
          maxBuffer: 1024 * 1024,
        });
        signal.throwIfAborted();
        await rename(stage, archive);
      } catch (error) {
        signal.throwIfAborted();
        throw Error(
          (error as NodeJS.ErrnoException).code === 'ENOENT'
            ? 'Java compilation requires the JDK jar tool'
            : 'Java suite packaging failed',
        );
      }
      // The compatibility archive selects top-level classes when present.
      // Keep package-qualified tests discoverable even in a mixed tree.
      return top.length && entries.some((e) => e.isDirectory()) ? [archive, classes] : [archive];
    },
  };
}
