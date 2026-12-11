import type { ReadStream } from 'node:tty';
import { randomUUID } from 'node:crypto';
import type { ControlCommand } from '../control.js';
import type { RegistryReceipt, ControlEvent } from '../controls/registry.js';
import type { ResultAggregator, SampleOutcome } from '../results.js';
import { bodyAvailability } from '../evidence.js';
import type { ErrorBodyItem } from '../schemas/index.js';

export type TerminalFilter = 'all' | SampleOutcome;
export type TerminalStatus = 'starting' | 'running' | 'stopping' | 'completed' | 'failed' | 'saved';
export interface TerminalPanel { id: string; title: string; render(): string | Promise<string>; dispose?(): void | Promise<void> }
export interface TerminalState { aggregator: ResultAggregator; status: TerminalStatus; filter: TerminalFilter; selectedId?: string; evidence?: readonly ErrorBodyItem[]; evidenceEnabled?: boolean; evidenceNotice?: string; evidenceError?: string; detail?: boolean; detailScroll?: number; evidenceIndex?: number; panelText?: string; now?: number }
export interface TerminalControlTarget { actorId: string; runId: string; sessionId: string; runnerId: string; scenarioId: string; revision: number | undefined; observed?: unknown; observationError?: string; capabilities: readonly {kind: string; unit?: string; direction?: 'increase-only'}[] }
export interface TerminalControls { refreshRevisions?():Promise<void>; refreshSnapshots?(timeoutMs?:number):Promise<void>; targets(): readonly TerminalControlTarget[]; command(actorId: string, command: ControlCommand): Promise<RegistryReceipt>; subscribe?(listener: (event: ControlEvent) => void): () => void }
export interface TerminalOptions { initialFilter?: TerminalFilter; onExit?: (reason:'quit'|'interrupt') => void; evidenceNotice?: string; controls?: TerminalControls; aggregator: ResultAggregator; input?: NodeJS.ReadStream; output?: NodeJS.WriteStream; onStop?: () => void; evidence?: () => readonly ErrorBodyItem[]; evidenceEnabled?: boolean; panels?: readonly TerminalPanel[] }
function observedText(value: unknown): string {
  if (!value || typeof value !== 'object') return value === undefined ? 'unavailable' : safe(value);
  const object=value as Record<string,unknown>; const fields=['target','vus','busy','draining','paused','stopped','complete','completed','failed'];
  const items=fields.filter(key=>object[key]!==undefined).map(key=>`${key} ${safe(object[key])}`); return items.length ? items.join(' · ') : safe(JSON.stringify(value));
}
const filters: TerminalFilter[] = ['all','passed','failed_error_code','failed_assertion'];
const names: Record<TerminalFilter,string> = {all:'All transactions',passed:'Passed',failed_error_code:'Failed — by error code',failed_assertion:'Failed — by assertion'};
const safe = (value: unknown) => String(value ?? '').replace(/[\x00-\x1f\x7f-\x9f]/g, ' ');
const width = (s: string) => [...s].reduce((n,c) => n + (/\p{Mark}/u.test(c) ? 0 : /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe6f\uff01-\uff60\u{1f300}-\u{1faff}]/u.test(c) ? 2 : 1),0);
function fit(value: unknown, limit: number): string {
  const s = safe(value); if (limit <= 0) return ''; if(width(s)<=limit) return s;
  let result=''; for (const char of s) { if (width(result + char) > limit-1) break; result += char; }
  return result+'…';
}
const pad = (s: string,n: number) => fit(s,n) + ' '.repeat(Math.max(0,n-width(fit(s,n))));
const ms = (value: number | null) => value === null ? 'unavailable' : `${value} ms`;
function ids(aggregate: ResultAggregator): string[] { return [...aggregate.transactionIndex().scenarios.keys()].sort(); }

