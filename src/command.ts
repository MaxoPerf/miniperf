import {readFileSync, realpathSync} from 'node:fs';
import {dirname, join, posix, win32} from 'node:path';

const installed = '/node_modules/@maxoperf/miniperf/dist/cli.js';

/** The start of a command that this user can type. `file` is the real path of the running script, `cwd` the
 * folder of the user. The path is the evidence: npm variables also reach every child process. */
export function commandPrefix(file:string, cwd:string):string {
  const path = file.replaceAll('\\', '/');
  if (!path.endsWith(installed)) return 'miniperf';
  const root = path.slice(0, path.indexOf('/node_modules/'));
  if (/\/_npx\/[^/]+$/.test(root)) return 'npx @maxoperf/miniperf'+(inClone(cwd) ? '@latest' : '');
  if (/\/dlx\/(?=[a-z]*\d)[a-z\d]{16,}(?:\/|$)/.test(root)) return 'pnpm dlx @maxoperf/miniperf';
  const {relative, isAbsolute, sep} = /^[a-z]:/i.test(path) ? win32 : posix;
  const below = relative(root || sep, cwd);
  return below === '..' || below.startsWith('..'+sep) || isAbsolute(below) ? 'miniperf' : 'npx miniperf';
}

/** In a clone of this repository npm takes the bare name for the project itself and finds no command. */
function inClone(dir:string):boolean {
  for (;; dir = dirname(dir)) {
    try {return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).name === '@maxoperf/miniperf';}
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || dirname(dir) === dir) return false;
    }
  }
}

/** For texts that tell the user what to type next. A program that imports MiniPerf gets the plain name. */
export const miniperf:string = (() => {
  try {return commandPrefix(realpathSync(process.argv[1]!), process.cwd());} catch {return 'miniperf';}
})();
