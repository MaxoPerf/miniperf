import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { cliLauncher } from '../native-tools.js';
import { PrerequisiteError } from '../tools.js';

/**
 * How to start npm without a shell on every system. On Windows npm is `npm.cmd`, which spawn cannot start,
 * so the file that the shim points to runs under Node.
 */
export async function npmInvocation(args: readonly string[], env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Promise<{ file: string; args: string[] }> {
  const path = env.PATH ?? env.Path ?? '';
  const launch = await cliLauncher('npm', path, platform);
  if (launch) return { file: launch.command, args: [...launch.args, ...args] };
  // The npm.cmd that Node ships for Windows is no shim that names a program: it sits in Node's folder, and npm's script is under it.
  if (platform === 'win32') for (const dir of path.split(';').map(entry => entry.replace(/^"(.*)"$/, '$1')).filter(isAbsolute)) {
    const cli = join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js');
    if (existsSync(cli)) return { file: process.execPath, args: [cli, ...args] };
  }
  throw new PrerequisiteError('npm is required to install this tool and was not found on PATH');
}
