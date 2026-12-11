type ObjectConfig = Record<string, unknown>;
export function isObject(value: unknown): value is ObjectConfig {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
export function mapping(value: unknown, name: string): ObjectConfig {
  if (value === undefined) return {};
  if (!isObject(value)) throw new TypeError(`${name} must be a mapping`);
  return value;
}
export function durationMs(value: unknown): number {
  if (value === undefined || value === '') return 0;
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value * 1000;
  if (typeof value !== 'string') throw new TypeError('Expected a non-negative duration');
  const units: Record<string, number> = {ms:1, s:1000, m:60000, h:3600000, d:86400000};
  const source = value.trim(), parts = source.matchAll(/(\d+(?:\.\d+)?)\s*(ms|[smhd])?/gy);
  let consumed = 0, total = 0;
  for (const match of parts) {
    total += Number(match[1]) * units[match[2] ?? 's'];
    consumed += match[0].length;
  }
  if (!source || consumed !== source.length || !Number.isFinite(total)) throw new Error(`Invalid duration ${source}`);
  return total;
}
interface NamedModule extends ObjectConfig { module: string }
function namedModules(value: unknown, name: string): NamedModule[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new TypeError(`${name} must be a list`);
  return value.map((item, index) => {
    if (typeof item === 'string') return {module: item};
    if (isObject(item) && typeof item.module === 'string') return {...item, module: item.module};
    throw new Error(`${name}[${index}] requires a module`);
  });
}

export interface ExecutionPlan {
  executor: string;
  scenario: ObjectConfig;
  settings: ObjectConfig;
  delayMs: number;
  startAt?: string;
}
export interface RunPlan {
  version: '1.0.0';
  provisioning: string;
  capacity?: number;
  executions: ExecutionPlan[];
  services: NamedModule[];
  reporting: NamedModule[];
  consoleReporterExcluded?: boolean;
}
export function compilePlan(config: ObjectConfig): RunPlan {
  const settings = mapping(config.settings, 'settings');
  const modules = mapping(config.modules, 'modules');
  const local = mapping(modules.local, 'modules.local');
  const scenarios = mapping(config.scenarios, 'scenarios');
  const capacity = local.sequential === true ? 1 : local.capacity;
  if (capacity !== undefined && capacity !== 0 && (typeof capacity !== 'number' || !Number.isSafeInteger(capacity) || capacity < 1)) {
    throw new Error('Local execution capacity must be a positive whole number');
  }
  const provisioning = config.provisioning ?? 'local';
  if (typeof provisioning !== 'string') throw new Error('provisioning must name a provider');
  const raw = config.execution;
  const executions = (Array.isArray(raw) ? raw : raw === undefined ? [] : [raw]).map((input, index): ExecutionPlan => {
    const entry = mapping(input, `execution[${index}]`);
    const executor = entry.executor ?? settings['default-executor'];
    if (typeof executor !== 'string' || !executor) throw new Error(`execution[${index}] needs an executor`);
    let source = entry.scenario;
    if (typeof source === 'string') {
      if (!Object.hasOwn(scenarios, source)) throw new Error(`Undefined scenario "${source}"`);
      source = scenarios[source];
    }
    const startAt = entry['start-at'];
    return {executor, scenario: mapping(source, 'scenario'), settings: entry,
      delayMs: durationMs(entry.delay), ...(typeof startAt === 'string' && startAt && {startAt})};
  });
  return {version:'1.0.0', provisioning, ...(capacity && {capacity: capacity as number}), executions,
    services:namedModules(config.services, 'services'), reporting:namedModules(config.reporting, 'reporting')};
}
