/** Native journey execution phases with paired project hooks. */
export type JourneyPhase =
  | 'Run' | 'User' | 'Iteration' | 'Transaction' | 'Step'
  | 'Loop' | 'LoopItem' | 'Branch' | 'Request' | 'Tool' | 'Decision' | 'Browser'
  | 'Scenario' | 'Worker' | 'Navigation' | 'Inference';

type Cleanup = 'onCancel' | 'onFailure' | 'teardown';
type Local = 'before' | 'after' | Cleanup;

export type JourneyHook =
  | { readonly scope: 'project'; readonly event: `${'before' | 'after'}${JourneyPhase}` | Cleanup | 'onSkip' | 'onRetry' }
  | { readonly scope: 'scenario' | 'transaction' | 'branch' | 'step'; readonly event: Local }
  | { readonly scope: 'loop'; readonly event: Local | 'beforeEach' | 'afterEach' };

/** Context passed as the second argument of a trusted function export.
 * Supply a Page type from your own browser library when the tool needs it. */
export interface JourneyToolContext<Page = unknown> {
  readonly signal: AbortSignal;
  readonly run?: {readonly id: string};
  readonly user?: Readonly<Record<string, unknown> & {id: number}>;
  readonly page?: Page;
  readonly getPage?: () => Promise<Page>;
  readonly hook?: JourneyHook;
  /** Present for a model consultation. Direct steps and hooks omit this field. */
  readonly phase?: 'compile' | 'runtime';
  readonly scenario?: string;
}

/** Runtime values come from the project or a model. Validate them before side effects. */
export type JourneyTool<Input extends object, Output, Page = unknown> =
  (args: Input, context: JourneyToolContext<Page>) => Output | Promise<Output>;
