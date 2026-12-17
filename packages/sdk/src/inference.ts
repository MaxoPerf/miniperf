/** `compile` and `runtime` serve journey compilation and runtime decisions. */
export type InferenceOperation = 'author' | 'diagnose' | 'explain' | 'compile' | 'runtime';
export type InferenceFailureCode = 'incompatible_version' | 'invalid_request' | 'unsupported_operation' |
  'unauthorized' | 'refused' | 'rate_limited' | 'unavailable' | 'timeout' | 'cancelled' | 'limit_exceeded' | 'invalid_response';

export class InferenceFailure extends Error {
  constructor(public readonly code:InferenceFailureCode) { super('Inference provider: '+code); }
}

export interface InferenceRequest {
  version:'1.0';
  operation:InferenceOperation;
  mode:'local'|'byo';
  endpoint:string;
  model:string;
  prompt:string;
  context:string;
  /** Base64 PNG of the masked viewport. Sent only for `runtime` to providers declaring `vision`. */
  image?:string;
}

export type InferenceEvent =
  | {type:'text';text:string}
  | {type:'tool-proposal';name:string;arguments:Record<string,unknown>}
  | {type:'complete'};

export interface InferenceProvider {
  version:'1.0';
  capabilities:{operations:readonly InferenceOperation[]; maxInputBytes:number; toolProposals:boolean; vision?:boolean};
  stream(request:Readonly<InferenceRequest>, context:{
    signal:AbortSignal;
    /** One JSON POST to the approved endpoint. Credentials stay in the host. */
    post(body:Record<string,unknown>):Promise<unknown>;
  }):AsyncIterable<InferenceEvent>;
}

export function validateInferenceProvider(input:unknown):asserts input is InferenceProvider {
  const provider=input as Partial<InferenceProvider>|null;
  if (provider?.version !== '1.0') throw new InferenceFailure('incompatible_version');
  const caps=provider.capabilities;
  if (!caps || !Array.isArray(caps.operations) || !caps.operations.length || caps.operations.length > 5 ||
    new Set(caps.operations).size !== caps.operations.length || !caps.operations.every(value=>['author','diagnose','explain','compile','runtime'].includes(value)) ||
    !Number.isSafeInteger(caps.maxInputBytes) || caps.maxInputBytes < 1 || caps.maxInputBytes > 65536 ||
    typeof caps.toolProposals !== 'boolean' || (caps.vision !== undefined && typeof caps.vision !== 'boolean') || typeof provider.stream !== 'function') throw new InferenceFailure('invalid_request');
}
