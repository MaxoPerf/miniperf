import type { LifecycleContext, Reporter, SampleEvent } from '@maxoperf/miniperf-sdk';
import { loadPlugins } from './plugins.js';
import { durationMs, mapping, type RunPlan } from './plan.js';
import { runSchedule, type ScheduleEntry } from './scheduler.js';

function startDelay(startAt: string | undefined, now: Date): number {
  if (startAt === undefined) return 0;
  const match = /^(?:(\d{4})-(\d{2})-(\d{2}) )?(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(startAt);
  if (!match) throw new Error(`Invalid start-at time: ${startAt}`);
  const date = new Date(now);
  if (match[1]) date.setFullYear(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const hours = Number(match[4]), minutes = Number(match[5]), seconds = Number(match[6] ?? 0);
  if (hours > 23 || minutes > 59 || seconds > 59) throw new Error(`Invalid start-at time: ${startAt}`);
  date.setHours(hours, minutes, seconds, 0);
  return Math.max(0, date.getTime() - now.getTime());
}

export interface SessionOptions {
  projectDir: string;
  signal?: AbortSignal;
  onSample?: (sample: SampleEvent) => void | Promise<void>;
}
export async function runSession(plan: RunPlan, config: Record<string, unknown>, options: SessionOptions) {
  const settings = mapping(config.settings, 'settings');
  const names = settings.plugins ?? [];
  if (!Array.isArray(names) || names.some(name => typeof name !== 'string')) throw new Error('settings.plugins must list installed package names');
  const {registry, resolved} = await loadPlugins({projectDir: options.projectDir, packages:names, capabilities:['lifecycle','samples']});
  const controller = new AbortController();
  const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
  const reporters: Reporter[] = [];
  let samples = 0, pending = 0;
  let delivery = Promise.resolve();
  const context: LifecycleContext = {
    signal,
    reportFailure(error) { controller.abort(error); },
    emit(event) {
      if (!event || !event.kind || !Number.isFinite(event.timestamp)) return Promise.reject(new Error('Invalid sample kind or timestamp'));
      if (pending >= 256) return Promise.reject(new Error('Sample backlog exceeded; await emit() before producing more samples'));
      pending++;
      const work = delivery.then(async () => {
        for (const reporter of reporters) await reporter.onSample?.(event, context);
        await options.onSample?.(event);
        samples++;
      }).catch(error => { controller.abort(error); throw error; }).finally(() => { pending--; });
      delivery = work;
      return work;
    },
  };
  const requireContribution = <T>(catalog: Map<string,T>, id: string, kind: string): T => {
    const item = catalog.get(id);
    if (!item) throw new Error(`No ${kind} registered for "${id}"`);
    return item;
  };
  for (const spec of plan.reporting) reporters.push(requireContribution(registry.reporters, spec.module, 'reporter'));
  const services = [];
  for (const spec of plan.services) services.push(await requireContribution(registry.services, spec.module, 'service').create(spec, context));
  const entries: ScheduleEntry[] = [];
  if (plan.provisioning !== 'local') {
    const provider = requireContribution(registry.provisioners, plan.provisioning, 'provisioner');
    entries.push({module: await provider.create({plan, config}, context)});
  } else {
    if (!plan.executions.length && !services.length) throw new Error('No executions configured');
    const now = new Date();
    for (const [index, execution] of plan.executions.entries()) {
      const adapter = requireContribution(registry.executors, execution.executor, 'executor');
      const pluginContext = {...context, provenance:{source:options.projectDir, path:`execution[${index}]`}};
      const module = await adapter.create({...execution.settings, scenario:execution.scenario}, pluginContext);
      entries.push({module, delayMs: execution.delayMs + startDelay(execution.startAt, now)});
    }
  }
  // Services use the same lifecycle and do not occupy execution capacity.
  const started = [] as typeof services;
  let failure: unknown;
  let failed = false;
  const remember = (err: unknown) => { if (!failed) { failure=err; failed=true; } };
  try {
    for (const service of services) { started.push(service); await service.prepare?.(context); }
    for (const service of services) await service.startup?.(context);
    await runSchedule([{modules:entries}], {signal, context, maxConcurrency:plan.capacity,
      checkIntervalMs: durationMs(settings['check-interval'] ?? '100ms')});
  } catch (error) { remember(error); controller.abort(error); }
  finally {
    for (const service of started) try { await service.shutdown?.(context); } catch (error) { remember(error); }
    for (const service of started) try { await service.postProcess?.(context); } catch (error) { remember(error); }
    try { await delivery; } catch (error) { remember(error); }
    for (const reporter of reporters) try { await reporter.flush?.(context); } catch (error) { remember(error); }
  }
  if (failed) throw failure;
  return {samples, plugins:resolved};
}
