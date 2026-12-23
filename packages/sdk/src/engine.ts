/**
 * Contracts for the parts of the built-in HTTP engine that a plugin can provide.
 *
 * Preview: these types may change in a minor release, with a changelog entry.
 */
import type {Awaitable,NativeControlRegistration} from './index.js';

export interface PluginRef { plugin: string; with?: Record<string, unknown> }

export interface EngineContext {
  readonly signal: AbortSignal;
  readonly runId: string;
  /** Empty for data sources and outputs, which belong to the whole project. */
  readonly scenario: string;
  /** This process owns every `count`-th user, starting at `index`. */
  readonly partition: { readonly index: number; readonly count: number };
}
/** `user` is the user id journeys see. It counts from 1. */
export interface StepInfo { readonly user: number; readonly iteration: number; readonly label: string; readonly signal: AbortSignal }
type Options = Record<string, any>;
interface Part { /** JSON Schema for `with`. Checked before the run. */ schema?: Record<string, unknown> }

/** `startsAtMs` is the start of the run as in `Date.now()`, equal on every core. It is not known yet when `create` runs. */
export interface AdmitContext { readonly startsAtMs: number; readonly signal: AbortSignal }
export interface Scheduler {
  /** True starts the iteration, false retires the user. `slot` is the user's position in this execution row, over all
   *  cores, counted from 0. It is not the user id in `step.user`. `iteration` counts from 1. */
  admit(slot: number, iteration: number, run: AdmitContext): Awaitable<boolean>;
  /** Live commands besides pause, resume, stop and concurrency, which the host owns.
   *  Allowed kinds: `throughput`, `properties` and `config-file`. */
  control?: NativeControlRegistration;
  close?(): Awaitable<void>;
}
/** `create` runs once for each `execution` row, in each thread of the run. The users of the row in that thread share the instance. */
export interface SchedulerFactory extends Part {
  /** `users` counts the whole execution, over all cores. */
  create(options: Options, context: EngineContext & { readonly users: number; readonly durationMs: number }): Awaitable<Scheduler>;
}

export interface TransportRequest {
  readonly url: string; readonly method: string; readonly headers: Readonly<Record<string, string>>;
  readonly body?: string | Uint8Array; readonly signal: AbortSignal;
}
export interface TransportResponse {
  readonly status: number; readonly headers: Readonly<Record<string, string | readonly string[]>>;
  /** Bytes as received. The host decodes content-encoding and enforces the size limit. */
  readonly body: AsyncIterable<Uint8Array>;
  /** Release the connection without reading the body. */
  discard?(): void | PromiseLike<void>;
}
/** Sends one request. The host owns redirects, cookies, retries, signing and timeouts. */
export interface Transport { send(request: TransportRequest): Promise<TransportResponse>; close?(): void | PromiseLike<void> }
/** An error with `notSent: true` says the request never left the process. A write that fails with any other error counts as delivery unknown.
 *  `create` runs once for each `execution` row, in each thread of the run. The users of the row in that thread share the instance. */
export interface TransportFactory extends Part { create(options: Options, context: EngineContext): Awaitable<Transport> }

export interface RequestHook {
  /** Before every dispatch, including retries. The origin and method cannot change, and a request without a body cannot gain one. */
  beforeRequest?(request: { url: string; readonly method: string; headers: Record<string, string>; body?: string | Uint8Array }, step: StepInfo): Awaitable<void>;
  /** After the final response, before extraction and checks. */
  afterResponse?(response: { readonly status: number; headers: Record<string, string>; body: string }, step: StepInfo): Awaitable<void>;
  close?(): Awaitable<void>;
}
/** `create` runs once for each `execution` row, in each thread of the run. The users of the row in that thread share the instance. */
export interface RequestHookFactory extends Part { create(options: Options, context: EngineContext): Awaitable<RequestHook> }

/** `status`, `headers`, the `body` as text and the `url` of one response. `headers` are keyed by lowercase name.
 *  Repeated `set-cookie` values are joined with a newline, here and in `afterResponse`. */
export interface ResponseView { readonly status: number; readonly headers: Readonly<Record<string, string>>; readonly body: string; readonly url: string }
/** Undefined means the value is missing and fails the step. */
export interface Extractor extends Part { extract(response: ResponseView, options: Options): unknown }
/** True passes. A string is the failure reason. */
export interface ResponseCheck extends Part { check(response: ResponseView, options: Options): true | string }

/** One object serves every user and scenario of a thread. There is no `create`: keep per-user state keyed by `user`. */
export interface StepType extends Part {
  run(options: Options, context: EngineContext & StepInfo): Awaitable<unknown>;
  /** Called once at the end of a run that used this step, to release what `run` opened. */
  close?(): Awaitable<void>;
}
export interface DataSource {
  /** Needed for `exhaustion: reuse` and for the row check before a fixed run. */
  readonly length?: number;
  /** Row for a zero-based index. Undefined means no more rows. */
  row(index: number): Record<string, unknown> | undefined;
  close?(): Awaitable<void>;
}
/** `create` runs once for each `datasets` entry, in each thread of the run. The users of that thread share the instance. */
export interface DataSourceFactory extends Part { create(options: Options, context: EngineContext): Awaitable<DataSource> }

/** Preview. */
export interface EngineContributions {
  schedulers?: Record<string, SchedulerFactory>; transports?: Record<string, TransportFactory>;
  requestHooks?: Record<string, RequestHookFactory>; extractors?: Record<string, Extractor>;
  checks?: Record<string, ResponseCheck>; steps?: Record<string, StepType>;
  dataSources?: Record<string, DataSourceFactory>;
}
