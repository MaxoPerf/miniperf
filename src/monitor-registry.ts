import { loadPlugins } from './plugins.js';
import { signalKinds } from './services/monitor-signals.js';

type Schema = Record<string, unknown>;
const string: Schema = { type: 'string' };
const environment: Schema = { type: 'string', pattern: '^[A-Za-z_][A-Za-z0-9_]*$' };
const duration: Schema = { type: ['string', 'number'] };
const argv: Schema = { type: 'array', items: string, minItems: 1 };
const reducers: Schema = { enum: ['min', 'max', 'mean', 'sum'] };

/** Settings every source takes. */
const signal = {
  label: string,
  metric: string,
  unit: { enum: ['count', 'seconds', 'milliseconds', 'percent', 'ratio', 'bytes/s', 'unspecified'] },
  interval: duration,
  timeout: duration,
  logging: { type: 'boolean' },
};
const promql = { endpoint: string, query: string, 'token-env': environment, reducer: { enum: [...(reducers.enum as string[]), 'each'] }, 'max-age': duration, range: duration, step: duration };
const apm = { query: string, preset: { enum: ['latency_p95', 'error_rate', 'cpu', 'memory'] }, service: string, 'query-key-env': environment, site: string, endpoint: string, window: duration, 'max-age': duration, reducer: { enum: [...(reducers.enum as string[]), 'each'] } };
const command = { command: argv, field: string, reducer: { enum: ['each'] } };
const settings: Record<string, { properties: Schema; required: string[] }> = {
  prometheus: { properties: promql, required: ['endpoint', 'query'] },
  mimir: { properties: { ...promql, tenant: string }, required: ['endpoint', 'query'] },
  loki: { properties: { ...promql, tenant: string }, required: ['endpoint', 'query'] },
  elasticsearch: {
    properties: { endpoint: string, index: string, window: duration, reducer: reducers, 'time-field': string, 'group-by': string, 'api-key-env': environment, query: { type: 'object' }, aggregation: { enum: ['count', 'min', 'max', 'avg', 'sum', 'percentile'] }, field: string, percentile: { type: 'number' } },
    required: ['endpoint', 'index'],
  },
  influxdb: {
    properties: { endpoint: string, window: duration, reducer: reducers, version: { enum: [1, 2] }, dialect: { enum: ['influxql', 'flux'] }, database: string, 'username-env': environment, 'password-env': environment, org: string, bucket: string, 'token-env': environment, query: { type: 'object' } },
    required: ['endpoint', 'version', 'dialect', 'query'],
  },
  datadog: { properties: { ...apm, 'api-key-env': environment }, required: ['api-key-env', 'query-key-env'] },
  dynatrace: { properties: { ...apm, 'entity-selector': string }, required: ['query-key-env'] },
  'new-relic': { properties: { ...apm, 'account-id': { type: ['string', 'integer'] } }, required: ['account-id', 'query-key-env'] },
  command: { properties: command, required: ['command'] },
  ssh: {
    properties: { ...command, host: string, port: { type: 'integer' }, user: string, knownHosts: string, 'known-hosts': string, identity: string, bastion: { type: 'object' } },
    required: ['command', 'host', 'user'],
  },
};

export interface MonitorSourceDescription {
  id: string;
  origin: 'built-in' | 'plugin';
  version: string;
  sdkVersion?: string;
  /** `explicit` needs `--allow-monitor <id>`; `credential` needs it once a `*-env` setting is used. */
  permission: 'explicit' | 'credential';
  schema: Schema;
}

/** Discovery only: nothing is connected, polled or executed. */
export async function monitorSourceRegistry(projectDir: string, plugins: readonly string[] = []) {
  const sources: MonitorSourceDescription[] = [...signalKinds].map((id) => ({
    id,
    origin: 'built-in',
    version: '1',
    permission: id === 'command' || id === 'ssh' ? 'explicit' : 'credential',
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: { ...signal, ...settings[id].properties },
      required: ['label', 'metric', ...settings[id].required],
    },
  }));
  for (const name of plugins) {
    const { registry, resolved, configSchemas } = await loadPlugins({ projectDir, packages: [name] });
    const { id, version, sdkVersion } = resolved[0];
    const schema = configSchemas.get(id)!;
    for (const key of [...registry.monitorSources.keys()].filter(key => !key.startsWith('miniperf:')))
      sources.push({ id: key, origin: 'plugin', version, sdkVersion, permission: 'explicit', schema });
  }
  return { version: 1 as const, sources };
}
