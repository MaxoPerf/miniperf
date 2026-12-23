export type {JourneyTool, JourneyToolContext, JourneyHook, JourneyPhase} from './journey.js';
import type {InferenceProvider} from './inference.js';
export * from './inference.js';
import type {EngineContributions} from './engine.js';
export type * from './engine.js';
export {filePlugin,esModuleHint,importPluginFile} from './file-plugin.js';
import type { McpReadTool } from './mcp.js';
export { mcpReadToolSchema, describeMcpReadTool, type McpReadTool } from './mcp.js';
/** Public extension contract. Hooks may be synchronous or asynchronous. */
export const SDK_VERSION = '0.1.0';
export type Awaitable<T> = T | Promise<T>;
/**
 * Declare this in `manifest.optionalCapabilities` when the plugin's executors emit `failed-exchange`
 * events while `captureErrorBodies` is on. Without it the host reports that capture is unavailable.
 * It is optional so a host that predates it still loads the plugin.
 */
export const ERROR_BODY_CAPTURE_CAPABILITY = 'capture:error-bodies';
export interface SampleEvent { kind: string; timestamp: number; [field: string]: unknown }
/** Cohort controller supplied by the host runtime. */
export interface CohortControlRegistration { snapshot(): unknown; command(...args: never[]): Promise<unknown> }
export interface LifecycleContext {
  signal: AbortSignal;
  /** Register an adapter's explicitly supported live control handler. */
  registerControl?: (registration: NativeControlRegistration) => void;
  /** Register a host cohort and the control kinds the adapter actually implements. */
  registerCohort?: (controller: CohortControlRegistration, capabilities?: readonly string[]) => void;
  /** Location of the configuration passed to this contribution. */
  provenance?: { source: string; path?: string };
  /** Implementations must await this call to respect the host's queue budget. */
  emit(event: SampleEvent): Promise<void>;
  reportFailure(error: unknown): void;
}
export interface NativeControlCommand {
  runId: string; sessionId: string; revision: number; previousRevision: number; correlationId: string;
  kind: string; target?: number; unit?: string; value?: Record<string, unknown>;
}
export interface NativeControlRegistration {
  capabilities: readonly { kind: string; unit?: string; direction?: 'increase-only' }[];
  /** Read live native state; honor cancellation and do not mutate workload. */
  snapshot?(signal: AbortSignal): Awaitable<Record<string, unknown>>;
  /** Resolve applied only after the native effect has been observed. Honor cancellation. */
  apply(command: NativeControlCommand, signal: AbortSignal): Awaitable<{status: 'applied' | 'partial' | 'rejected'; observed: Record<string, unknown>; reason?: string}>;
}
export interface LifecycleInstance {
  prepare?(context: LifecycleContext): Awaitable<void>;
  startup?(context: LifecycleContext): Awaitable<void>;
  /** Return true when this instance has finished. */
  check(context: LifecycleContext): Awaitable<boolean>;
  shutdown?(context: LifecycleContext): Awaitable<void>;
  postProcess?(context: LifecycleContext): Awaitable<void>;
}
export interface LifecycleModule { create(config: unknown, context: LifecycleContext): Awaitable<LifecycleInstance> }
/** Reporters may also participate in engine lifecycle phases. */
export interface Reporter extends Partial<LifecycleInstance> {
  /** Builds a per-session instance from the reporting entry's options, validated against the manifest's configSchema. Without it the reporter is a shared singleton that accepts no options. */
  create?(config: unknown, context: LifecycleContext): Awaitable<Reporter>;
  onSample?(sample: SampleEvent, context: LifecycleContext): Awaitable<void>; flush?(context: LifecycleContext): Awaitable<void> }
/** An additional result consumer can receive samples and own a lifecycle. Without `check` it never says it has finished. */
export interface SampleConsumerInstance extends Partial<LifecycleInstance> {
  onSample?(sample: SampleEvent, context: LifecycleContext): Awaitable<void>;
}
/** A journey calls `create` once for each `outputs` entry, in the process that writes the results. All users share the instance. */
export interface SampleConsumerModule {
  /** JSON Schema for `with`. Without it the manifest `configSchema` applies. */
  schema?: Record<string, unknown>;
  create(config: unknown, context: LifecycleContext): Awaitable<SampleConsumerInstance>;
}
/** Scalar evidence from the same selected population as the terminal detail pane. */
export interface PanelSelection {
  readonly schemaVersion: '1.0.0';
  readonly scenarioId?: string;
  readonly sampleKind: 'transaction' | 'step' | 'request';
  readonly outcome: 'all' | 'passed' | 'failed_error_code' | 'failed_assertion';
  readonly window: 'run' | 'latest' | 'last30s' | number;
  readonly fromMs?: number;
  readonly toMs?: number;
  readonly count: number | null;
  readonly knownFailures: number | null;
  readonly p95Ms: number | null;
  readonly p99Ms: number | null;
}
export interface Panel {
  /** Render a snapshot in a worker. Cancellation closes the view. */
  renderView?(selection: PanelSelection, signal: AbortSignal): Awaitable<string>;
  /** Stateful lifecycle hook supported by earlier SDKs. */
  render?(context: LifecycleContext): Awaitable<string>;
}
/** Host-supplied settings for installed tools and command contributions. */
export interface ToolContext extends LifecycleContext {
  readonly projectDir?: string;
  readonly offline?: boolean;
  readonly interactive?: boolean;
}
export interface Installer { install(config: unknown, context: ToolContext): Awaitable<void> }
export interface Provider { create(config: unknown, context: LifecycleContext): Awaitable<LifecycleInstance> }
export interface ControlCommand { kind: string; revision: number; correlationId: string; payload?: unknown }
export interface Tool { run(args: readonly string[], context: ToolContext): Awaitable<number> }
export interface PluginManifest {
  id: string;
  packageVersion: string;
  sdkVersion: string;
  configSchema: Record<string, unknown>;
  hooks: string[];
  sampleKinds: string[];
  controls: string[];
  /** Host capabilities required by this plugin. */
  capabilities: string[];
  /** Host capabilities the plugin can run without. A host that lacks one still loads the plugin; an older host ignores this field. */
  optionalCapabilities?: string[];
}
/**
 * One observation. `ts` is epoch seconds, `labels` split one signal into series,
 * and a `quality` other than `ok` is recorded as a gap, not a value.
 */