/** Render the current population from the canonical aggregator; no metrics are synthesized. */
export function renderTerminal(state: TerminalState, columns = 80, rows = 24): string {
  columns = Math.max(20,Math.floor(columns)); rows = Math.max(5,Math.floor(rows));
  const aggregate=state.aggregator;
  const {scenarios,latestMs:latest} = aggregate.transactionIndex(state.filter);
  const scenarioIds = [...scenarios.keys()].sort();
  const selected=scenarioIds.includes(state.selectedId ?? '') ? state.selectedId! : scenarioIds[0];
  const now=state.now ?? Date.now();
  const stale=state.status==='running' && latest!==undefined && now-latest>5000;
  const summary=aggregate.snapshot({outcome:state.filter});
  const current=latest!==undefined ? aggregate.snapshot({outcome:state.filter,fromMs:latest,toMs:latest+1000}) : undefined;
  const detail=selected ? aggregate.snapshot({scenarioId:selected,outcome:state.filter}) : undefined;
  const first=selected ? scenarios.get(selected) : undefined;
  const lines=[`miniperf  |  ${state.status.toUpperCase()}${stale?' · STALE':''}`,`Transactions: ${names[state.filter]}  |  ${summary.selectionUnavailable?'unavailable':summary.count+' samples'}`,`Total p95 ${ms(summary.p95Ms)}  |  p99 ${ms(summary.p99Ms)}  |  Latest second p95 ${ms(current?.p95Ms ?? null)}`,''];
  if (!scenarioIds.length) lines.push('Waiting for samples.');
  else if (summary.selectionUnavailable) lines.push('Outcome breakdown is unavailable for this selection.');
  else if (!summary.count) lines.push(state.filter==='failed_assertion'?'No assertion-classified transactions.':'No transactions match this filter.');
  else if (!summary.timingAvailable) lines.push('Timing breakdown is unavailable for this selection.');
  const details=[`Selected scenario / ${first?.scenarioRef ?? selected ?? 'none'}`];
  if (detail && first) {
    details.push(`Executor: ${first.executor}`,`Transactions: ${detail.count}`,`p95 ${ms(detail.p95Ms)} · p99 ${ms(detail.p99Ms)}`);
    if(detail.errors.length) details.push(...detail.errors.map(e=>`Error ${e.code}: ${e.message} (${e.count})`));
    if(state.detail) {
      if(!state.evidenceEnabled) details.push(state.evidenceNotice ?? 'Exchange capture is off.');
      else if(state.evidenceError) details.push(`Exchange unavailable: ${state.evidenceError}`);
      else {
        const labels=first.labels;
        const evidence=detail.errors.length ? (state.evidence?.filter(item=>item.scenario_id===selected && item.executor===first.executor && item.sample_label!==null && labels.has(item.sample_label)) ?? []) : [];
        if(!evidence.length) details.push('No captured exchange for this selection.');
        else for(const item of [evidence[(state.evidenceIndex ?? 0) % evidence.length]]) {
          const exact=detail.errors.some(error=>error.code===item.response_code && error.message===item.response_message);
          details.push(`${exact?'Matching error group':'Related sample'} · ${item.role}: ${item.request.method} ${item.request.url ?? 'URL unavailable'}`,`Response status: ${item.response.status ?? 'unavailable'}`);
          for (const [label, side] of [['Request',item.request],['Response',item.response]] as const) {
            const available=bodyAvailability(side);details.push(`${label} body: ${available}${side.body_truncated?' · truncated':''}${side.body_encoding==='base64'?' · base64':''}`);
            if(side.body_text) { for(const line of side.body_text.split('\n')) { const chunk=Math.max(10,columns>=120?Math.floor(columns*.4):columns-2); let part=''; for(const char of safe(line)) { if(width(part+char)>chunk && part){details.push(part);part='';} part+=char; } details.push(part); } }
          }
        }
      }
    }
  }
  if(state.detail && state.detailScroll) details.splice(1,Math.min(state.detailScroll,Math.max(0,details.length-2)));
  const wide = columns >= 120;
  const available = Math.max(0,rows - lines.length - 1);
  const panel = state.panelText?.split('\n').slice(0,Math.floor(available / 3)) ?? [];
  const contentRows = Math.max(0,available - (panel.length ? panel.length + 1 : 0));
  // Keep the selected row on screen even when the scenario list fills the terminal.
  // A compact layout gives the selected evidence its own space below the table.
  const tableCapacity = wide ? contentRows : Math.max(1,Math.floor(contentRows / 2));
  const visibleCount = Math.max(0,tableCapacity - 1);
  const selectedIndex = selected === undefined ? 0 : scenarioIds.indexOf(selected);
  const start = Math.min(Math.max(0,scenarioIds.length - visibleCount),Math.max(0,selectedIndex - Math.floor(visibleCount / 2)));
  const table = ['Scenario                 Executor     Count     p95'];
  for (const id of scenarioIds.slice(start,start + visibleCount)) {
    const bucket = scenarios.get(id)!;
    const stats = id === selected ? detail! : aggregate.snapshot({scenarioId:id,outcome:state.filter});
    table.push(`${id===selected?'>':' '} ${pad(bucket.scenarioRef ?? id,22)} ${pad(bucket.executor,12)} ${pad(String(stats.count),8)} ${ms(stats.p95Ms)}`);
  }
  if (wide) {
    const left=Math.floor(columns*.56), right=columns-left-3;
    for(let i=0;i<Math.min(contentRows,Math.max(table.length,details.length));i++) lines.push(`${pad(table[i]??'',left)} | ${fit(details[i]??'',right)}`);
  } else {
    lines.push(...table,'',...details.slice(0,Math.max(0,contentRows-table.length-1)));
  }
  if(panel.length)lines.push('',...panel);
  lines.push('', state.status==='saved' ? '↑/↓ select  f filter  e exchange  r sample  [/] scroll  q exit' : '↑/↓ select  f filter  e exchange  r sample  [/] scroll  c controls  p panel  q stop');
  const footer=lines.pop()!; return [...lines.slice(0,rows-1),footer].map(line=>fit(line,columns)).join('\n');
}

