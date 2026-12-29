import {Agent, getGlobalDispatcher, type Dispatcher} from 'undici';

let ours: Agent | undefined;

/**
 * The dispatcher for a request of our own, or nothing when somebody chose one for the process, for a proxy or a certificate.
 *
 * All requests of a process share one dispatcher, and Node installs its own as soon as `node:http` is imported. In some releases,
 * such as 22.23 and 24.18, that one ends the whole process when a server closes a connection whose answer is still being read.
 * Node's own one is known by having no setting. The HTTP executor keeps it: it reads at once, and its results must not change.
 * ponytail: with NODE_USE_ENV_PROXY, Node's proxy dispatcher stays in use and can still end the process.
 */
export function connections(): Dispatcher | undefined {
  const current = getGlobalDispatcher();
  const symbol = Object.getOwnPropertySymbols(current).find(key => key.description === 'options');
  const options = symbol && (current as unknown as Record<symbol, object>)[symbol];
  const chosen = current instanceof Agent || current.constructor.name !== 'Agent' || current.dispatch !== Object.getPrototypeOf(current).dispatch
    || !options || Object.values(options).some(value => value !== undefined && value !== Infinity);
  return chosen ? undefined : ours ??= new Agent();
}
