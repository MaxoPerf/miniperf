import type { LifecycleContext, SampleConsumerInstance } from '@maxoperf/miniperf-sdk';
import { builtinClass } from './builtin-modules.js';
import { mapping } from './plan.js';
import { lookup, type PluginRegistry } from './plugins.js';

/** Create the result extensions selected by this project, in declared order. */
export async function createSampleConsumers(settings:Record<string,unknown>, modules:Record<string,unknown>, registry:PluginRegistry, context:LifecycleContext, project:string,
  guard:(instance:SampleConsumerInstance,id:string)=>SampleConsumerInstance):Promise<SampleConsumerInstance[]> {
  const selected: {id:string; kind:'aggregators'|'listeners'}[] = [];
  if (settings.aggregator) {
    if (typeof settings.aggregator !== 'string') throw new TypeError('settings.aggregator must name a module');
    const config = mapping(modules[settings.aggregator],settings.aggregator);
    const reference = String(config.class ?? settings.aggregator);
    // The host consolidates results itself, so a built-in aggregator adds no consumer.
    const name = builtinClass(reference) ?? reference;
    if (name.includes(':') || !lookup(registry.aggregators,name)) selected.push({id:settings.aggregator,kind:'aggregators'});
  }
  const listeners = settings['sample-listeners'] ?? [];
  if (!Array.isArray(listeners) || listeners.some(id => typeof id !== 'string' || !id)) throw new TypeError('settings.sample-listeners must list module IDs');
  if (new Set(listeners).size !== listeners.length) throw new Error('Duplicate sample listener');
  for (const id of listeners) selected.push({id,kind:'listeners'});
  const consumers: SampleConsumerInstance[] = [];
  for (const {id,kind} of selected) {
    const config = mapping(modules[id],id);
    const target = registry[kind].get(String(config.class ?? id));
    if (!target) throw new Error(`No ${kind==='listeners'?'listener':'aggregator'} registered for "${id}"`);
    const instance = await target.create(config,{...context,provenance:{source:project,path:`modules.${id}`}});
    if (typeof instance.onSample !== 'function') throw new Error(`Sample consumer "${id}" requires onSample()`);
    consumers.push(guard(instance,String(config.class ?? id)));
  }
  return consumers;
}