/** Attach to a real TTY. The caller owns the aggregator and adds each observation once. */
export function attachTerminal(options: TerminalOptions) {
  const input=options.input ?? process.stdin, output=options.output ?? process.stdout;
  const tty=Boolean(input.isTTY && output.isTTY); let disposed=false;
  const styled = tty && !process.env.NO_COLOR && process.env.TERM !== 'dumb' && (output.getColorDepth?.() ?? 1) >= 4;
  let status: TerminalStatus='starting', filter: TerminalFilter=options.initialFilter ?? 'all', selectedId: string | undefined, detail=false, panelText='';
  let panelIndex=-1, lastFrame='', confirmStop=false, panelGeneration=0;
  let detailScroll=0, evidenceIndex=0;
  let controlOpen=false, targetIndex=0, draft='', preview=false, receiptText='', pending=false, previewTarget: TerminalControlTarget | undefined;
  const render=() => {
    if(!tty || disposed)return;
    let evidence: readonly ErrorBodyItem[] | undefined, evidenceError: string | undefined;
    if(detail && options.evidenceEnabled) try { evidence=options.evidence?.(); } catch(error) { evidenceError=error instanceof Error?error.message:String(error); }
    const base=renderTerminal({aggregator:options.aggregator,status,filter,selectedId,evidence,evidenceError,evidenceEnabled:options.evidenceEnabled,evidenceNotice:options.evidenceNotice,detail,detailScroll,evidenceIndex,panelText},output.columns || 80,output.rows || 24);
    const targets=options.controls?.targets() ?? []; const target=targets[targetIndex];
    const controlLines = !target ? ['Controls','No active control targets.'] : ['Controls',`Target: ${safe(target.actorId)} · runner ${safe(target.runnerId)} · scenario ${safe(target.scenarioId)}`,`Revision: ${target.revision ?? 'unavailable'} · observed: ${target.observationError ?? observedText(target.observed)}`,`Requested concurrency: ${draft || '(enter a number)'}${target.capabilities.some(c=>c.kind==='concurrency' && c.direction==='increase-only')?' · increase only':''}`, preview ? 'Confirm this change? y apply · n cancel' : 'Type target · Enter preview · t next target · Esc close', receiptText];
    const controlFrame=controlLines.map(line=>fit(line,output.columns || 80)).join('\n');
    const view=controlOpen ? controlFrame : base;
    const frame=confirmStop ? view.split('\n').slice(0,-1).concat('Stop the running test? y confirm · n cancel').join('\n') : view;
    if(frame!==lastFrame){
      const painted = styled ? frame.split('\n').map((line, index) => {
        if(index === 0) {
          const color = status === 'failed' ? '31' : status === 'stopping' ? '33' : '36';
          return `\x1b[1;${color}m${line}\x1b[0m`;
        }
        if(line.startsWith('> ')) return `\x1b[1m${line}\x1b[0m`;
        if(line.startsWith('Scenario ') || line.startsWith('Selected scenario /')) return `\x1b[36m${line}\x1b[0m`;
        return line;
      }).join('\n') : frame;
      output.write(`\x1b[H\x1b[2J${painted}`);
      lastFrame=frame;
    }
  };
  let refreshTask:Promise<void>|undefined;
  const refreshControls=():Promise<void> => {
    if(!refreshTask)refreshTask=(async()=>{await options.controls?.refreshRevisions?.();await options.controls?.refreshSnapshots?.(1000);})().finally(()=>{refreshTask=undefined;});
    return refreshTask;
  };
  const stop=() => { if(status==='stopping'||status==='completed'||status==='failed'||status==='saved')return;status='stopping';render();options.onStop?.(); };
  const handleKey=(value: string) => {
    const all=ids(options.aggregator);let index=Math.max(0,all.indexOf(selectedId ?? all[0]));
    if(value==='\x03'){if(status==='completed'||status==='failed'||status==='saved')options.onExit?.('interrupt');else stop();return;}
    if(confirmStop){if(value==='y'){confirmStop=false;stop();}else if(value==='n'||value==='\x1b'){confirmStop=false;render();}return;}
    if(controlOpen){
      const targets=options.controls?.targets() ?? [];const target=targets[targetIndex];
      if(value==='\x1b'){controlOpen=false;draft='';preview=false;render();return;}
      if(value==='t'){targetIndex=targets.length?(targetIndex+1)%targets.length:0;draft='';preview=false;receiptText='';render();return;}
      if(preview && (value==='n')){preview=false;draft='';render();return;}
      if(preview && value==='y' && target && !pending){
        const amount=Number(draft), original=previewTarget, selectedIndex=targetIndex;
        pending=true;preview=false;receiptText='Checking current target';render();
        void (async()=>{
          await refreshControls();
          const latest=options.controls?.targets()[selectedIndex];
          if(disposed||!controlOpen||targetIndex!==selectedIndex||status!=='running'||!latest||!original||latest.actorId!==original.actorId||latest.runId!==original.runId||latest.sessionId!==original.sessionId||latest.runnerId!==original.runnerId||latest.scenarioId!==original.scenarioId||latest.revision!==original.revision||latest.revision===undefined||!Number.isSafeInteger(amount)||amount<0)throw new Error('Target changed or concurrency is unavailable. Refresh and retry.');
          const capability=latest.capabilities.find(c=>c.kind==='concurrency');if(!capability)throw new Error('Concurrency is unavailable.');
          if(capability.direction==='increase-only'){
            const observed=latest.observed as Record<string,unknown> | undefined;const current=observed?.target ?? observed?.vus;
            if(typeof current!=='number'||amount<current)throw new Error('This target supports increases only; current capacity must be observed.');
          }
          const command:ControlCommand={runId:latest.runId,sessionId:latest.sessionId,previousRevision:latest.revision,revision:latest.revision+1,correlationId:randomUUID(),kind:'concurrency',target:amount,selector:{runnerId:latest.runnerId,scenarioId:latest.scenarioId},...(capability.unit?{unit:capability.unit}:{})};
          receiptText='Pending';render();const receipt=await options.controls!.command(latest.actorId,command);
          receiptText=`${latest.actorId}: ${receipt.status} · revision ${receipt.revision} · observed ${observedText(receipt.observed)}${receipt.reason?' · '+receipt.reason:''}`;
        })().catch(error=>{receiptText=`Control failed: ${error instanceof Error?error.message:String(error)}`;}).finally(()=>{pending=false;draft='';render();});return;
      }
      if(!preview && value==='\r'){if(target && target.revision!==undefined && draft && status==='running' && target.capabilities.some(c=>c.kind==='concurrency')){preview=true;previewTarget={...target};}else receiptText='Select an active target and enter a concurrency value.';render();return;}
      if(!preview && /^\d+$/.test(value)){draft=(draft+value).slice(0,9);render();return;}
      if(!preview && (value==='\x7f'||value==='\b')){draft=draft.slice(0,-1);render();return;}
      return;
    }
    if(value==='c' && status!=='saved'){controlOpen=true;targetIndex=0;draft='';preview=false;receiptText='';render();
      void refreshControls().then(()=>render(),error=>{receiptText=`Control refresh failed: ${error instanceof Error?error.message:String(error)}`;render();});return;}
    if(value==='q'){if(status==='completed'||status==='failed'||status==='saved'){options.onExit?.('quit');}else if(status==='running'||status==='starting'){confirmStop=true;render();}return;}
    if(value==='\x1b[A'||value==='k')index=Math.max(0,index-1);
    else if(value==='\x1b[B'||value==='j')index=Math.min(all.length-1,index+1);
    else if(value==='f')filter=filters[(filters.indexOf(filter)+1)%filters.length];
    else if(value==='e'||value==='\r'){detail=!detail;detailScroll=0;}
    else if(value==='r' && detail){evidenceIndex++;detailScroll=0;}
    else if(value===']' && detail)detailScroll++;
    else if(value==='[' && detail)detailScroll=Math.max(0,detailScroll-1);
    else if(value==='\x1b'){detail=false;panelText='';}
    else if(value==='p' && options.panels?.length){
      const panel=options.panels[++panelIndex%options.panels.length];const generation=++panelGeneration;panelText=`${safe(panel.title)}: loading`;render();
      Promise.resolve().then(()=>panel.render()).then(text=>{if(!disposed && generation===panelGeneration){panelText=`${safe(panel.title)}\n${text}`;render();}},error=>{if(!disposed && generation===panelGeneration){panelText=`${safe(panel.title)}: ${safe(error instanceof Error?error.message:error)}`;render();}});
    }
    selectedId=all[index];render();
  };
  let keyBuffer='', escapeTimer: NodeJS.Timeout | undefined;
  const key=(data: Buffer | string) => {
    keyBuffer+=data.toString();
    if(escapeTimer){clearTimeout(escapeTimer);escapeTimer=undefined;}
    while(keyBuffer){
      if(keyBuffer.startsWith('\x1b')){
        if(keyBuffer==='\x1b'||keyBuffer==='\x1b['){escapeTimer=setTimeout(()=>{keyBuffer='';handleKey('\x1b');},25);return;}
        if(keyBuffer.startsWith('\x1b[A')||keyBuffer.startsWith('\x1b[B')){handleKey(keyBuffer.slice(0,3));keyBuffer=keyBuffer.slice(3);continue;}
        handleKey('\x1b');keyBuffer=keyBuffer.slice(1);continue;
      }
      handleKey(keyBuffer[0]);keyBuffer=keyBuffer.slice(1);
    }
  };
  const resize=()=>render();
  const unsubscribe=options.controls?.subscribe?.(()=>render());
  let nextSampleFrame = 0;
  const originalRaw=Boolean((input as ReadStream).isRaw);
  let ticker: NodeJS.Timeout | undefined;
  if(tty){ticker=setInterval(()=>{if(controlOpen && !pending)void refreshControls().then(()=>render(),error=>{receiptText=`Control refresh failed: ${error instanceof Error?error.message:String(error)}`;render();});else render();},1000);ticker.unref();(input as ReadStream).setRawMode(true);input.resume();input.on('data',key);output.on('resize',resize);output.write('\x1b[?1049h\x1b[?25l');render();}
  return {
    refresh(){
      if(status==='starting')status='running';
      if(!tty)return;
      const now=performance.now();
      if(now<nextSampleFrame)return;
      nextSampleFrame=now+100;
      render();
    },
    finish(next: 'completed'|'failed'|'saved'){status=next;render();},
    dispose(){if(disposed)return;disposed=true;unsubscribe?.();if(escapeTimer)clearTimeout(escapeTimer);if(ticker)clearInterval(ticker);if(tty){input.off('data',key);output.off('resize',resize);(input as ReadStream).setRawMode(originalRaw);input.pause();output.write('\x1b[?25h\x1b[?1049l');}for(const panel of options.panels??[])Promise.resolve().then(()=>panel.dispose?.()).catch(()=>{});},
  };
}
