import { randomBytes, randomInt } from 'node:crypto';

export type TraceConfig = {
  v: 1;
  samplePercent: number;
  baggage: string;
  tracestate: string;
  dynatraceTest?: string;
};

const required = ['v', 'samplePercent', 'baggage', 'tracestate'];
const identities = /^maxoperf\.run_id=([a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}),maxoperf\.test_id=[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
const dynatrace = /^SI=MaxoPerf;LTN=[A-Za-z0-9 ._:()-]{0,100}$/;

/** Accept only the managed run tags, never arbitrary header names or values. */
export function parseTraceConfig(input: unknown): TraceConfig {
  const invalid = () => new Error('Invalid trace configuration.');
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      (Object.getPrototypeOf(input) !== Object.prototype && Object.getPrototypeOf(input) !== null) ||
      Reflect.ownKeys(input).length !== required.length + Number(Object.hasOwn(input, 'dynatraceTest')) ||
      required.some(key => !Object.hasOwn(input, key))) {
    throw invalid();
  }
  const { v, samplePercent, baggage, tracestate } = input as Record<string, unknown>;
  if (typeof baggage !== 'string' || typeof tracestate !== 'string') throw invalid();
  const match = identities.exec(baggage);
  if (v !== 1 || typeof samplePercent !== 'number' || !Number.isInteger(samplePercent) ||
      samplePercent < 0 || samplePercent > 100 || !match || tracestate !== 'maxoperf=' + match[1]) {
    throw invalid();
  }
  const parsed: TraceConfig = { v, samplePercent, baggage, tracestate };
  if (Object.hasOwn(input, 'dynatraceTest')) {
    const { dynatraceTest } = input as Record<string, unknown>;
    if (typeof dynatraceTest !== 'string' || !dynatrace.test(dynatraceTest)) throw invalid();
    parsed.dynatraceTest = dynatraceTest;
  }
  return parsed;
}

function identifier(bytes: number): string {
  let id: Buffer;
  do { id = randomBytes(bytes); } while (!id.some(byte => byte !== 0));
  return id.toString('hex');
}

/** Additions only. Caller-provided trace context retains ownership of its state. */
export function traceHeaders(trace: TraceConfig, existing: Record<string, string>): Record<string, string> {
  const present = new Set(Object.keys(existing).map(key => key.toLowerCase()));
  const additions: Record<string, string> = {};
  if (!present.has('traceparent')) {
    const flags = randomInt(100) < trace.samplePercent ? '01' : '00';
    additions.traceparent = `00-${identifier(16)}-${identifier(8)}-${flags}`;
    if (!present.has('tracestate')) additions.tracestate = trace.tracestate;
  }
  if (!present.has('baggage')) additions.baggage = trace.baggage;
  if (trace.dynatraceTest && !present.has('x-dynatrace-test')) additions['x-dynatrace-test'] = trace.dynatraceTest;
  return additions;
}

// Keep the confirmation independent of request and response data, including the trace IDs.
// Each transport needs at least one tagged response. An attempted request alone is insufficient.
type Transport = 'miniperf-http' | 'miniperf-browser';
export interface TraceSession {
  prepare(transport: Transport, existing: Record<string,string>): {
    additions: Record<string,string>;
    received(): void;
  };
  confirmation(): string;
}

export function traceSession(config: TraceConfig): TraceSession {
  const expected = new Set<Transport>();
  const applied = new Set<Transport>();
  return {
    prepare(transport, existing) {
      expected.add(transport);
      const additions = traceHeaders(config, existing);
      return { additions, received() {
        if (Object.keys(additions).length) applied.add(transport);
      }};
    },
    confirmation() {
      return [JSON.stringify({v:1,expected:[...expected]}),
        ...Array.from(applied,engine=>JSON.stringify({v:1,engine}))].join('\n')+'\n';
    }
  };
}
