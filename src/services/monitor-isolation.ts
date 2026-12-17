import { AsyncLocalStorage } from 'node:async_hooks';
import { inspect } from 'node:util';

// A plugin can throw from its own timer or leave a rejected promise behind, outside
// any poll. Attribute that to the monitor whose code started it, so it becomes a
// gap in that signal and does not end the load test.
const owner = new AsyncLocalStorage<() => void>();
let installed = false;

function uncaught(error: unknown) {
  const report = owner.getStore();
  if (report) return report();
  // Not from a monitor. With no other handler, keep Node's default of exiting.
  if (process.listenerCount('uncaughtException') > 1) return;
  process.stderr.write(inspect(error) + '\n');
  process.exit(1);
}

export function isolated<T>(crashed: () => void, work: () => T): T {
  if (!installed) {
    installed = true;
    process.on('uncaughtException', uncaught);
  }
  return owner.run(crashed, work);
}
