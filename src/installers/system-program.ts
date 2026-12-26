import { execFile } from 'node:child_process';
import { delimiter, dirname } from 'node:path';
import { promisify } from 'node:util';
import { pathExecutable } from '../native-tools.js';

const run = promisify(execFile);
const succeeds = (command: string, args: string[]) => run(command, args, { timeout: 15_000 }).then(() => true, () => false);

/** Programs in /usr/bin of macOS that only start the install of the developer tools, until those are installed. */
const macStubs = new Set(['git', 'make', 'python3', 'pip3', 'clang', 'clang++', 'gcc', 'g++', 'cc', 'c++']);
const javaStubs = new Set(['java', 'javac']);

export interface SystemProgramOptions {
  platform?: NodeJS.Platform;
  /** Finds a program on a PATH. Tests replace it. */
  find?: typeof pathExecutable;
  /** Runs a command and tells if it exited with 0. Tests replace it. */
  probe?: (command: string, args: string[]) => Promise<boolean>;
}

/**
 * Like `pathExecutable`, but a placeholder is not a program. On macOS, /usr/bin/java and /usr/bin/javac only work when
 * a JDK is installed, and git, make, python3 and clang only when the developer tools are. On Windows, python.exe and
 * python3.exe in WindowsApps only open the Microsoft Store. Such a placeholder is skipped, and the rest of PATH is searched.
 */
export async function systemProgram(name: string, pathEnv: string, opts: SystemProgramOptions = {}): Promise<string | undefined> {
  const platform = opts.platform ?? process.platform, find = opts.find ?? pathExecutable, probe = opts.probe ?? succeeds;
  let path = pathEnv;
  for (;;) {
    const found = await find(name, path, platform);
    if (!found) return undefined;
    const windows = platform === 'win32';
    let stub = false;
    if (platform === 'darwin' && found === `/usr/bin/${name}`) {
      if (javaStubs.has(name)) stub = !await probe('/usr/libexec/java_home', []);
      else if (macStubs.has(name)) stub = !await probe('xcode-select', ['-p']);
    } else if (windows && /^python3?(\.exe)?$/i.test(found.split(/[\\/]/).pop() ?? '') && /[\\/]microsoft[\\/]windowsapps$/i.test(found.replace(/[\\/][^\\/]*$/, ''))) stub = true;
    if (!stub) return found;
    const skip = windows ? found.replace(/[\\/][^\\/]*$/, '') : dirname(found), sep = windows ? ';' : delimiter;
    const rest = path.split(sep).filter(entry => (windows ? entry.replace(/^"(.*)"$/, '$1').replace(/[\\/]+$/, '').toLowerCase() !== skip.toLowerCase() : entry.replace(/\/+$/, '') !== skip));
    if (rest.length === path.split(sep).length) return undefined;
    path = rest.join(sep);
  }
}
