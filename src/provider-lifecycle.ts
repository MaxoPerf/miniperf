import {setTimeout as sleep} from 'node:timers/promises';
import type {Awaitable, LifecycleContext, LifecycleInstance} from '@maxoperf/miniperf-sdk';

export type Participant = Partial<LifecycleInstance>;
interface Roles {
  provider: LifecycleInstance;
  services: Participant[];
  consumers: Participant[];
  reporters: Participant[];
}

/** A custom provisioner owns its workload. All selected roles share one engine check pass. */
export async function runProviderLifecycle(roles: Roles, ctx: LifecycleContext, interval: number,
  onStartup: () => void, onWorkEnd: (completed: boolean) => Awaitable<void>,
  finalize: (module: Participant) => Awaitable<void>) {
  const slot = (module: Participant) => ({module, prepared:false, started:false});
  const provider = slot(roles.provider), services = roles.services.map(slot);
  const consumers = roles.consumers.map(slot), reporters = roles.reporters.map(slot);
  const finalOrder = [provider, ...consumers, ...reporters, ...services];
  let failed = false, first: unknown, pending: Promise<unknown> | undefined;
  const fail = (error: unknown) => {
    if (!failed) { failed = true; first = error; ctx.reportFailure(error); }
  };

  // A cancelled async check can depend on shutdown to release its resource.
  async function invoke<T>(hook: () => Awaitable<T>): Promise<T> {
    ctx.signal.throwIfAborted();
    let cancel!: () => void;
    const aborted = new Promise<never>((_, reject) => {
      cancel = () => reject(ctx.signal.reason);
      ctx.signal.addEventListener('abort',cancel,{once:true});
    });
    try {
      const task = Promise.resolve().then(hook);
      pending = task;
      return await Promise.race([task,aborted]);
    } finally { ctx.signal.removeEventListener('abort',cancel); }
  }
  try {
    for (const entry of [...consumers, ...services, provider, ...reporters]) {
      await invoke(() => {
        entry.prepared = true;
        return entry.module.prepare?.(ctx);
      });
    }
    onStartup();
    for (const entry of [...services, ...consumers, ...reporters, provider]) {
      await invoke(() => {
        entry.started = true;
        return entry.module.startup?.(ctx);
      });
    }
    let complete = false;
    while (!complete) {
      for (const entry of [provider, ...consumers, ...services, ...reporters]) {
        if (await invoke(() => entry.module.check?.(ctx))) complete = true;
      }
      if (!complete) {
        try { await sleep(interval,undefined,{signal:ctx.signal}); }
        catch (error) { throw ctx.signal.reason ?? error; }
      }
    }
  } catch (error) { fail(error); }
  // Services still run here, so they can take a last observation of the finished work.
  try { await onWorkEnd(!failed); } catch (error) { fail(error); }
  for (const entry of finalOrder) {
    if (entry.started||entry.prepared) try { await entry.module.shutdown?.(ctx); } catch (error) { fail(error); }
  }
  await pending?.catch(fail);
  for (const entry of finalOrder) {
    if (entry.prepared) try { await finalize(entry.module); } catch (error) { fail(error); }
  }
  if (failed) throw first;
}
