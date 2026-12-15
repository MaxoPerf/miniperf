import { isObject } from './plan.js';
import { workloadService } from './workload-keys.js';
import { MonitorCriteria } from './monitor-criteria.js';
import { derivedRules } from './monitor-derived.js';

type Row = Record<string, unknown>;
type Include = { path: string; as: string; with?: Row; sha256?: string; profile?: string };
function check(value: unknown, message: string): asserts value {
  if (!value) throw new Error('Invalid monitor include: ' + message);
}
const name = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[A-Za-z_][A-Za-z0-9_-]{0,62}$/.test(value) &&
  !['constructor', 'prototype', '__proto__'].includes(value);
function fields(row: unknown, allowed: string[]): asserts row is Row {
  check(isObject(row) && Object.keys(row).every((key) => allowed.includes(key)), 'unexpected fields');
}

export function monitorInclude(input: unknown): Include {
  fields(input, ['path', 'as', 'with', 'sha256', 'profile']);
  check(
    typeof input.path === 'string' &&
      input.path.trim() &&
      !/^(?:[a-z][a-z0-9+.-]*:|[\\/]{2})/i.test(input.path.trim()) &&
      !/[\x00-\x1f]/.test(input.path),
    'expected a local file',
  );
  check(name(input.as), 'expected a namespace');
  check(input.with === undefined || isObject(input.with), 'expected a parameter mapping');
  check(input.profile === undefined || name(input.profile), 'invalid profile');
  check(
    input.sha256 === undefined || (typeof input.sha256 === 'string' && /^[0-9a-f]{64}$/.test(input.sha256)),
    'invalid SHA-256',
  );
  return input as Include;
}

function bind(type: unknown, raw: unknown, env: NodeJS.ProcessEnv): number | string {
  if (isObject(raw)) {
    fields(raw, ['env']);
    const key = raw.env;
    check(
      typeof key === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && Object.hasOwn(env, key),
      'missing environment binding',
    );
    raw = env[key];
  }
  if (type === 'number') {
    if (typeof raw === 'string' && /^-?\d+(?:\.\d+)?$/.test(raw)) raw = Number(raw);
    check(typeof raw === 'number' && Number.isFinite(raw), 'expected a finite number');
    return raw;
  }
  if (type === 'duration') {
    check(typeof raw === 'string' && /^\d+(?:\.\d+)?(?:ms|s|m|h|d)$/.test(raw), 'expected a duration');
    return raw;
  }
  // Restrict textual parameters to simple identifiers. No free-form query fragments.
  check(type === 'identifier' && name(raw), 'expected an identifier');
  return raw;
}

