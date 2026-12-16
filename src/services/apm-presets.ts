// The MaxoPerf APM presets, so a local check reads the same signal as a hosted one.
// test/fixtures/apm-presets.json pins these strings in both repositories.
import { isObject } from '../plan.js';

type Template = { query: string; unit: 's' | '%' | 'bytes' | 'us'; selector?: string; dql?: string };
const templates: Record<string, Record<string, Template>> = {
  "datadog": {
    latency_p95: { query: "p95:trace.http.request{service:{service}}.rollup(avg, 60)", unit: "s" },
    error_rate: { query: "sum:trace.http.request.errors{service:{service}}.as_count().rollup(sum, 60) / sum:trace.http.request.hits{service:{service}}.as_count().rollup(sum, 60) * 100", unit: "%" },
    cpu: { query: "avg:system.cpu.user{service:{service}}.rollup(avg, 60)", unit: "%" },
    memory: { query: "avg:system.mem.used{service:{service}}.rollup(avg, 60)", unit: "bytes" },
  },
  "new-relic": {
    latency_p95: { query: "SELECT percentile(duration, 95) FROM Transaction WHERE appName = '{service}' TIMESERIES 1 minute", unit: "s" },
    error_rate: { query: "SELECT percentage(count(*), WHERE error IS true) FROM Transaction WHERE appName = '{service}' TIMESERIES 1 minute", unit: "%" },
    cpu: { query: "SELECT average(cpuPercent) FROM SystemSample WHERE apmApplicationNames LIKE '%|{service}|%' TIMESERIES 1 minute", unit: "%" },
    memory: { query: "SELECT average(memoryUsedPercent) FROM SystemSample WHERE apmApplicationNames LIKE '%|{service}|%' TIMESERIES 1 minute", unit: "%" },
  },
  "dynatrace": {
    latency_p95: { query: "builtin:service.response.time:percentile(95)", unit: "us", selector: "type(SERVICE),entityName.equals(\"{service}\")", dql: "timeseries v = percentile(dt.service.request.response_time, 95), filter: { dt.smartscape.service in [ smartscapeNodes \"SERVICE\" | filter name == \"{service}\" | fields id ] }, interval:1m" },
    error_rate: { query: "builtin:service.errors.total.rate:avg", unit: "%", selector: "type(SERVICE),entityName.equals(\"{service}\")", dql: "timeseries { total = sum(dt.service.request.count), failed = sum(dt.service.request.failure_count, default:0) }, filter: { dt.smartscape.service in [ smartscapeNodes \"SERVICE\" | filter name == \"{service}\" | fields id ] }, interval:1m | fieldsAdd v = failed[] / total[] * 100 | fieldsRemove total, failed" },
    cpu: { query: "builtin:tech.generic.cpu.usage:avg", unit: "%", selector: "type(PROCESS_GROUP_INSTANCE),entityName.contains(\"{service}\")", dql: "timeseries v = avg(dt.process.cpu.usage), filter: { dt.smartscape.process in [ smartscapeNodes \"PROCESS\" | filter contains(name, \"{service}\") | fields id ] }, interval:1m" },
    memory: { query: "builtin:tech.generic.mem.workingSetSize:avg", unit: "bytes", selector: "type(PROCESS_GROUP_INSTANCE),entityName.contains(\"{service}\")", dql: "timeseries v = avg(dt.process.memory.working_set_size), filter: { dt.smartscape.process in [ smartscapeNodes \"PROCESS\" | filter contains(name, \"{service}\") | fields id ] }, interval:1m" },
  },
};
// MiniPerf has no microsecond or byte-gauge unit: microseconds are read as milliseconds.
const units = { s: 'seconds', '%': 'percent', bytes: 'unspecified', us: 'milliseconds' } as const;

export function apmPreset(kind: string, config: unknown) {
  if (!Object.hasOwn(templates, kind) || !isObject(config) || (config.preset === undefined && config.service === undefined))
    return;
  const { preset, service } = config;
  if (config.query !== undefined || config['entity-selector'] !== undefined)
    throw Error('An APM preset excludes query and entity-selector');
  if (typeof preset !== 'string' || !Object.hasOwn(templates[kind], preset))
    throw Error('Unknown APM preset (one of latency_p95, error_rate, cpu, memory)');
  if (typeof service !== 'string' || !/^[A-Za-z0-9_.:\- ]{1,100}$/.test(service))
    throw Error('An APM preset needs a service name');
  const template = templates[kind][preset];
  const unit = units[template.unit];
  if (config.unit !== undefined && config.unit !== unit) throw Error('APM preset ' + preset + ' reports ' + unit);
  const name = kind === 'datadog' ? service.replaceAll(' ', '_') : service;
  const fill = (text: string) => text.replaceAll('{service}', () => name);
  return {
    unit,
    scale: template.unit === 'us' ? 1000 : 1,
    query: fill(template.query),
    selector: template.selector && fill(template.selector),
    dql: template.dql && fill(template.dql),
  };
}