export interface MonitorObservation {
  value: number;
  ts?: number;
  unit?: 'count'|'seconds'|'milliseconds'|'percent'|'ratio'|'bytes/s'|'unspecified';
  labels?: Record<string,string>;
  quality?: 'ok'|'stale'|'partial';
}
/** A scalar, or observation(s), per completed poll. Stop promptly when the signal aborts. */
export type MonitorPoll = ((signal:AbortSignal)=>Promise<number|MonitorObservation|MonitorObservation[]>) & {close?:()=>Awaitable<void>};
export interface MonitorSourceFactory {
  create(config:Record<string,unknown>,context:{timeoutMs:number}):MonitorPoll;
}
/** Context handed to a plugin hook for one journey phase event. */
export interface PluginHookContext {
  /** Journey project event such as `beforeRun`, `afterRequest`, `onFailure`, `onCancel` or `teardown`. */
  readonly event: string;
  /** First attempt is 1. Greater than 1 only when `retries` is set. */
  readonly attempt: number;
  /** Aborts on the hook timeout or run cancellation. Cleanup events get a fresh timeout-only signal. */
  readonly signal: AbortSignal;
  /** True for cleanup events (`onFailure`, `onCancel`, `teardown`, `after*`) that must still run after cancellation. */
  readonly draining: boolean;
  /** Read-only copy of the project scope. Mutations are not carried back. */
  readonly scope: Readonly<Record<string, unknown>>;
  /** Permissions this hook declared, all of them present in the manifest capabilities. */
  readonly permissions: readonly string[];
}
/** A typed contribution that runs at journey project events, ordered by `priority` then plugin and hook id. */
export interface PluginHook {
  /**
   * Events to subscribe to: the journey project events, plus `before`/`after` pairs for the host phases
   * Load, Validate, Resolve, Compile, Line, Question, Session, Page, Sample, Aggregate, Report and Export.
   * Unknown events are rejected at load.
   */
  events: readonly string[];
  /** Lower runs first. Default 0. */
  priority?: number;
  /** Per-attempt limit in milliseconds. Defaults to the host plugin timeout. */
  timeoutMs?: number;
  /** Extra attempts after a failure or timeout. Default 0. */
  retries?: number;
  /** `skip` records the failure and continues; `fail` (default) ends the phase. Cleanup events always run every hook. */
  onFailure?: 'fail' | 'skip';
  /** Each entry must also be listed in the manifest capabilities. */
  permissions?: readonly string[];
  run(context: PluginHookContext): Awaitable<void>;
}
export interface PluginContributions extends EngineContributions {
  hooks?: Record<string, PluginHook>;
  monitorSources?: Record<string, MonitorSourceFactory>;
  executors?: Record<string, LifecycleModule>;
  readers?: Record<string, LifecycleModule>;
  provisioners?: Record<string, Provider>;
  services?: Record<string, LifecycleModule>;
  aggregators?: Record<string, SampleConsumerModule>;
  listeners?: Record<string, SampleConsumerModule>;
  reporters?: Record<string, Reporter>;
  installers?: Record<string, Installer>;
  panels?: Record<string, Panel>;
  tools?: Record<string, Tool>;
  inferenceProviders?: Record<string,InferenceProvider>;
  mcpTools?: Record<string, McpReadTool>;
}
/** Kinds the 0.1.0 loader accepted. No command calls them: they load with a warning and are ignored. */
export interface DeprecatedPluginContributions {
  /** @deprecated */
  generators?: Record<string, LifecycleModule>;
  /** @deprecated */
  converters?: Record<string, LifecycleModule>;
  /** @deprecated */
  providers?: Record<string, Provider>;
}
export interface Plugin { manifest: PluginManifest; contributions: PluginContributions & DeprecatedPluginContributions }
