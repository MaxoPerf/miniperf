import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { functionalCommand } from '../../prerequisites/functional.js';

export const isolationReporter = fileURLToPath(
  new URL('./playwright-isolation-reporter.js', import.meta.url),
);
export interface PlaywrightCase {
  id: string;
  file: string;
  line: number;
  column: number;
}
export function caseFilePattern(file: string): string {
  return '^' + literalPattern(file) + '$';
}
/** Playwright reads a path on its command line as a regular expression: `D:\\a` and `(app)/page.spec.ts` match nothing as they are. */
export function literalPattern(path: string): string {
  return path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
export async function discoverPlaywright(
  command: string,
  cwd: string,
  script: string,
  signal: AbortSignal,
): Promise<PlaywrightCase[]> {
  const file = resolve(cwd, script);
  if (!(await stat(file)).isFile()) throw new Error('Isolated Playwright requires a single test file');
  const dir = await mkdtemp(join(tmpdir(), 'miniperf-pw-collect-'));
  try {
    const manifest = join(dir, 'cases.json');
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(30000)]);
    deadline.throwIfAborted();
    const { file: program, args } = functionalCommand('playwright', command, ['test', caseFilePattern(file), '--list', '--reporter', isolationReporter]);
    const child = spawn(program, args, {
      cwd,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, MINIPERF_PLAYWRIGHT_DISCOVERY: manifest },
    });
    let diagnostics = '';
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (chunk) => {
        diagnostics = (diagnostics + String(chunk)).slice(-8192);
      });
    const cancel = () => {
      if (!child.pid) return;
      try {
        if (process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      }
    };
    deadline.addEventListener('abort', cancel, { once: true });
    try {
      const code = await new Promise<number | null>((complete, reject) => {
        child.once('error', reject);
        child.once('close', complete);
        if (deadline.aborted) cancel();
      });
      deadline.throwIfAborted();
      if (code !== 0) throw new Error(`Playwright discovery exited ${code}: ${diagnostics.trim()}`);
    } finally {
      deadline.removeEventListener('abort', cancel);
    }
    if ((await stat(manifest)).size > 16 * 1024 * 1024)
      throw new Error('Playwright discovery exceeds 16 MiB');
    const cases = JSON.parse(await readFile(manifest, 'utf8')) as PlaywrightCase[];
    if (
      !Array.isArray(cases) ||
      !cases.length ||
      cases.some(
        (item) =>
          item.file !== file ||
          !item.id ||
          !Number.isSafeInteger(item.line) ||
          item.line < 1 ||
          !Number.isSafeInteger(item.column) ||
          item.column < 1,
      )
    ) {
      throw new Error('Playwright returned no cases or an invalid test location');
    }
    return cases;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
