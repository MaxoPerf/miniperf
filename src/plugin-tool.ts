import {longOption} from './cli-options.js';
import { once } from 'node:events';
import { CliArgumentError } from './arguments.js';
import { downloadsDisabled } from './native-tools.js';
import { loadPlugins, runtimePluginCapabilities } from './plugins.js';

const usage = 'Usage: miniperf tool [--offline] --plugin PACKAGE namespace:command [--] [args...]';

export async function runPluginTool(argv: string[], projectDir: string): Promise<number> {
  if (argv.length === 1 && ['--help', '-help', '-h'].includes(argv[0])) {
    process.stdout.write(usage + '\n');
    return 0;
  }
  const packages: string[] = [];
  let offline = downloadsDisabled(process.env);
  let i = 0;
  while (argv[i]?.startsWith('-')) {
    const flag=longOption(argv[i]);
    if (flag === '--offline') offline = true;
    else if (flag === '--plugin' && argv[i + 1] && !argv[i + 1].startsWith('-')) packages.push(argv[++i]);
    else throw new CliArgumentError(usage);
    i++;
  }
  const id = argv[i++];
  if (!packages.length || !id || !/^[a-z0-9][a-z0-9._-]*:[a-z0-9][a-z0-9._-]*$/.test(id)) throw new CliArgumentError(usage);
  const {registry} = await loadPlugins({projectDir, packages, capabilities:runtimePluginCapabilities});
  const tool = registry.tools.get(id);
  if (!tool) throw new CliArgumentError(`No command tool registered for "${id}" in ${packages.join(', ')}`);
  const args = argv.slice(argv[i] === '--' ? i + 1 : i);
  const controller = new AbortController();
  let signalExit: number | undefined;
  const interrupt = (signal: NodeJS.Signals) => {
    signalExit ??= signal === 'SIGINT' ? 130 : 143;
    controller.abort(new Error(`Interrupted by ${signal}`));
  };
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    const code = await tool.run(args, {
      projectDir, offline, interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY), signal:controller.signal,
      reportFailure(error) { controller.abort(error); },
      async emit(event) {
        if (!event?.kind || !Number.isFinite(event.timestamp)) throw new Error('Invalid sample kind or timestamp');
        if (!process.stderr.write(JSON.stringify(event) + '\n')) await once(process.stderr, 'drain');
      },
    });
    controller.signal.throwIfAborted();
    if (!Number.isInteger(code) || code < 0 || code > 255) throw new Error(`Command tool ${id} must return an integer exit code from 0 to 255`);
    return code;
  } catch (error) {
    if (signalExit !== undefined) return signalExit;
    throw error;
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
}
