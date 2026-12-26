import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { delimiter, dirname, posix } from 'node:path';
import { promisify } from 'node:util';
import { pathExecutable } from '../native-tools.js';

const run = promisify(execFile);
const output = (command: string, args: string[]) => run(command, args, { timeout: 15_000 }).then(result => result.stdout.trim(), () => undefined);

/** Programs in /usr/bin of macOS that only start the install of the developer tools, until those are installed. */
const macStubs = new Set(['git', 'make', 'python3', 'pip3', 'clang', 'clang++', 'gcc', 'g++', 'cc', 'c++']);
const javaStubs = new Set(['java', 'javac']);

export interface SystemProgramOptions {
  platform?: NodeJS.Platform;
  /** Finds a program on a PATH. Tests replace it. */
  find?: typeof pathExecutable;
  /** Runs a command and gives what it printed, or undefined when it failed. Tests replace it. */
  probe?: (command: string, args: string[]) => Promise<string | undefined>;
  /** Follows links. Tests replace it. */
  real?: (file: string) => Promise<string>;
}

/**
 * Like `pathExecutable`, but a placeholder is not a program. On macOS, /usr/bin/java and /usr/bin/javac only pass the call on
 * to an installed JDK, so the program of that JDK is given: with a JAVA_HOME of /usr the placeholder would call itself without
 * end. git, make, python3 and clang only work when the developer tools are installed. On Windows, python.exe and
 * python3.exe in WindowsApps only open the Microsoft Store. Such a placeholder is skipped, and the rest of PATH is searched.
 */
export async function systemProgram(name: string, pathEnv: string, opts: SystemProgramOptions = {}): Promise<string | undefined> {
  const platform = opts.platform ?? process.platform, find = opts.find ?? pathExecutable, probe = opts.probe ?? output, real = opts.real ?? realpath;
  let path = pathEnv;
  for (;;) {
    const found = await find(name, path, platform);
    if (!found) return undefined;
    const windows = platform === 'win32';
    let stub = false;
    if (platform === 'darwin' && (javaStubs.has(name) || macStubs.has(name)) && [found, await real(found).catch(() => found)].includes(`/usr/bin/${name}`)) {
      if (javaStubs.has(name)) {
        const home = await probe('/usr/libexec/java_home', []);
        const program = home && await find(name, posix.join(home, 'bin'), platform);
        if (program) return program;
        stub = true;
      } else stub = await probe('xcode-select', ['-p']) === undefined;
    } else if (windows && /^python3?(\.exe)?$/i.test(found.split(/[\\/]/).pop() ?? '') && /[\\/]microsoft[\\/]windowsapps$/i.test(found.replace(/[\\/][^\\/]*$/, ''))) stub = true;
    if (!stub) return found;
    const skip = windows ? found.replace(/[\\/][^\\/]*$/, '') : dirname(found), sep = windows ? ';' : delimiter;
    const rest = path.split(sep).filter(entry => (windows ? entry.replace(/^"(.*)"$/, '$1').replace(/[\\/]+$/, '').toLowerCase() !== skip.toLowerCase() : entry.replace(/\/+$/, '') !== skip));
    if (rest.length === path.split(sep).length) return undefined;
    path = rest.join(sep);
  }
}
