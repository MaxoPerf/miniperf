import {YamlKeyConflict} from './yaml-keys.js';
// Only execution fields participate. Never rewrite user data, headers or extension options.
export const timingAliases = {
  rampUp: 'ramp-up',
  rampWorkers: 'ramp-workers',
  holdFor: 'hold-for',
  arrivalRate: 'arrival-rate',
  initialConcurrency: 'initial-concurrency',
  onFailure: 'on-failure',
} as const;
export const timingKeys = [...Object.keys(timingAliases), ...Object.values(timingAliases)];

export function normalizeTiming(input: Record<string,unknown>) {
  const row = {...input};
  for (const [key, alias] of Object.entries(timingAliases)) {
    if (!Object.hasOwn(input, alias)) continue;
    if (Object.hasOwn(input, key)) throw new YamlKeyConflict(key, alias);
    row[key] = input[alias];
    delete row[alias];
  }
  return row;
}
