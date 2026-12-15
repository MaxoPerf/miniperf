import { randomUUID } from 'node:crypto';
import { exactRunnerTarget, type ControlCommand } from '../control.js';
import type { TerminalControls, TerminalControlTarget } from './index.js';

type Target = TerminalControlTarget;
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

function identity(target: Target): string {
  return JSON.stringify([target.runId,target.sessionId,target.scenarioId,target.runnerId,target.actorId,target.registrationId]);
}
function capability(target: Target) {
  return target.capabilities.find(item => item.kind === 'concurrency');
}
function observation(target: Target) {
  return (target.observed ?? {}) as Record<string,unknown>;
}
function capacity(target: Target): number | undefined {
  const snapshot = observation(target);
  const value = snapshot.vus ?? snapshot.active ??
    (Array.isArray(snapshot.workers) ? snapshot.workers.length : snapshot.workers);
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
}
function unit(target: Target): string | undefined {
  const snapshot = observation(target);
  return capability(target)?.unit ?? (typeof snapshot.vus === 'number' ? 'virtual-users' :
    (Array.isArray(snapshot.workers) || typeof snapshot.workers === 'number') ? 'workers' : undefined);
}

interface PlannedTarget {
  actorId: string;
  identity: string;
  runnerId: string;
  scenarioId: string;
  runId: string;
  sessionId: string;
  revision: number;
  share?: number;
  current?: number;
  desired?: number;
  unit?: string;
  declaredUnit?: string;
  direction?: string;
}
const actions={p:'pause',r:'resume',s:'stop'} as const;
type Action=typeof actions[keyof typeof actions];
interface Plan { action?:Action; total: number; targets: PlannedTarget[] }
interface ReceiptLine { status: string; lines: string[] }

// The selected write scope lives here independently of terminal read filters.
export class ConcurrencySheet {
  open = false;
  private pending = false;
  private anchor?: Target;
  private fleet = false;
  private draft = '';
  private draftMembership = '';
  private preview?: Plan;
  private notice = '';
  private receipts: ReceiptLine[] = [];
  private offset = 0;
  private generation = 0;
  private refreshing?: Promise<void>;
  constructor(private controls: TerminalControls | undefined, private running: () => boolean,
              private render: () => void, private describe: (value:unknown) => string) {}