export function instantiateMonitor(input: unknown, spec: Include, env: NodeJS.ProcessEnv) {
  fields(input, ['monitorVersion', 'monitor-version', 'parameters', 'profiles', 'services', 'connections', 'derived']);
  check(
    (input.monitorVersion ?? input['monitor-version']) === 1 &&
      !(Object.hasOwn(input, 'monitorVersion') && Object.hasOwn(input, 'monitor-version')),
    'expected monitorVersion 1',
  );
  const params = input.parameters ?? {},
    profiles = input.profiles ?? {};
  check(isObject(params) && isObject(profiles), 'invalid declarations');
  if (spec.profile) check(Object.hasOwn(profiles, spec.profile), 'profile not found');
  for (const entry of [...Object.values(profiles), spec.with ?? {}]) {
    check(
      isObject(entry) && Object.keys(entry).every((key) => Object.hasOwn(params, key)),
      'unknown parameter',
    );
  }
  const values: Row = { ...(spec.profile ? (profiles[spec.profile] as Row) : {}), ...spec.with };
  const bindings = new Map<string, number | string>();
  for (const [key, def] of Object.entries(params)) {
    check(name(key), 'invalid parameter name');
    fields(def, ['type', 'default']);
    bindings.set(key, bind(def.type, Object.hasOwn(values, key) ? values[key] : def.default, env));
  }
  function expand(value: unknown, field = ''): unknown {
    if (Array.isArray(value))
      return value.map((v, index) => expand(v, field === 'command' && index === 0 ? 'executable' : field));
    if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, expand(v, k)]));
    if (typeof value !== 'string') return value;
    check(!value.includes('${'), 'use typed monitor bindings');
    if (value.includes('{{')) {
      check(
        !/^(?:executable|module|host|endpoint|site|identity|known-?hosts|user|port)$|env$/i.test(field),
        'connection, credential and executable fields must be fixed',
      );
    }
    const exact = /^\{\{([\w-]+)\}\}$/.exec(value);
    if (exact && bindings.has(exact[1])) return bindings.get(exact[1]);
    const result = value.replace(/\{\{([\w-]+)\}\}/g, (token, key: string) =>
      bindings.has(key) ? String(bindings.get(key)) : token,
    );
    check(!result.includes('{{'), 'missing parameter');
    return result;
  }
  check(Array.isArray(input.services) && input.services.length === 1, 'expected one service');
  const connections = expand(input.connections ?? {});
  check(isObject(connections), 'invalid connections');
  for (const [key, def] of Object.entries(connections)) check(name(key) && isObject(def), 'invalid connection');
  const service = expand(input.services[0]);
  check(isObject(service) && service.module === 'monitoring', 'expected monitoring service');
  const labels = new Set<string>(),
    units = new Map<string, string>();
  for (const [kind, items] of Object.entries(service)) {
    if (kind === 'module' || kind === 'criteria' || kind === 'derived') continue;
    if (kind === 'replay') {
      check(typeof items === 'boolean', 'expected boolean replay');
      continue;
    }
    check(name(kind) && Array.isArray(items), 'expected source list');
    service[kind] = items.map((raw) => {
      // A named connection supplies shared settings. A row can add to them but never override one.
      if (!isObject(raw) || raw.connection === undefined) return raw;
      check(typeof raw.connection === 'string' && Object.hasOwn(connections, raw.connection), 'unknown connection');
      const { connection: ref, ...own } = raw;
      const shared = connections[ref as string] as Row;
      check(Object.keys(own).every((key) => !Object.hasOwn(shared, key)), 'connection field overridden');
      return { ...shared, ...own };
    });
    for (const row of service[kind] as unknown[]) {
      check(isObject(row) && name(row.label) && name(row.metric), 'expected label and metric');
      units.set(row.label + '.' + row.metric, typeof row.unit === 'string' ? row.unit : 'unspecified');
      row.label = spec.as + '.' + row.label;
      const key = row.label + '.' + row.metric;
      check(String(row.label).length <= 100 && !labels.has(key), 'ambiguous signal');
      labels.add(key);
    }
  }
  check(labels.size, 'missing signals');
  // Derived signals combine two polled signals of this include. Unit mismatches fail before the run.
  const inputRows = input.derived === undefined ? [] : expand(input.derived);
  check(Array.isArray(inputRows), 'expected derived list');
  const derived = derivedRules(inputRows.map((row) => {
    check(isObject(row), 'invalid derived signal');
    const of = Array.isArray(row.of) ? row.of : [];
    const [a, b] = of.map((i: unknown) => {
      check(isObject(i) && name(i.source) && name(i.metric) && units.has(i.source + '.' + i.metric), 'unbound derived input');
      return units.get(i.source + '.' + i.metric)!;
    });
    check(name(row.label) && name(row.metric), 'expected label and metric');
    check(row.op !== 'ratio' ? a === b : true, 'unit-incompatible derived inputs');
    check(row.unit === undefined, 'derived unit is implied by its inputs');
    return { ...row, unit: row.op === 'ratio' ? 'ratio' : a };
  })).map((row) => {
    const key = spec.as + '.' + row.label + '.' + row.metric;
    check(String(spec.as + '.' + row.label).length <= 100 && !labels.has(key), 'ambiguous signal');
    labels.add(key);
    return { ...row, label: spec.as + '.' + row.label, of: row.of.map((i) => ({ ...i, source: spec.as + '.' + i.source })) };
  });
  if (derived.length) service.derived = derived;
  const rules = service.criteria ?? [];
  check(Array.isArray(rules), 'expected criteria list');
  for (const rule of rules) {
    check(isObject(rule) && name(rule.source) && name(rule.metric), 'invalid criterion');
    rule.source = spec.as + '.' + rule.source;
    check(labels.has(rule.source + '.' + rule.metric), 'unbound criterion');
  }
  const normalized = workloadService({ ...service, module: 'monitoring' });
  new MonitorCriteria([normalized], 0, () => {});
  return normalized;
}
