export type {JourneyTool, JourneyToolContext, JourneyHook, JourneyPhase} from './journey.js';
import type {InferenceProvider} from './inference.js';
export * from './inference.js';
import type { McpReadTool } from './mcp.js';
export { mcpReadToolSchema, describeMcpReadTool, type McpReadTool } from './mcp.js';
/** Public extension contract. Hooks may be synchronous or asynchronous. */
export const SDK_VERSION = '0.1.0';
export type Awaitable<T> = T | Promise<T>;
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
export interface Reporter extends Partial<LifecycleInstance> { onSample?(sample: SampleEvent, context: LifecycleContext): Awaitable<void>; flush?(context: LifecycleContext): Awaitable<void> }
/** An additional result consumer can receive samples and own a lifecycle. */
export interface SampleConsumerInstance extends LifecycleInstance {
  onSample?(sample: SampleEvent, context: LifecycleContext): Awaitable<void>;
}
export interface SampleConsumerModule extends LifecycleModule {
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
}
/** One scalar observation per completed poll. Stop promptly when the signal aborts. */
export type MonitorPoll = ((signal:AbortSignal)=>Promise<number>) & {close?:()=>Awaitable<void>};
export interface MonitorSourceFactory {
  create(config:Record<string,unknown>,context:{timeoutMs:number}):MonitorPoll;
}
export interface PluginContributions {
  monitorSources?: Record<string, MonitorSourceFactory>;
  executors?: Record<string, LifecycleModule>;
  readers?: Record<string, LifecycleModule>;
  generators?: Record<string, LifecycleModule>;
  converters?: Record<string, LifecycleModule>;
  provisioners?: Record<string, Provider>;
  services?: Record<string, LifecycleModule>;
  aggregators?: Record<string, SampleConsumerModule>;
  listeners?: Record<string, SampleConsumerModule>;
  reporters?: Record<string, Reporter>;
  installers?: Record<string, Installer>;
  providers?: Record<string, Provider>;
  panels?: Record<string, Panel>;
  tools?: Record<string, Tool>;
  inferenceProviders?: Record<string,InferenceProvider>;
  mcpTools?: Record<string, McpReadTool>;
}
export interface Plugin { manifest: PluginManifest; contributions: PluginContributions }
