import { cliLauncher } from '../native-tools.js';
import { PrerequisiteError } from '../tools.js';

/**
 * How to start npm without a shell on every system. On Windows npm is `npm.cmd`, which spawn cannot start,
 * so the file that the shim points to runs under Node.
 */
export async function npmInvocation(args: readonly string[], env: NodeJS.ProcessEnv = process.env): Promise<{ file: string; args: string[] }> {
  const launch = await cliLauncher('npm', env.PATH ?? env.Path ?? '');
  if (!launch) throw new PrerequisiteError('npm is required to install this tool and was not found on PATH');
  return { file: launch.command, args: [...launch.args, ...args] };
}