  private targets(): readonly Target[] { return this.controls?.targets() ?? []; }
  private members(): Target[] {
    const targets=this.targets();
    if (!this.anchor && targets[0]) this.anchor={...targets[0]};
    const anchor = this.anchor;
    if (!anchor) return [];
    return targets.filter(target => this.fleet ?
      target.runId === anchor.runId && target.sessionId === anchor.sessionId && target.scenarioId === anchor.scenarioId :
      identity(target) === identity(anchor)).sort((a,b) => a.actorId<b.actorId?-1:a.actorId>b.actorId?1:0);
  }
  private membership(targets: readonly Target[]): string { return JSON.stringify(targets.map(identity)); }
  private reset() {
    this.draft=''; this.draftMembership=''; this.preview=undefined; this.notice=''; this.receipts=[]; this.offset=0;
  }
  private refresh(): Promise<void> {
    this.refreshing ??= (async () => {
      await this.controls?.refreshRevisions?.();
      await this.controls?.refreshSnapshots?.(1000);
    })().finally(() => { this.refreshing=undefined; });
    return this.refreshing;
  }
  tick() {
    if (this.pending) return;
    void this.refresh().then(this.render,error => { this.notice='Control refresh failed: '+message(error); this.render(); });
  }
  show() {
    this.open = true;
    if (!this.pending && this.running()) {
      const first=this.targets()[0]; this.anchor=first ? {...first} : undefined; this.fleet=false; this.reset(); this.tick();
    }
    this.render();
  }
  lines(height: number): string[] {
    const targets = this.members(), target = targets[0];
    const available=Object.entries(actions).filter(([,kind])=>targets.length&&targets.every(t=>t.capabilities.some(c=>c.kind===kind)));
    const hint = this.preview ? (this.preview.action?'Confirm '+this.preview.action+'? y apply · n cancel':'Confirm this change? y apply · n cancel') :
      target&&!capability(target)?'t next target · Esc close':
      'Enter preview · t next runner · a All runners · Esc close';
    const lines = ['Controls'];
    if (this.fleet) {
      lines.push(`All runners · scenario ${this.anchor?.scenarioId} · ${targets.length} target${targets.length===1?'':'s'}`);
      if(target&&capability(target))lines.push(`Fleet target: ${this.draft || '(enter a number)'}`);
    } else if (target) {
      lines.push(`Target: ${target.actorId} · runner ${target.runnerId} · scenario ${target.scenarioId}`,
        `Revision: ${target.revision ?? 'unavailable'} · observed: ${target.observationError ?? this.describe(target.observed)}`);
      if(capability(target)){
        const max=observation(target)['vus-max'];
        lines.push(`Requested concurrency: ${this.draft || '(enter a number)'}${typeof max==='number'?' · max '+max:''}${capability(target)?.direction ? ' · increase only' : ''}`);
      }
    } else lines.push(this.targets().length ? 'Selected runner is no longer active. Use t to choose another runner.' : 'No active control targets.');
    if(available.length)lines.push(available.map(([key,kind])=>key+' '+kind).join(' · '));
    if (this.preview && !this.preview.action && this.fleet) {
      const {total,targets:planned} = this.preview;
      const uniform=planned.every(t=>t.share===planned[0].share);
      const split=uniform?' × '+planned[0].share+' each':'';
      const sum=planned.reduce((n,t)=>n+t.share!,0);
      lines.push(`${total} requested · ${planned.length} runner${planned.length===1?'':'s'}${split} · ${sum} planned ${planned[0].unit ?? 'units'}`);
    }
    if (this.notice) lines.push(this.notice);
    const details = this.receipts.length ? this.receipts.flatMap(receipt=>receipt.lines) : this.fleet ? targets.map((t,i) => {
      const planned=this.preview?.targets[i];
      const share=planned?.identity===identity(t)&&planned.share!==undefined?' · planned '+planned.share:'';
      const current=capacity(t), units=unit(t);
      const label=units==='workers' && current===1 ? 'worker' : units ?? 'units';
      return `${t.runnerId}${t.actorId!==t.runnerId ? ' · '+t.actorId : ''}${share} · ${current ?? 'unavailable'} ${label} · rev ${t.revision ?? '?'}`;
    }) : [];
    const size = Math.max(1,height-lines.length-2);
    this.offset=Math.min(this.offset,Math.max(0,details.length-size));
    lines.push(...details.slice(this.offset,this.offset+size));
    if (details.length>size) lines.push(`${this.offset+1}–${this.offset+size} of ${details.length} · ↑/↓ scroll`);
    lines.push(this.pending ? 'Waiting for control results · Esc close' : this.running() ? hint : 'Read only · Esc close');
    return lines;
  }
  private plan(targets: Target[], total: number, action?:Action): Plan {
    if (!this.running() || !targets.length) throw Error('Select an active target and enter a concurrency value.');
    if (new Set(targets.map(t=>t.runnerId)).size !== targets.length || new Set(targets.map(t=>t.actorId)).size !== targets.length)
      throw Error('Multiple targets identify the same runner. Select one runner.');
    const first = targets[0];
    const planned = targets.map((target,index) => {
      const each=exactRunnerTarget(total,targets.length,index);
      const cap = target.capabilities.find(item=>item.kind===(action??'concurrency')), observed = observation(target), current = capacity(target);
      if (![target.actorId,target.runnerId,target.scenarioId,target.runId,target.sessionId].every(id=>typeof id==='string' && id.length>0))
        throw Error('Control target has an incomplete scope.');
      if (!cap) throw Error(`${target.runnerId}: ${action??'concurrency'} is unavailable.`);
      if (target.revision === undefined || !Number.isSafeInteger(target.revision + 1) || target.revision < 0 ||
          observed.stopped || observed.complete || observed.finishing || target.observationError)
        throw Error(`${target.runnerId}: ${target.observationError || 'target is no longer ready'}`);
      for (const key of ['runId','sessionId','runnerId','scenarioId'] as const) {
        if (observed[key] !== undefined && observed[key] !== target[key]) throw Error(`${target.runnerId}: observed scope changed.`);
      }
      if(action)return {actorId:target.actorId,identity:identity(target),runnerId:target.runnerId,scenarioId:target.scenarioId,
        runId:target.runId,sessionId:target.sessionId,revision:target.revision};
      if (typeof observed['vus-max'] === 'number' && each > observed['vus-max']) throw Error(`${target.runnerId}: requested share exceeds the observed VU limit.`);
      if (observed.running === false) throw Error(`${target.runnerId}: workload is no longer active.`);
      if (cap.direction === 'increase-only' && (current === undefined || each < Math.max(current,typeof observed.target === 'number' ? observed.target : 0)))
        throw Error(`${target.runnerId} supports increases only. Check current capacity.`);
      if (this.fleet && (target.canRefreshObservation === false || current === undefined || !unit(target)))
        throw Error(`${target.runnerId}: current capacity or concurrency unit is unavailable.`);
      if (this.fleet && (unit(first) !== unit(target) || capability(first)?.direction !== cap.direction))
        throw Error('Runners have incompatible concurrency capabilities. Select one runner.');
      return {actorId:target.actorId,identity:identity(target),runnerId:target.runnerId,scenarioId:target.scenarioId,
        runId:target.runId,sessionId:target.sessionId,revision:target.revision,share:each,current,desired:typeof observed.target==='number' ? observed.target : undefined,unit:unit(target),
        declaredUnit:cap.unit,direction:cap.direction};
    });
    return {action,total,targets:planned};
  }
  private async apply(plan: Plan, generation: number) {
    this.pending=true; this.preview=undefined; this.notice='Checking current targets'; this.render();
    try {
      // A periodic read already in flight may predate confirmation.
      if (this.refreshing) await this.refreshing;
      await this.refresh();
      if (!this.open || this.generation!==generation || !this.running()) throw Error('Control review expired.');
      const fresh = this.plan(this.members(),plan.total,plan.action);
      if (fresh.targets.length !== plan.targets.length || fresh.targets.some((target,i) => {
        const original=plan.targets[i];
        return target.identity!==original.identity || target.revision!==original.revision ||
          target.share!==original.share || target.current!==original.current || target.desired!==original.desired || target.unit!==original.unit || target.declaredUnit!==original.declaredUnit || target.direction!==original.direction;
      })) throw Error('Targets changed. Enter a new value and review the current scope.');
      this.notice='Pending';
      this.receipts=plan.targets.map(t=>({status:'pending',lines:[`${t.runnerId}: pending`]}));
      this.render();
      await Promise.all(plan.targets.map(async (target,i) => {
        const {actorId,runnerId,runId,sessionId,scenarioId,revision,declaredUnit} = target;
        const command: ControlCommand = {runId,sessionId,previousRevision:revision,revision:revision+1,correlationId:randomUUID(),
          selector:{runnerId,scenarioId},...(plan.action ? {kind:plan.action} :
            {kind:'concurrency',target:target.share,...(declaredUnit ? {unit:declaredUnit} : {})})};
        try {
          const receipt = await this.controls!.command(actorId,command);
          if (receipt.correlationId!==command.correlationId || receipt.runId!==command.runId ||
              receipt.sessionId!==command.sessionId || receipt.revision!==command.revision)
            throw Error('Receipt does not match the confirmed command');
          const scope=receipt.observed as Record<string,unknown>;
          if (!scope || typeof scope!=='object' || (scope.runnerId!==undefined && scope.runnerId!==runnerId) ||
              (scope.scenarioId!==undefined && scope.scenarioId!==scenarioId)) throw Error('Receipt observation belongs to another target');
          if (!['applied','partial','rejected','timeout'].includes(receipt.status)) throw Error('Invalid receipt status');
          this.receipts[i]={status:receipt.status,lines:[`${runnerId}: ${receipt.status} · revision ${receipt.revision}`,
            `  observed: ${this.describe(receipt.observed)}`,...(receipt.reason ? [`  ${receipt.reason}`] : [])]};
        } catch(error) { this.receipts[i]={status:'unknown',lines:[`${runnerId}: outcome unknown`,`  ${message(error)}`]}; }
        this.render();
      }));
      const applied=this.receipts.filter(r=>r.status==='applied').length;
      this.notice=`Control receipts · ${applied} of ${plan.targets.length} applied`;
    } catch(error) { this.notice='Control failed: '+message(error); }
    finally { this.pending=false; this.draft=''; this.draftMembership=''; this.render(); }
  }
  key(value: string) {
    if (value==='\x1b') {
      this.open=false; this.generation++; this.preview=undefined; this.draft=''; this.render(); return;
    }
    if (value==='\x1b[A' || value==='\x1b[B') { this.offset=Math.max(0,this.offset+(value.endsWith('A')?-1:1)); this.render(); return; }
    if (this.pending || !this.running()) return;
    const targets=this.targets();
    if (value==='a' || value==='t') {
      if (value==='t') {
        const index=targets.findIndex(t=>this.anchor && identity(t)===identity(this.anchor));
        this.anchor=targets.length ? {...targets[(index+1)%targets.length]} : undefined;
        this.fleet=false;
      } else if (this.anchor) this.fleet=!this.fleet;
      this.reset(); this.render(); return;
    }
    if (this.preview) {
      if (value==='y') void this.apply(this.preview,this.generation);
      else if (value==='n') { this.reset(); this.render(); }
      return;
    }
    const selected=this.members();
    if (Object.hasOwn(actions,value)) {
      this.reset();
      try { this.preview=this.plan(selected,0,actions[value as keyof typeof actions]); }
      catch(error){ this.notice=message(error); }
    } else if (value==='\r') {
      try {
        if (!this.draft) { this.notice='Select an active target and enter a concurrency value.'; this.render(); return; }
        if (this.draftMembership!==this.membership(selected)) throw Error('Targets changed. Enter a new value.');
        this.preview=this.plan(selected,Number(this.draft)); this.notice=''; this.receipts=[]; this.offset=0;
      } catch(error) { this.reset(); this.notice=message(error); }
    } else if (/^\d$/.test(value)) {
      if (!this.draft) { this.reset(); this.draftMembership=this.membership(selected); }
      if (this.draft.length<9) this.draft+=value;
      else this.notice='Concurrency accepts up to nine digits.';
    } else if (value==='\x7f' || value==='\b') this.draft=this.draft.slice(0,-1);
    this.render();
  }
}
