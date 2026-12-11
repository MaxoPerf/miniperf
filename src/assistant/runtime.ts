import { createHash } from 'node:crypto';
export type RuntimeActionKind = 'act' | 'assert' | 'type' | 'read';
export interface RuntimeAction {actionId:string;kind:RuntimeActionKind;target:string;value?:string;confirmed?:boolean}
export interface RuntimeReceipt {actionId:string;status:'ok'|'assertion_failed'|'refused'|'cancelled'|'unavailable'|'uncertain';value?:string;message?:string}
export type RuntimeExecutor = (action:RuntimeAction,signal:AbortSignal)=>Promise<{status:'ok'|'assertion_failed';value?:string;message?:string}>;
/** Fail-closed action gate. A timeout after dispatch is uncertain and is never retried. */
export class RuntimeAssistant {
  private readonly receipts = new Map<string,{fingerprint:string;receipt:Promise<RuntimeReceipt>}>();
  private count = 0;
  constructor(private readonly options:{allowed:readonly RuntimeActionKind[];maxActions:number;authorize:(action:RuntimeAction)=>boolean;executor?:RuntimeExecutor;timeoutMs?:number}) {
    if (!Number.isSafeInteger(options.maxActions) || options.maxActions < 0 || options.maxActions > 10000) throw new RangeError('Invalid action budget');
    if (options.timeoutMs !== undefined && (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs < 1 || options.timeoutMs > 300000)) throw new RangeError('Invalid action timeout');
  }
  execute(action:RuntimeAction, signal:AbortSignal):Promise<RuntimeReceipt> {
    const fail = (status:RuntimeReceipt['status'], message:string):Promise<RuntimeReceipt> => Promise.resolve({actionId:typeof action?.actionId === 'string' ? action.actionId : '',status,message});
    if (!action || typeof action.actionId !== 'string' || !action.actionId || action.actionId.length > 200 || typeof action.target !== 'string' || !action.target || action.target.length > 2000 || !['act','assert','type','read'].includes(action.kind) || (action.value !== undefined && (typeof action.value !== 'string' || action.value.length > 10000))) return fail('refused','Invalid action');
    const fingerprint = createHash('sha256').update(JSON.stringify([action.kind,action.target,action.value ?? null,action.confirmed === true])).digest('hex');
    const prior=this.receipts.get(action.actionId);
    if (prior) return prior.fingerprint === fingerprint ? prior.receipt : fail('refused','Action ID already used');
    if (!this.options.allowed.includes(action.kind)) return fail('refused','Action is not permitted');
    try { if (!this.options.authorize(action)) return fail('refused','Scope is not authorized'); }
    catch { return fail('refused','Scope authorization failed'); }
    if (['act','type'].includes(action.kind) && action.confirmed !== true) return fail('refused','Action requires confirmation');
    if (signal.aborted) return fail('cancelled','Cancelled before dispatch');
    if (!this.options.executor) return fail('unavailable','Runtime executor is unavailable');
    if (this.count >= this.options.maxActions) return fail('refused','Action budget exhausted');
    this.count++;
    const receipt = this.dispatch(action,signal,this.options.executor);
    this.receipts.set(action.actionId,{fingerprint,receipt});
    return receipt;
  }
  private async dispatch(action:RuntimeAction, signal:AbortSignal, executor:RuntimeExecutor):Promise<RuntimeReceipt> {
    const timeout=AbortSignal.timeout(this.options.timeoutMs ?? 30000);
    const combined=AbortSignal.any([signal,timeout]);
    const interrupted = new Promise<RuntimeReceipt>(resolve=>combined.addEventListener('abort',()=>resolve({actionId:action.actionId,status:'uncertain',message:'Action delivery was interrupted after dispatch'}),{once:true}));
    const run = Promise.resolve().then(()=>executor(action,combined)).then(result=>{
      if (!result || (result.status !== 'ok' && result.status !== 'assertion_failed')) return {actionId:action.actionId,status:'uncertain' as const,message:'Invalid executor receipt'};
      return {actionId:action.actionId,status:result.status,...(typeof result.value === 'string' ? {value:result.value.slice(0,2048)} : {}),...(typeof result.message === 'string' ? {message:result.message.slice(0,2048)} : {})};
    },()=>({actionId:action.actionId,status:'uncertain' as const,message:'Executor failed after dispatch'}));
    return Promise.race([run,interrupted]);
  }
}
